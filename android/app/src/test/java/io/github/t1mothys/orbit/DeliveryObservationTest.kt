package io.github.t1mothys.orbit

import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DeliveryObservationTest {
    private val at = 1_800_000_000_000L
    private val owner = observationScope("one", "phone", "initial")
    private val key = "c".repeat(64)
    private val push = UUID.randomUUID().toString()
    private fun fresh() = ObservationWindow.read(owner, null, at)
    private fun ObservationWindow.remote() = receive(Arrival.FCM, push, at, true, true)!!

    @Test fun busySamplerKeepsJustOneTrailingReadOfTheLatestState() {
        val sampler = notificationSampler()
        val gate = CountDownLatch(1)
        val started = CountDownLatch(1)
        val value = AtomicInteger()
        val last = AtomicInteger()
        val calls = AtomicInteger()
        try {
            sampler.execute {
                calls.incrementAndGet()
                started.countDown()
                gate.await(10, TimeUnit.SECONDS)
            }
            assertTrue(started.await(5, TimeUnit.SECONDS))
            repeat(500) {
                value.incrementAndGet()
                sampler.execute {
                    calls.incrementAndGet()
                    last.set(value.get())
                }
            }
            assertEquals(1, sampler.queue.size)
            assertEquals(1, calls.get())
        } finally {
            gate.countDown()
            sampler.shutdown()
        }
        assertTrue(sampler.awaitTermination(5, TimeUnit.SECONDS))
        assertEquals(2, calls.get())
        assertEquals(500, last.get())
    }

    @Test fun callbackIsIndependentOfPermissionSubmissionAndTap() {
        val history = fresh()
        val event = history.receive(Arrival.FCM, push, at, false, true)!!
        assertEquals(event, history.latest(Arrival.FCM))
        assertFalse(event.permitted)
        assertTrue(event.channelEnabled)
        history.active(setOf(event.id), at + 1)
        history.open(event.id, event.tap, Arrival.FCM, at + 2)
        assertNull(history.latest(Arrival.FCM)!!.postedAt)
        assertNull(history.latest(Arrival.FCM)!!.activeAt)
        assertNull(history.latest(Arrival.FCM)!!.openedAt)
        assertNull(history.latest(Arrival.ALARM))
    }

    @Test fun alarmAndRemoteCallbacksNeverBorrowEachOthersEvidence() {
        val history = fresh()
        val alarm = history.receive(Arrival.ALARM, key, at, true, true)!!
        val event = history.remote()
        history.posted(alarm, at + 1)
        history.active(setOf(event.id), at + 2)
        history.open(alarm.id, alarm.tap, Arrival.FCM, at + 3)
        assertEquals(at + 1, history.latest(Arrival.ALARM)!!.postedAt)
        assertNull(history.latest(Arrival.ALARM)!!.activeAt)
        assertNull(history.latest(Arrival.ALARM)!!.openedAt)
        assertEquals(event, history.latest(Arrival.FCM))
        history.active(setOf(alarm.id), at + 4)
        history.active(setOf(alarm.id), at + 5)
        history.open(alarm.id, alarm.tap, Arrival.ALARM, at + 6)
        history.open(alarm.id, alarm.tap, Arrival.ALARM, at + 7)
        assertEquals(at + 4, history.latest(Arrival.ALARM)!!.activeAt)
        assertEquals(at + 6, history.latest(Arrival.ALARM)!!.openedAt)
    }

    @Test fun repeatedReceiptAndWrongTapCannotTakeOverAPreviousPost() {
        val history = fresh()
        val a = history.remote()
        val b = history.remote()
        assertNotEquals(a.id, b.id)
        assertNotEquals(a.id, a.tap)
        history.posted(a, at + 10)
        history.posted(a, at + 11)
        history.open(a.id, null, Arrival.FCM, at + 15)
        history.open(a.id, a.id, Arrival.FCM, at + 15)
        history.open(a.id, b.tap, Arrival.FCM, at + 15)
        history.open(b.id, a.tap, Arrival.FCM, at + 15)
        assertNull(history.records().first().openedAt)
        history.open(a.id, a.tap, Arrival.FCM, at + 20)
        assertEquals(at + 10, history.records().first().postedAt)
        assertEquals(at + 20, history.records().first().openedAt)
        assertNull(history.records().first().activeAt)
        assertEquals(b, history.latest(Arrival.FCM))
    }

    @Test fun restartRequiresTheSameAccountDeviceAndGenerationAndRetainsEveryIndependentTimestamp() {
        val history = fresh()
        val event = history.remote()
        history.posted(event, at + 2)
        val restored = ObservationWindow.read(owner, history.encode(), at + 3)
        restored.active(setOf(event.id), at + 4)
        restored.open(event.id, event.tap, Arrival.FCM, at + 5)
        val raw = restored.encode()
        assertEquals(restored.records(), ObservationWindow.read(owner, raw, at + 6).records())
        assertFalse(raw.contains("phone"))
        for (other in listOf(observationScope("two", "phone", "initial"), observationScope("one", "phone2", "initial"),
            observationScope("one", "phone", "next"))) {
            val empty = ObservationWindow.read(other, raw, at + 6)
            empty.posted(event, at + 7)
            empty.open(event.id, event.tap, Arrival.FCM, at + 8)
            assertTrue(empty.records().isEmpty())
        }
        assertNotEquals(observationScope("a", "bc", "d"), observationScope("ab", "c", "d"))
    }

    @Test fun mostRecentCallbackSurvivesReversedWorkerOrderAndReopen() {
        val history = fresh()
        val newest = history.receive(Arrival.ALARM, key, at + 1, false, false)!!
        repeat(70) { history.receive(Arrival.ALARM, key, at, true, true) }
        assertEquals(64, history.records().size)
        assertEquals(newest, history.latest(Arrival.ALARM))
        assertEquals(newest, ObservationWindow.read(owner, history.encode(), at + 2).latest(Arrival.ALARM))
        val sameTime = history.receive(Arrival.ALARM, key, at + 1, true, false)!!
        assertEquals(sameTime, history.latest(Arrival.ALARM))
    }

    @Test fun recordsAreBoundedAndOnlyAcceptOpaqueReferences() {
        val history = fresh()
        assertNull(history.receive(Arrival.FCM, key, at, true, true))
        assertNull(history.receive(Arrival.ALARM, push, at, true, true))
        assertNull(history.receive(Arrival.ALARM, "title\n" + key, at, true, true))
        val first = history.remote()
        repeat(64) { history.remote() }
        history.posted(first, at + 1)
        assertEquals(64, history.records().size)
        assertTrue(history.records().none { it.id == first.id || it.postedAt != null })
        assertEquals(history.records(), ObservationWindow.read(owner, history.encode(), at + 1).records())
        assertTrue(ObservationWindow.read(owner, history.encode(), at + 7 * 86_400_000L).records().isEmpty())
    }

    @Test fun malformedRowsDoNotCreateEvidenceOrLeakAcrossAReopen() {
        val history = fresh()
        val event = history.remote()
        val raw = history.encode()
        assertTrue(raw.contains(event.id))
        for (bad in listOf(raw.replace(event.id, "not-an-event"), raw.replace(event.tap, event.id),
            raw.replace(push, "unrelated"), raw.dropLast(2), raw.repeat(1000))) {
            assertTrue(ObservationWindow.read(owner, bad, at + 10).records().isEmpty())
        }
        assertTrue(ObservationWindow.read(owner, raw + "\n" + raw.substringAfter('\n'), at + 10).records().isEmpty())
    }
}
