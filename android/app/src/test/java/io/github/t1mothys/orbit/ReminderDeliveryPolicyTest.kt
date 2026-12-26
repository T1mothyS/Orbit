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

    @Test fun localAndRemoteStopAtTheExactDeadline() {
        val row = StoredReminder(1, item, "scheduled")
        for (now in listOf(item.triggerAt, item.expiresAt - 1)) {
            assertEquals(LocalAlarmAction.DELIVER, localAlarmAction(row, item.revision, now))
            assertTrue(canDeliverRemote(row, item, now))
        }
        for (now in listOf(item.expiresAt, item.expiresAt + 1, item.expiresAt + 60_000)) {
            assertEquals(LocalAlarmAction.EXPIRE, localAlarmAction(row, item.revision, now))
            assertEquals(LocalAlarmAction.EXPIRE, localAlarmAction(row, item.revision, now, active = false))
            assertFalse(canDeliverRemote(row, item, now))
            assertEquals(LocalAlarmAction.IGNORE, localAlarmAction(row, "new", now))
            assertEquals(LocalAlarmAction.IGNORE, localAlarmAction(row.copy(status = "fired_remote"), item.revision, now))
        }
    }

    @Test fun earlyWakeReschedulesWithinTheRemainingWindow() {
        assertEquals(1999L, earlyAlarmRetryAt(1000L, 999L, 2000L))
        assertEquals(1000L, earlyAlarmRetryAt(1000L, 999L, 1001L))
        assertEquals(2000L, earlyAlarmRetryAt(1000L, 999L, 5000L))
        assertEquals(null, earlyAlarmRetryAt(1000L, 1000L, 2000L))
        assertEquals(Long.MAX_VALUE - 1, earlyAlarmRetryAt(Long.MAX_VALUE - 2, Long.MAX_VALUE - 3))
    }

    @Test fun preparationCanExpireOrLosePermissionBeforeSubmission() {
        var calls = 0
        assertEquals(ReminderPost.EXPIRED, postReminderBefore(2000, 2000) { calls++ })
        assertEquals(ReminderPost.EXPIRED, postReminderBefore(2000, 2001) { calls++ })
        assertEquals(0, calls)
        val blocked = postReminderBefore(2000, 1999) {
            calls++
            throw SecurityException("permission revoked")
        }
        assertEquals(ReminderPost.BLOCKED, blocked)
        assertEquals(ReminderPost.SUBMITTED, postReminderBefore(2000, 1999) { calls++ })
        assertEquals(2, calls)
    }

    @Test fun anUnsuccessfulRemotePostKeepsTheLocalDeadline() {
        val local = StoredReminder(7, item.copy(expiresAt = 9000), "scheduled")
        val candidate = checkNotNull(existingRemoteSlot(local, item))
        assertEquals(local.slot, candidate.slot)
        assertEquals(2000L, candidate.item.expiresAt)
        assertEquals(ReminderPost.EXPIRED, postReminderBefore(candidate.item.expiresAt, 2000) { error("late") })
        assertEquals(9000L, local.item.expiresAt)
        assertEquals(LocalAlarmAction.DELIVER, localAlarmAction(local, item.revision, 2000))
        assertEquals(null, existingRemoteSlot(local, item.copy(revision = "different")))
        assertEquals(null, existingRemoteSlot(local, item.copy(key = "other")))
        assertEquals(null, existingRemoteSlot(null, item))
    }

    @Test fun malformedWindowIsNotRearmed() {
        for (end in listOf(item.triggerAt, item.triggerAt - 1)) {
            val invalid = StoredReminder(5, item.copy(expiresAt = end), "scheduled")
            assertFalse(hasRemainingWindow(invalid.item, item.triggerAt - 50))
            assertFalse(canDeliverRemote(null, invalid.item, item.triggerAt - 50))
            assertEquals(LocalAlarmAction.EXPIRE, localAlarmAction(invalid, item.revision, item.triggerAt - 50))
        }
    }

    @Test fun rejectionIdentitySurvivesGrantRemovalOnlyUntilItsDeadline() {
        val key = denialKey("ab", "c", "g", item)
        assertFalse(key.contains(item.revision))
        assertEquals(key, denialKey("ab", "c", "g", item.copy(expiresAt = 1500)))
        for (other in listOf(
            denialKey("a", "bc", "g", item), denialKey("other", "c", "g", item),
            denialKey("ab", "c", "other", item), denialKey("ab", "d", "g", item),
            denialKey("ab", "c", "g", item.copy(key = "other")),
            denialKey("ab", "c", "g", item.copy(revision = "other")),
        )) assertFalse(key == other)
        val entries = mapOf(key to 2000L, "expires" to 9000L, "grant" to "fixture", "denied:bad" to true)
        assertEquals(setOf("denied:bad"), expiredDenials(entries, 1999L))
        assertEquals(setOf(key, "denied:bad"), expiredDenials(entries, 2000L))
        assertEquals(mapOf(key to 2000L), liveDenials(entries, 1999L, null))
        assertEquals(mapOf(key to 2000L), liveDenials(entries, 1000L, key to 1500L))
        assertEquals(emptyMap<String, Long>(), liveDenials(entries, 2000L, key to 2000L))
    }

    @Test fun aRejectedOrRemovedRevisionIsNotAFirstDelivery() {
        val before = StoredReminder(3, item.copy(revision = "before"), "scheduled")
        for (verified in listOf(true, false)) {
            assertFalse(canDeliverRemote(null, item, 1000, verified, before))
            assertFalse(canDeliverRemote(before.copy(slot = 4), item, 1000, verified, before))
            assertFalse(canDeliverRemote(before.copy(item = item), item, 1000, verified, before))
        }
        assertTrue(canDeliverRemote(null, item, 1000, false, null))
        assertFalse(canDeliverRemote(before, item, 1000, false, before))
        assertTrue(canDeliverRemote(before, item, 1000, true, before))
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
