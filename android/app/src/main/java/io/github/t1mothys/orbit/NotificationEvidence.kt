package io.github.t1mothys.orbit

import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.os.Bundle
import androidx.core.content.edit
import androidx.core.net.toUri
import java.text.DateFormat
import java.util.Date

internal object NotificationEvidence {
    const val storage = "notification_observations_v1"
    private const val marker = "orbit.post"
    private const val tap = "orbit.tap"

    // Serialize with logout, rebinding and reminder delivery. Diagnostic I/O
    // cannot grant delivery or change a deadline. Recheck timing before notify.
    private fun <T> access(c: Context, block: (ObservationWindow) -> T): T? = ReminderSync.withBindingChange {
        try {
            val prefs = NotificationSupport.prefs(c)
            val account = prefs.getString("account", null) ?: return@withBindingChange null
            val device = prefs.getString("device", null) ?: return@withBindingChange null
            val generation = prefs.getString("generation", null) ?: return@withBindingChange null
            val raw = prefs.getString(storage, null)
            val window = ObservationWindow.read(observationScope(account, device, generation), raw, System.currentTimeMillis())
            val value = block(window)
            val encoded = window.encode()
            if (encoded != raw) {
                if (window.records().isNotEmpty()) prefs.edit { putString(storage, encoded) }
                else if (raw != null) prefs.edit { remove(storage) }
            }
            value
        } catch (_: RuntimeException) {
            null
        }
    }

    fun receive(c: Context, source: Arrival, reference: String, at: Long, channel: String) =
        access(c) { window ->
            window.receive(source, reference, at, NotificationSupport.permission(c), NotificationSupport.channelEnabled(c, channel))
        }

    // Intent extras alone are not part of PendingIntent identity. Distinguish
    // each post so even preparing a replacement cannot rewrite a prior tap.
    fun identify(intent: Intent, event: DeliveryObservation) {
        val base = intent.data ?: "orbit://push-open".toUri()
        intent.data = base.buildUpon().appendQueryParameter("post", event.id).build()
        intent.putExtra(marker, event.id).putExtra(tap, event.tap)
    }

    fun extras(event: DeliveryObservation) = Bundle().apply { putString(marker, event.id) }

    fun posted(c: Context, event: DeliveryObservation?) {
        if (event == null) return
        access(c) { it.posted(event, System.currentTimeMillis()) }
        ReminderSync.sampleNotifications(c)
    }

    fun opened(c: Context, intent: Intent, source: Arrival) {
        access(c) {
            it.open(intent.getStringExtra(marker), intent.getStringExtra(tap), source, System.currentTimeMillis())
        }
    }

    // Query the OS outside the binding lock. Markers from a former owner
    // cannot match records created by a later binding.
    fun sample(c: Context) {
        if (access(c) { it.records().any { row -> row.postedAt != null && row.activeAt == null } } != true) return
        val ids = try {
            c.getSystemService(NotificationManager::class.java).activeNotifications
                .filter { it.packageName == c.packageName }
                .mapNotNullTo(mutableSetOf()) { it.notification.extras?.getString(marker) }
        } catch (_: RuntimeException) {
            return
        }
        if (ids.isNotEmpty()) access(c) { it.active(ids, System.currentTimeMillis()) }
    }

    fun localSummary(c: Context): String = access(c) { window ->
        val format = DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.MEDIUM)
        fun stamp(at: Long?) = if (at == null) "未记录" else format.format(Date(at))
        fun flag(value: Boolean) = if (value) "开启" else "关闭"
        val samples = Arrival.entries.mapNotNull { source ->
            val event = window.latest(source) ?: return@mapNotNull null
            val title = if (source == Arrival.ALARM) "本地闹钟触发" else "手机收到 FCM 回调"
            "$title  ${stamp(event.receivedAt)}\n" +
                "处理时通知权限${flag(event.permitted)}，类别${flag(event.channelEnabled)}\n" +
                "提交系统  ${stamp(event.postedAt)}\n系统列表中观测到  ${stamp(event.activeAt)}\n点击  ${stamp(event.openedAt)}"
        }
        if (samples.isEmpty()) "" else "本机最近记录\n提交或进入系统列表均不能证明已在屏幕展示。\n\n" +
            samples.joinToString("\n\n")
    }.orEmpty()
}
