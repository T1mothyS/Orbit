package io.github.t1mothys.orbit

internal enum class ReminderAlarmMode { ALARM_CLOCK, EXACT, WINDOW }

internal fun reminderAlarmMode(tier: Int, exactPermission: Boolean): ReminderAlarmMode = when {
    !exactPermission -> ReminderAlarmMode.WINDOW
    tier == 1 -> ReminderAlarmMode.ALARM_CLOCK
    tier == 2 -> ReminderAlarmMode.EXACT
    else -> ReminderAlarmMode.WINDOW
}

internal fun canDeliverLocal(row: StoredReminder, revision: String, now: Long): Boolean =
    row.status == "scheduled" && row.item.revision == revision && now >= row.item.triggerAt

internal fun canDeliverRemote(row: StoredReminder?, item: ReminderOccurrence, now: Long, verifiedRevision: Boolean = false): Boolean {
    if (item.expiresAt <= now) return false
    if (row == null) return true
    if (row.status == "fired_local" || row.status == "fired_remote") return false
    return if (row.item.revision != item.revision) verifiedRevision
    else row.status == "scheduled" || row.status == "expired"
}
