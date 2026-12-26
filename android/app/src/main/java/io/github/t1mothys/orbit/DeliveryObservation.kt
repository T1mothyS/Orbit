package io.github.t1mothys.orbit

import java.security.MessageDigest
import java.util.Base64
import java.util.UUID
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

// Local diagnostics only. No account name, message text, route or registration identifier.
internal fun observationScope(account: String, device: String, generation: String): String {
    val data = listOf(account, device, generation).joinToString("") { "${it.length}:$it" }.toByteArray()
    return Base64.getUrlEncoder().withoutPadding().encodeToString(MessageDigest.getInstance("SHA-256").digest(data))
}

internal enum class Arrival { ALARM, FCM }

// Each task samples the whole current list, so one trailing refresh covers
// a burst. Never use a reminder verification or delivery worker for this.
internal fun notificationSampler() = ThreadPoolExecutor(
    1, 1, 30, TimeUnit.SECONDS, ArrayBlockingQueue(1), ThreadPoolExecutor.DiscardPolicy(),
).apply { allowCoreThreadTimeOut(true) }

// The public notification marker and the private tap extra must be different.
// A matching active notification never implies that its banner was seen.
internal data class DeliveryObservation(
    val id: String,
    val tap: String,
    val source: Arrival,
    val reference: String,
    val receivedAt: Long,
    val permitted: Boolean,
    val channelEnabled: Boolean,
    val postedAt: Long? = null,
    val activeAt: Long? = null,
    val openedAt: Long? = null,
)

private val uuid = Regex("[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}")
private val occurrence = Regex("[a-f0-9]{64}")
private fun Arrival.supports(ref: String) = (if (this == Arrival.FCM) uuid else occurrence).matches(ref)
private val timeRange = 1L..253402300799999L
private const val limit = 64
private const val lifetime = 7 * 86_400_000L

// A fixed set of constrained fields keeps the private preferences entry small.
// A version mismatch, malformed evidence or a duplicate identity fails closed.
private fun DeliveryObservation.line() = listOf(
    id, tap, source, reference, receivedAt, permitted, channelEnabled, postedAt ?: "-", activeAt ?: "-", openedAt ?: "-",
).joinToString("|")

private fun parseObservation(line: String): DeliveryObservation {
    val f = line.split('|')
    require(f.size == 10 && uuid.matches(f[0]) && uuid.matches(f[1]) && f[0] != f[1])
    val source = Arrival.valueOf(f[2])
    require(source.supports(f[3]))
    fun stamp(i: Int) = if (f[i] == "-") null else f[i].toLong().also { require(it in timeRange) }
    val event = DeliveryObservation(f[0], f[1], source, f[3], requireNotNull(stamp(4)),
        f[5].toBooleanStrict(), f[6].toBooleanStrict(), stamp(7), stamp(8), stamp(9))
    require(event.postedAt != null || (event.activeAt == null && event.openedAt == null))
    return event
}

internal class ObservationWindow private constructor(private val scope: String, private val events: MutableList<DeliveryObservation>) {
    companion object {
        fun read(scope: String, raw: String?, now: Long): ObservationWindow {
            val empty = ObservationWindow(scope, mutableListOf())
            if (raw == null || raw.length > 24_576) return empty
            val lines = raw.split('\n', limit = limit + 2)
            if (lines.size > limit + 1 || lines.first() != "v1:$scope") return empty
            val keys = mutableSetOf<String>()
            return try {
                val items = lines.drop(1).map(::parseObservation)
                if (items.any { !keys.add(it.id) || !keys.add(it.tap) }) return empty
                ObservationWindow(scope, items.sortedBy { it.receivedAt }.filterTo(mutableListOf()) { it.receivedAt > now - lifetime })
            } catch (_: IllegalArgumentException) {
                empty
            }
        }
    }

    fun records(): List<DeliveryObservation> = events.toList()
    fun latest(source: Arrival) = events.lastOrNull { it.source == source }
    fun encode() = (listOf("v1:$scope") + events.map { it.line() }).joinToString("\n")

    fun receive(source: Arrival, reference: String, now: Long, permitted: Boolean, enabled: Boolean): DeliveryObservation? {
        if (!source.supports(reference) || now !in timeRange) return null
        val event = DeliveryObservation(UUID.randomUUID().toString(), UUID.randomUUID().toString(),
            source, reference, now, permitted, enabled)
        // Different alarm workers can enter in reverse order. Use callback
        // time for display and eviction, then insertion order for ties.
        val index = events.indexOfLast { it.receivedAt <= now } + 1
        if (events.size == limit && index == 0) return null
        events.add(index, event)
        if (events.size > limit) events.removeAt(0)
        return event
    }

    fun posted(event: DeliveryObservation, now: Long) {
        val index = events.indexOf(event)
        if (index >= 0 && event.postedAt == null && now in timeRange) events[index] = event.copy(postedAt = now)
    }

    fun active(ids: Set<String>, now: Long) {
        if (now !in timeRange) return
        for ((i, event) in events.withIndex()) {
            if (event.id in ids && event.postedAt != null && event.activeAt == null) events[i] = event.copy(activeAt = now)
        }
    }

    fun open(id: String?, tap: String?, source: Arrival, now: Long) {
        val index = events.indexOfFirst { it.id == id && it.tap == tap && it.source == source && it.postedAt != null }
        if (index < 0 || now !in timeRange) return
        val event = events[index]
        if (event.openedAt == null) events[index] = event.copy(openedAt = now)
    }
}
