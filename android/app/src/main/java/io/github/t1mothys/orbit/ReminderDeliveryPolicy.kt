package io.github.t1mothys.orbit

internal enum class ReminderAlarmMode { ALARM_CLOCK, EXACT, WINDOW }

internal fun reminderAlarmMode(tier: Int, exactPermission: Boolean): ReminderAlarmMode = when {
    !exactPermission -> ReminderAlarmMode.WINDOW
    tier == 1 -> ReminderAlarmMode.ALARM_CLOCK
    tier == 2 -> ReminderAlarmMode.EXACT
    else -> ReminderAlarmMode.WINDOW
}

internal enum class LocalAlarmAction { IGNORE, REARM, SUPPRESS, DELIVER }

// Some devices dispatch a one-shot alarm just before its deadline. Keep the original
// deadline for validation and lateness, adding slack only on a replacement alarm.
internal fun earlyAlarmRetryAt(due: Long, now: Long): Long? =
    if (now < due) due + 1_000L else null

internal fun localAlarmAction(row: StoredReminder, revision: String, now: Long, active: Boolean = true): LocalAlarmAction = when {
    row.status != "scheduled" || row.item.revision != revision -> LocalAlarmAction.IGNORE
    !active -> LocalAlarmAction.SUPPRESS
    now < row.item.triggerAt -> LocalAlarmAction.REARM
    else -> LocalAlarmAction.DELIVER
}

internal fun canDeliverRemote(row: StoredReminder?, item: ReminderOccurrence, now: Long, verifiedRevision: Boolean = false): Boolean {
    if (item.expiresAt <= now) return false
    if (row == null) return true
    if (row.status == "fired_local" || row.status == "fired_remote") return false
    return if (row.item.revision != item.revision) verifiedRevision
    else row.status == "scheduled" || row.status == "expired"
}
