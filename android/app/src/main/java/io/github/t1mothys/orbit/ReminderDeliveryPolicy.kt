package io.github.t1mothys.orbit

internal enum class ReminderAlarmMode { ALARM_CLOCK, EXACT, WINDOW }

internal fun reminderAlarmMode(tier: Int, exactPermission: Boolean): ReminderAlarmMode = when {
    !exactPermission -> ReminderAlarmMode.WINDOW
    tier == 1 -> ReminderAlarmMode.ALARM_CLOCK
    tier == 2 -> ReminderAlarmMode.EXACT
    else -> ReminderAlarmMode.WINDOW
}

internal enum class LocalAlarmAction { IGNORE, REARM, SUPPRESS, EXPIRE, DELIVER }

// Some devices dispatch a one-shot alarm just before its deadline. Keep the original
// deadline for validation and lateness, adding slack only on a replacement alarm.
internal fun earlyAlarmRetryAt(due: Long, now: Long, expiresAt: Long = Long.MAX_VALUE): Long? =
    if (now < due && due < expiresAt) minOf(due.coerceAtMost(Long.MAX_VALUE - 1_000L) + 1_000L, expiresAt - 1) else null

internal fun hasRemainingWindow(item: ReminderOccurrence, now: Long): Boolean =
    item.triggerAt < item.expiresAt && now < item.expiresAt

internal fun localAlarmAction(row: StoredReminder, revision: String, now: Long, active: Boolean = true): LocalAlarmAction = when {
    row.status != "scheduled" || row.item.revision != revision -> LocalAlarmAction.IGNORE
    !hasRemainingWindow(row.item, now) -> LocalAlarmAction.EXPIRE
    !active -> LocalAlarmAction.SUPPRESS
    now < row.item.triggerAt -> LocalAlarmAction.REARM
    else -> LocalAlarmAction.DELIVER
}

internal enum class ReminderPost { SUBMITTED, BLOCKED, EXPIRED, STALE }

// Preparing the notification (including checking its channel) may consume the
// last part of the window. A return from notify is only evidence of submission.
internal inline fun postReminderBefore(expiresAt: Long, now: Long, notify: () -> Unit): ReminderPost {
    if (now >= expiresAt) return ReminderPost.EXPIRED
    return try {
        notify()
        ReminderPost.SUBMITTED
    } catch (_: SecurityException) {
        ReminderPost.BLOCKED
    }
}

// A remote message may have a shorter lifetime than the corresponding local
// alarm. Keep the latter intact until the system has accepted a submission.
internal fun existingRemoteSlot(row: StoredReminder?, item: ReminderOccurrence): StoredReminder? =
    row?.takeIf { it.item.key == item.key && it.item.revision == item.revision }?.copy(item = item)

// A denied revision must not turn into a first arrival after the sync grant
// and its rows are cleared. Keep only an opaque identity and its deadline.
private const val deniedPrefix = "denied:"

internal fun expiredDenials(entries: Map<String, *>, now: Long) =
    entries.filter { (key, end) -> key.startsWith(deniedPrefix) && (end !is Long || end <= now) }.keys

internal fun denialKey(account: String, device: String, generation: String, item: ReminderOccurrence): String {
    val fields = listOf(account, device, generation, item.key, item.revision)
    val bytes = fields.joinToString("") { "${it.length}:$it" }.toByteArray()
    val digest = java.security.MessageDigest.getInstance("SHA-256").digest(bytes)
    return deniedPrefix + java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(digest)
}

internal fun liveDenials(entries: Map<String, *>, now: Long, added: Pair<String, Long>?): Map<String, Long> = buildMap {
    for ((key, end) in entries) {
        if (key.startsWith(deniedPrefix) && end is Long && end > now) put(key, end)
    }
    if (added != null && added.second > now) put(added.first, maxOf(added.second, get(added.first) ?: now))
}

internal fun canDeliverRemote(
    row: StoredReminder?, item: ReminderOccurrence, now: Long,
    verifiedRevision: Boolean = false, snapshot: StoredReminder? = row,
): Boolean {
    // Rejection can clear the row without changing the binding. Never turn a
    // removed or replaced occurrence into an unverified first delivery.
    if (!hasRemainingWindow(item, now) || (snapshot != null && snapshot != row)) return false
    if (row == null) return true
    if (row.status == "fired_local" || row.status == "fired_remote") return false
    return if (row.item.revision != item.revision) verifiedRevision
    else row.status == "scheduled" || row.status == "expired"
}
