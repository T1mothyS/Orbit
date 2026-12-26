package io.github.t1mothys.orbit

import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONObject
import java.text.DateFormat
import java.util.Date

object NotificationSupport {
    const val LOCAL_ID = 1001
    const val CHANNEL = "orbit_reminders"
    const val URGENT_CHANNEL = "orbit_urgent_reminders"
    const val LOCAL_CHANNEL = "orbit_local_test"
    fun prefs(c: Context) = c.getSharedPreferences("orbit_native", Context.MODE_PRIVATE)
    fun createChannels(c: Context) {
        c.getSystemService(NotificationManager::class.java).createNotificationChannels(listOf(
            NotificationChannel(CHANNEL, "Orbit 手机提醒", NotificationManager.IMPORTANCE_HIGH),
            NotificationChannel(LOCAL_CHANNEL, "Orbit 本地通知试验", NotificationManager.IMPORTANCE_HIGH),
            NotificationChannel(URGENT_CHANNEL, "Orbit 强提醒", NotificationManager.IMPORTANCE_HIGH)))
    }
    fun permission(c: Context) = NotificationManagerCompat.from(c).areNotificationsEnabled()
    fun channelEnabled(c: Context, channel: String) =
        c.getSystemService(NotificationManager::class.java).getNotificationChannel(channel)
            ?.importance?.let { it != NotificationManager.IMPORTANCE_NONE } == true
    fun reminderChannel(tier: Int) = if (tier == 1) URGENT_CHANNEL else CHANNEL
    fun urgentAudible(c: Context): Boolean {
        val channel = c.getSystemService(NotificationManager::class.java).getNotificationChannel(URGENT_CHANNEL)
        return channel != null && channel.importance >= NotificationManager.IMPORTANCE_DEFAULT && channel.sound != null
    }
    private fun bootNumber(c: Context) = runCatching {
        Settings.Global.getInt(c.contentResolver, Settings.Global.BOOT_COUNT, -1)
    }.getOrDefault(-1)
    fun recordBoot(c: Context) {
        val boot = bootNumber(c)
        if (boot >= 0) prefs(c).edit().putInt("reminder_boot_received", boot).apply()
    }
    fun bootReceived(c: Context): Any {
        val boot = bootNumber(c)
        if (boot < 0) return JSONObject.NULL
        return prefs(c).getInt("reminder_boot_received", -1) == boot
    }
    fun exactPermission(c: Context): Boolean = Build.VERSION.SDK_INT < 31 || c.getSystemService(AlarmManager::class.java).canScheduleExactAlarms()
    private fun pending(c: Context, deadline: Long = 0) = PendingIntent.getBroadcast(c, LOCAL_ID, Intent(c, LocalTestReceiver::class.java).putExtra("deadline", deadline), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    @Synchronized fun cancel(c: Context, result: String = "本地测试已取消") {
        c.getSystemService(AlarmManager::class.java).cancel(pending(c))
        prefs(c).edit().remove("local_due").remove("local_elapsed").remove("local_boot").putString("local_result", result).apply()
        c.getSystemService(NotificationManager::class.java).cancel(LOCAL_ID)
    }
    fun clearObsoleteTest(c: Context) {
        val p = prefs(c)
        val boot = Settings.Global.getInt(c.contentResolver, Settings.Global.BOOT_COUNT, -1)
        if (p.contains("local_due") && p.getInt("local_boot", -2) != boot) cancel(c, "手机已重启，旧测试未恢复")
        else if (p.contains("local_due") && p.getBoolean("local_exact", false) && !exactPermission(c)) cancel(c, "精确提醒权限已撤销，旧测试已清理")
    }
    @Synchronized fun schedule(c: Context, exact: Boolean) {
        require(permission(c)) { "请先授权系统通知" }
        require(channelEnabled(c, LOCAL_CHANNEL)) { "请先开启 Orbit 本地通知试验类别" }
        require(!exact || exactPermission(c)) { "请先开启闹钟和提醒，或选择非精确测试" }
        cancel(c)
        val at = SystemClock.elapsedRealtime() + 60_000L
        val due = System.currentTimeMillis() + 60_000L
        armTest(c, exact, at, at)
        prefs(c).edit().putLong("local_due", due).putLong("local_elapsed", at).putBoolean("local_exact", exact)
            .putInt("local_boot", Settings.Global.getInt(c.contentResolver, Settings.Global.BOOT_COUNT, -1))
            .putString("local_result", "${if (exact) "精确" else "非精确（可能延迟）"}测试已安排").apply()
    }
    fun armTest(c: Context, exact: Boolean, deadline: Long, at: Long) {
        val alarm = c.getSystemService(AlarmManager::class.java)
        if (exact) alarm.setExactAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, pending(c, deadline))
        else alarm.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, pending(c, deadline))
    }
    fun pendingStatus(c: Context): Any {
        clearObsoleteTest(c)
        val p = prefs(c)
        if (!p.contains("local_due")) return JSONObject.NULL
        return JSONObject().put("dueAt", p.getLong("local_due", 0)).put("exact", p.getBoolean("local_exact", false))
    }
    internal fun showReminder(
        c: Context, row: StoredReminder, account: String, generation: String,
        observation: DeliveryObservation?, isCurrent: () -> Boolean,
    ): ReminderPost {
        val item = row.item
        val channel = reminderChannel(item.tier)
        val intent = Intent(c, MainActivity::class.java).setAction(ReminderSync.openAction)
            .setData(Uri.parse("orbit://reminder-open/${item.key}"))
            .putExtra("accountId", account).putExtra("generation", generation)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        if (observation != null) NotificationEvidence.identify(intent, observation)
        val click = PendingIntent.getActivity(c, row.slot, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val notification = NotificationCompat.Builder(c, channel)
            .setSmallIcon(R.drawable.ic_notification).setContentTitle(item.title).setContentText(item.body)
            .setContentIntent(click).setAutoCancel(true).setOnlyAlertOnce(true)
            .apply { if (observation != null) addExtras(NotificationEvidence.extras(observation)) }.build()
        val manager = c.getSystemService(NotificationManager::class.java)
        val allowed = permission(c) && channelEnabled(c, channel)
        if (!isCurrent()) return ReminderPost.STALE
        if (!allowed) return ReminderPost.BLOCKED
        return postReminderBefore(item.expiresAt, System.currentTimeMillis()) {
            manager.notify(ReminderSync.tag(item.key), ReminderSync.notificationId, notification)
        }
    }
    internal fun show(
        c: Context, id: Int, title: String, body: String, notificationId: String? = null,
        accountId: String? = null, generation: String? = null, observation: DeliveryObservation? = null,
    ): Boolean {
        val channel = if (id == LOCAL_ID) LOCAL_CHANNEL else CHANNEL
        if (!permission(c) || !channelEnabled(c, channel)) return false
        val intent = Intent(c, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        if (notificationId != null) intent.putExtra("notificationId", notificationId).putExtra("accountId", accountId).putExtra("generation", generation)
        if (observation != null) NotificationEvidence.identify(intent, observation)
        val click = PendingIntent.getActivity(c, id, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val notification = NotificationCompat.Builder(c, channel)
            .setSmallIcon(io.github.t1mothys.orbit.R.drawable.ic_notification).setContentTitle(title).setContentText(body)
            .setContentIntent(click).setAutoCancel(true).setPriority(NotificationCompat.PRIORITY_HIGH)
            .apply { if (observation != null) addExtras(NotificationEvidence.extras(observation)) }.build()
        return try {
            c.getSystemService(NotificationManager::class.java).notify(id, notification)
            true
        } catch (_: SecurityException) {
            false
        }
    }
}
class LocalTestReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = synchronized(NotificationSupport) {
        NotificationSupport.clearObsoleteTest(context)
        val p = NotificationSupport.prefs(context)
        if (!p.contains("local_due")) return
        val deadline = p.getLong("local_elapsed", 0)
        if (intent.getLongExtra("deadline", deadline) != deadline) return
        val now = SystemClock.elapsedRealtime()
        earlyAlarmRetryAt(deadline, now)?.let { at ->
            try {
                NotificationSupport.armTest(context, p.getBoolean("local_exact", false), deadline, at)
                p.edit().putString("local_result", "系统提前唤醒，已重新预约").apply()
            } catch (_: RuntimeException) {
                NotificationSupport.cancel(context, "提前唤醒后重新预约失败，请检查提醒权限")
            }
            return
        }
        val elapsed = now - deadline
        val delay = elapsed / 1000
        val submitted = NotificationSupport.show(context, NotificationSupport.LOCAL_ID, "Orbit 本地通知测试",
            "一分钟测试 · ${DateFormat.getTimeInstance().format(Date())}")
        val status = if (submitted) "本地测试已提交系统展示" else "本地测试触发，通知权限或类别未允许提交"
        p.edit().remove("local_due").remove("local_elapsed").putString("local_result", "$status；${DateFormat.getTimeInstance().format(Date())}；延迟 ${delay.coerceAtLeast(0)} 秒").apply()
    }
}
