package io.github.t1mothys.orbit

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ReminderDeliveryPolicyTest {
    private val item = ReminderOccurrence("key", "revision", 2, 1000, 2000, "Synthetic", "Time", "/schedule")

    @Test fun onlyExplicitUrgencyUsesAlarmClockAndAllTiersCanFallBack() {
        assertEquals(ReminderAlarmMode.ALARM_CLOCK, reminderAlarmMode(1, true))
        assertEquals(ReminderAlarmMode.EXACT, reminderAlarmMode(2, true))
        assertEquals(ReminderAlarmMode.WINDOW, reminderAlarmMode(3, true))
        for (tier in 1..3) assertEquals(ReminderAlarmMode.WINDOW, reminderAlarmMode(tier, false))
    }

    @Test fun earlyWakeRearmsOnlyTheCurrentPendingOccurrence() {
        val row = StoredReminder(1, item, "scheduled")
        val early = item.triggerAt - 740
        assertEquals(LocalAlarmAction.REARM, localAlarmAction(row, item.revision, early))
        assertEquals(2000L, earlyAlarmRetryAt(item.triggerAt, early))
        assertEquals(null, earlyAlarmRetryAt(item.triggerAt, item.triggerAt))
        assertEquals(null, earlyAlarmRetryAt(item.triggerAt, item.triggerAt + 1))
        assertEquals(LocalAlarmAction.IGNORE, localAlarmAction(row, "replaced", early))
        assertEquals(LocalAlarmAction.SUPPRESS, localAlarmAction(row, item.revision, early, active = false))
        assertEquals(LocalAlarmAction.IGNORE, localAlarmAction(row, "replaced", early, active = false))
        for (status in listOf("cancelled", "expired", "suppressed_online", "fired_local", "fired_remote")) {
            assertEquals(LocalAlarmAction.IGNORE, localAlarmAction(row.copy(status = status), item.revision, early))
        }
    }

    @Test fun oneDisplayedChannelSuppressesTheOther() {
        val row = StoredReminder(1, item, "scheduled")
        assertEquals(LocalAlarmAction.DELIVER, localAlarmAction(row, item.revision, 1000))
        assertTrue(canDeliverRemote(row, item, 1000))
        assertFalse(canDeliverRemote(row.copy(status = "fired_local"), item, 1000))
        assertEquals(LocalAlarmAction.IGNORE, localAlarmAction(row.copy(status = "fired_remote"), item.revision, 1000))
    }

    @Test fun staleAndSuppressedOccurrencesCannotRing() {
        val row = StoredReminder(1, item, "scheduled")
        assertEquals(LocalAlarmAction.IGNORE, localAlarmAction(row, "earlier-revision", 1000))
        assertEquals(LocalAlarmAction.REARM, localAlarmAction(row, item.revision, 999))
        val revised = item.copy(revision = "other-revision")
        assertFalse(canDeliverRemote(row, revised, 1000))
        assertTrue(canDeliverRemote(row, revised, 1000, verifiedRevision = true))
        assertFalse(canDeliverRemote(row.copy(status = "fired_local"), revised, 1000, verifiedRevision = true))
        assertFalse(canDeliverRemote(row.copy(status = "cancelled"), item, 1000))
        assertFalse(canDeliverRemote(row.copy(status = "suppressed_online"), item, 1000))
        assertFalse(canDeliverRemote(null, item, 2000))
    }
}
