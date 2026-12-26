package io.github.t1mothys.orbit

import android.app.AlarmManager
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.PowerManager
import android.util.Base64
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.security.KeyStore
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal object ReminderSync {
    const val notificationId = 3000
    const val openAction = "io.github.t1mothys.orbit.OPEN_LOCAL_REMINDER"
    private const val keyAlias = "orbit_android_reminder_sync_v1"
    private const val history = 7 * 86_400_000L
    private const val scheduled = "scheduled"
    private const val cancelled = "cancelled"
    private const val local = "fired_local"
    private const val remote = "fired_remote"
    private const val suppressed = "suppressed_online"
    private const val expired = "expired"
    private val gate = Any()
    // Hold the identity, not the content, from the first read to the final
    // recheck. A concurrent rejected sync must not erase the need to verify.
    private val checking = mutableMapOf<String, Pair<Binding, Long>>()
    private val reconcileGate = Any()
    private val delivery = Executors.newFixedThreadPool(3)
    private val checks = Executors.newFixedThreadPool(3)
    private val sampling = notificationSampler()
    private val constraints = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
    private val policy = WebOriginPolicy(ServerEnvironment.origin)

    private data class Binding(val account: String, val device: String, val generation: String)
    private data class Grant(val binding: Binding, val encrypted: String)
    private class Rejected : Exception()

    private fun prefs(c: Context) = c.getSharedPreferences("orbit_reminder_sync", Context.MODE_PRIVATE)
    private fun binding(c: Context): Binding? = NotificationSupport.prefs(c).let { p ->
        Binding(p.getString("account", null) ?: return null, p.getString("device", null) ?: return null,
            p.getString("generation", null) ?: return null)
    }
    // Serialize native binding changes with the last check, notify and the
    // local status update. Never hold this lock during the network check.
    fun <T> withBindingChange(action: () -> T): T = synchronized(gate, action)

    fun sampleNotifications(c: Context) {
        val app = c.applicationContext
        sampling.execute { NotificationEvidence.sample(app) }
    }

    fun tag(key: String) = "orbit:rem:$key"

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(keyAlias, null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder(keyAlias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
            generateKey()
        }
    }

    private fun cipherBinding(binding: Binding) = "${ServerEnvironment.origin}:${binding.account}:${binding.device}:${binding.generation}".toByteArray()

    fun access(c: Context, params: JSONObject) = synchronized(gate) {
        val current = binding(c) ?: error("请先绑定手机")
        require(current == Binding(params.getString("accountId"), params.getString("deviceId"), params.getString("generation"))) { "设备绑定已变化" }
        val credential = params.getString("credential")
        val expiresAt = params.getLong("expiresAt")
        val now = System.currentTimeMillis()
        require(credential.length in 32..4096 && expiresAt in (now + 1)..(now + history + 60_000))
        val segments = credential.split('.')
        require(segments.size == 3) { "提醒同步凭据无效" }
        val claims = JSONObject(Base64.decode(segments[1], Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP).decodeToString())
        require(claims.optString("aud") == "orbit:android-reminders" && claims.optString("sub") == current.account
            && claims.optString("deviceId") == current.device && claims.optString("generation") == current.generation
            && claims.optLong("exp") * 1000 == expiresAt && claims.has("authVersion")) { "提醒同步凭据与设备不匹配" }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        cipher.updateAAD(cipherBinding(current))
        val encoded = Base64.encodeToString(cipher.iv + cipher.doFinal(credential.toByteArray()), Base64.NO_WRAP)
        val state = prefs(c)
        val editor = state.edit()
        for (key in expiredDenials(state.all, now)) editor.remove(key)
        check(editor.putString("grant", encoded).putLong("expires", expiresAt).putString("generation", current.generation).commit())
        enqueue(c)
        WorkManager.getInstance(c).enqueueUniquePeriodicWork("orbit-reminders-periodic", ExistingPeriodicWorkPolicy.KEEP,
            PeriodicWorkRequestBuilder<ReminderReconcileWorker>(2, TimeUnit.HOURS).setConstraints(constraints).build())
    }

    fun enqueue(c: Context) {
        if (binding(c) == null || !prefs(c).contains("grant")) return
        WorkManager.getInstance(c).enqueueUniqueWork("orbit-reminders-now", ExistingWorkPolicy.APPEND_OR_REPLACE,
            OneTimeWorkRequestBuilder<ReminderReconcileWorker>().setConstraints(constraints).build())
    }

    private fun grant(c: Context): Grant? = synchronized(gate) {
        val current = binding(c) ?: return null
        val p = prefs(c)
        if (p.getLong("expires", 0) <= System.currentTimeMillis() || p.getString("generation", null) != current.generation) return null
        Grant(current, p.getString("grant", null) ?: return null)
    }

    private fun discardRejected(c: Context, rejected: Grant, item: ReminderOccurrence? = null) = synchronized(gate) {
        val bound = rejected.binding
        if (binding(c) != bound) return@synchronized
        val p = prefs(c)
        // Compare the stored envelope even when its local expiry has passed.
        // A late rejection of an old grant cannot remove a replacement.
        val stored = p.getString("grant", null)
        if (stored != null && stored != rejected.encrypted) return@synchronized
        val now = System.currentTimeMillis()
        val denied = item?.let { denialKey(bound.account, bound.device, bound.generation, it) to it.expiresAt }
        if (stored == null) {
            // Another callback already cleared this grant. A new, unrelated
            // first delivery may have arrived since then. Keep its tombstone.
            if (denied != null && denied.second > maxOf(now, p.getLong(denied.first, 0))) {
                if (!p.edit().putLong(denied.first, denied.second).commit()) recordOutcome(c, "提醒核验结果未能写入")
            }
            return@synchronized
        }
        val keep = liveDenials(p.all, now, denied).toMutableMap()
        for ((key, check) in checking) {
            if (check.first == bound && check.second > now) keep[key] = maxOf(keep[key] ?: now, check.second)
        }
        clearLocked(c, bound.account, keep, bound)
    }

    private fun request(g: Grant, path: String, timeout: Int): JSONObject {
        val raw = Base64.decode(g.encrypted, Base64.NO_WRAP)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, raw.copyOfRange(0, 12)))
        cipher.updateAAD(cipherBinding(g.binding))
        val token = cipher.doFinal(raw.copyOfRange(12, raw.size)).decodeToString()
        val connection = URL(ServerEnvironment.origin + path).openConnection() as HttpURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = timeout
            connection.readTimeout = timeout
            connection.setRequestProperty("Authorization", "Bearer $token")
            connection.setRequestProperty("X-Orbit-Device", g.binding.device)
            if (connection.responseCode == 401 || connection.responseCode == 403) throw Rejected()
            check(connection.responseCode == 200)
            return connection.inputStream.bufferedReader().use { JSONObject(it.readText()) }
        } finally {
            connection.disconnect()
        }
    }

    fun reconcile(c: Context): Boolean = synchronized(reconcileGate) {
        val g = grant(c) ?: return true
        val watchKeys = synchronized(gate) {
            ReminderDatabase(c).use { db -> db.rows(g.binding.account)
                .filter { it.status == local || it.status == remote }.take(80).map { it.item.key }.toSet() }
        }
        val watch = watchKeys.joinToString(",")
        val snapshot = try {
            request(g, "/api/android-push/reminders-sync?watch=$watch", 10_000)
        } catch (_: Rejected) {
            discardRejected(c, g)
            return true
        } catch (_: Exception) {
            synchronized(gate) { if (grant(c) == g) prefs(c).edit().putString("result", "同步失败，将联网重试").apply() }
            return false
        }
        val future: Map<String, ReminderOccurrence>
        val recent: Map<String, ReminderOccurrence>
        val retained: Map<String, String>
        val enabled = snapshot.optBoolean("enabled", true)
        try {
            future = snapshot.getJSONArray("reminders").objects().map(ReminderOccurrence::read).associateBy { it.key }
            recent = snapshot.getJSONArray("recent").objects().map(ReminderOccurrence::read).associateBy { it.key }
            retained = snapshot.getJSONArray("retained").objects().associate { it.getString("occurrenceKey") to it.getString("revision") }
        } catch (_: Exception) { return false }
        synchronized(gate) {
            if (grant(c) != g) return true
            val now = System.currentTimeMillis()
            ReminderDatabase(c).use { db ->
                val existing = db.rows(g.binding.account).associateBy { it.item.key }
                for (row in existing.values) {
                    val next = future[row.item.key] ?: recent[row.item.key]
                    if (next != null) continue
                    if (!enabled || row.status == scheduled || (row.item.key in watchKeys && retained[row.item.key] != row.item.revision)) {
                        cancel(c, row)
                        // Fired rows are tombstones even when their displayed notification is removed.
                        if (row.status == scheduled) db.status(g.binding.account, row, cancelled)
                    }
                }
                for (item in future.values + recent.values) {
                    val row = existing[item.key]
                    if (row == null && deliveredBeforeClear(c, g.binding, item, now)) continue
                    if (row?.status == local || row?.status == remote) {
                        if (row.item.revision != item.revision) cancel(c, row)
                        continue
                    }
                    if (item.expiresAt <= now || (row?.status == suppressed && row.item.revision == item.revision)) continue
                    if (item.triggerAt <= now && row?.status != scheduled && (item.key !in future)) continue
                    if (row?.item == item && row.status == scheduled && pending(c, row, PendingIntent.FLAG_NO_CREATE) != null) continue
                    if (row != null) cancel(c, row)
                    val saved = db.save(g.binding.account, item, row, scheduled)
                    if (!register(c, saved)) db.status(g.binding.account, saved, cancelled)
                }
                db.prune(g.binding.account, now - history)
            }
            prefs(c).edit().putLong("last", now).putString("result", "本地提醒同步完成").apply()
        }
        return true
    }

    private fun JSONArray.objects() = (0 until length()).map(::getJSONObject)

    private fun pending(c: Context, row: StoredReminder, flags: Int): PendingIntent? = PendingIntent.getBroadcast(c, row.slot,
        Intent(c, ReminderAlarmReceiver::class.java).setData(Uri.parse("orbit://reminder-alarm/${row.item.key}"))
            .putExtra("key", row.item.key).putExtra("revision", row.item.revision), flags or PendingIntent.FLAG_IMMUTABLE)

    private fun register(c: Context, row: StoredReminder, target: Long = row.item.triggerAt): Boolean {
        val alarms = c.getSystemService(AlarmManager::class.java)
        val pi = pending(c, row, PendingIntent.FLAG_UPDATE_CURRENT) ?: return false
        val at = maxOf(System.currentTimeMillis(), target)
        try {
            when (reminderAlarmMode(row.item.tier, NotificationSupport.exactPermission(c))) {
                ReminderAlarmMode.ALARM_CLOCK -> {
                    val info = PendingIntent.getActivity(c, row.slot, Intent(c, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
                    alarms.setAlarmClock(AlarmManager.AlarmClockInfo(at, info), pi)
                    return true
                }
                ReminderAlarmMode.EXACT -> {
                    alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
                    return true
                }
                ReminderAlarmMode.WINDOW -> Unit
            }
        } catch (_: SecurityException) { /* Exact alarm permission can change during registration. */ }
        alarms.setWindow(AlarmManager.RTC_WAKEUP, at, 10 * 60_000L, pi)
        return true
    }

    private fun cancel(c: Context, row: StoredReminder, notification: Boolean = true) {
        pending(c, row, PendingIntent.FLAG_NO_CREATE)?.let {
            c.getSystemService(AlarmManager::class.java).cancel(it)
            it.cancel()
        }
        if (notification) c.getSystemService(NotificationManager::class.java).cancel(tag(row.item.key), notificationId)
    }

    fun restore(c: Context) = synchronized(gate) {
        val current = binding(c) ?: return
        val now = System.currentTimeMillis()
        ReminderDatabase(c).use { db ->
            for (row in db.rows(current.account).filter { it.status == scheduled }) {
                if (hasRemainingWindow(row.item, System.currentTimeMillis())) register(c, row)
                else { cancel(c, row); db.status(current.account, row, expired) }
            }
            db.prune(current.account, now - history)
        }
    }

    fun clear(c: Context, account: String?) = synchronized(gate) {
        clearLocked(c, account, emptyMap())
    }

    // Empty revisions are never valid on input. For a fired occurrence the
    // existing seven-day duplicate guard covers all revisions, even without
    // the original title or body after an authentication failure.
    private fun deliveredKey(bound: Binding, item: ReminderOccurrence) =
        denialKey(bound.account, bound.device, bound.generation, item.copy(revision = ""))

    private fun deliveredBeforeClear(c: Context, bound: Binding, item: ReminderOccurrence, now: Long) =
        prefs(c).getLong(deliveredKey(bound, item), 0) > now

    private fun clearLocked(c: Context, account: String?, keep: Map<String, Long>, rejected: Binding? = null) {
        val editor = prefs(c).edit().clear()
        for ((key, end) in keep) editor.putLong(key, end)
        if (!editor.commit()) recordOutcome(c, "提醒同步状态清理未能写入，重启后请核对")
        if (account != null) ReminderDatabase(c).use { db ->
            val rows = db.rows(account)
            if (rejected != null) {
                val fired = rows.filter { it.status == local || it.status == remote }
                if (fired.isNotEmpty()) {
                    val markers = prefs(c).edit()
                    val until = System.currentTimeMillis() + history
                    for (row in fired) markers.putLong(deliveredKey(rejected, row.item), until)
                    if (!markers.commit()) recordOutcome(c, "提醒去重记录未能写入")
                }
            }
            rows.forEach { cancel(c, it) }
            db.clear(account)
        }
        val work = WorkManager.getInstance(c)
        work.cancelUniqueWork("orbit-reminders-now")
        work.cancelUniqueWork("orbit-reminders-periodic")
    }

    private fun verifyOccurrence(c: Context, current: Binding, item: ReminderOccurrence): Boolean? {
        val g = grant(c)?.takeIf { it.binding == current } ?: return null
        val poll = checks.submit<Boolean> {
            val path = "/api/android-push/reminders-check?occurrenceKey=${item.key}&revision=${item.revision}&targetPath=${Uri.encode(item.targetPath)}"
            try { request(g, path, 850).getBoolean("active") }
            catch (_: Rejected) {
                discardRejected(c, g, item)
                false
            }
        }
        return try { poll.get(1900, TimeUnit.MILLISECONDS) }
        catch (_: Exception) { poll.cancel(true); null }
    }

    // Called under gate, including after the network check in case the clock moved.
    private fun rearm(c: Context, row: StoredReminder, now: Long) {
        val at = checkNotNull(earlyAlarmRetryAt(row.item.triggerAt, now, row.item.expiresAt))
        val ok = try { register(c, row, at) } catch (_: RuntimeException) { false }
        // Sync checks for an existing PendingIntent. A failed registration must not mask a retry.
        if (!ok) cancel(c, row, notification = false)
        recordOutcome(c, if (ok) "系统提前唤醒，已重新预约" else "提前唤醒后重新预约失败")
    }

    private fun expire(c: Context, db: ReminderDatabase, account: String, row: StoredReminder) {
        cancel(c, row)
        db.status(account, row, expired)
        recordOutcome(c, "提醒已过期")
    }

    fun fire(c: Context, key: String, revision: String, done: () -> Unit) {
        // A queued alarm may outlive its original binding. This snapshot
        // governs diagnostics only. Delivery revalidates the live row below.
        val (atEntry, arrivedAt) = synchronized(gate) { binding(c) to System.currentTimeMillis() }
        delivery.execute {
            try {
                val current = binding(c) ?: return@execute
                val (rowToCheck, event) = synchronized(gate) {
                    if (binding(c) != current) return@execute
                    ReminderDatabase(c).use { db ->
                        val row = db.get(current.account, key) ?: return@execute
                        val now = System.currentTimeMillis()
                        when (localAlarmAction(row, revision, now)) {
                            LocalAlarmAction.REARM -> { rearm(c, row, now); return@execute }
                            LocalAlarmAction.EXPIRE -> { expire(c, db, current.account, row); return@execute }
                            LocalAlarmAction.DELIVER -> {
                                val channel = NotificationSupport.reminderChannel(row.item.tier)
                                val observed = if (current == atEntry) {
                                    NotificationEvidence.receive(c, Arrival.ALARM, key, arrivedAt, channel)
                                } else null
                                row to observed
                            }
                            else -> return@execute
                        }
                    }
                }
                val active = verifyOccurrence(c, current, rowToCheck.item) ?: true
                synchronized(gate) {
                    if (binding(c) != current) return@synchronized
                    ReminderDatabase(c).use { db ->
                        val row = db.get(current.account, key) ?: return@use
                        val now = System.currentTimeMillis()
                        when (localAlarmAction(row, revision, now, active)) {
                            LocalAlarmAction.IGNORE -> return@use
                            LocalAlarmAction.REARM -> { rearm(c, row, now); return@use }
                            LocalAlarmAction.EXPIRE -> expire(c, db, current.account, row)
                            LocalAlarmAction.SUPPRESS -> {
                                cancel(c, row)
                                db.status(current.account, row, suppressed)
                                recordOutcome(c, "联网核验后取消已变更事项")
                            }
                            LocalAlarmAction.DELIVER -> when (NotificationSupport.showReminder(c, row, current.account, current.generation, event) { binding(c) == current }) {
                                ReminderPost.SUBMITTED -> {
                                    db.status(current.account, row, local)
                                    NotificationEvidence.posted(c, event)
                                    recordOutcome(c, "本地提醒已提交系统展示")
                                }
                                ReminderPost.STALE -> return@use
                                ReminderPost.EXPIRED -> expire(c, db, current.account, row)
                                ReminderPost.BLOCKED -> {
                                    db.status(current.account, row, expired)
                                    recordOutcome(c, "通知权限或类别未开启")
                                }
                            }
                        }
                    }
                }
            } finally { done() }
        }
    }

    fun remote(c: Context, data: Map<String, String>, event: DeliveryObservation?) {
        val current = binding(c) ?: return
        if (current.account != data["accountId"] || current.generation != data["generation"]) return
        val item = runCatching { ReminderOccurrence.read(JSONObject(data)) }.getOrNull() ?: return
        if (data["tag"] != tag(item.key) || item.expiresAt <= System.currentTimeMillis()) return
        val denied = denialKey(current.account, current.device, current.generation, item)
        val localSnapshot = synchronized(gate) {
            val now = System.currentTimeMillis()
            if (binding(c) != current || prefs(c).getLong(denied, 0) > now ||
                deliveredBeforeClear(c, current, item, now) || denied in checking) return
            val row = ReminderDatabase(c).use { it.get(current.account, item.key) }
            if (row?.status == local || row?.status == remote) return
            if (row != null && row.item.revision != item.revision) checking[denied] = current to item.expiresAt
            row
        }
        val changed = localSnapshot != null && localSnapshot.item.revision != item.revision
        try {
            val verified = changed && verifyOccurrence(c, current, item) == true
            submitRemote(c, current, item, localSnapshot, denied, verified, event)
        } finally {
            if (changed) synchronized(gate) { checking.remove(denied) }
        }
    }

    private fun submitRemote(
        c: Context, current: Binding, item: ReminderOccurrence,
        localSnapshot: StoredReminder?, denied: String, verified: Boolean, event: DeliveryObservation?,
    ) {
        synchronized(gate) {
            if (binding(c) != current) return
            ReminderDatabase(c).use { db ->
                val old = db.get(current.account, item.key)
                val now = System.currentTimeMillis()
                if (prefs(c).getLong(denied, 0) > now || deliveredBeforeClear(c, current, item, now) ||
                    !canDeliverRemote(old, item, now, verified, localSnapshot)) return
                val existing = existingRemoteSlot(old, item)
                // A new slot is not a registered local alarm. Restore must not
                // schedule it if the process stops before notify returns.
                val row = existing ?: db.save(current.account, item, old, expired)
                when (NotificationSupport.showReminder(c, row, current.account, current.generation, event) { binding(c) == current }) {
                    ReminderPost.SUBMITTED -> {
                        db.status(current.account, row, remote)
                        NotificationEvidence.posted(c, event)
                        recordOutcome(c, "FCM 提醒已提交系统展示，已取消同一条本地预约")
                        cancel(c, row, notification = false)
                    }
                    ReminderPost.STALE -> return
                    ReminderPost.BLOCKED, ReminderPost.EXPIRED -> if (existing == null) cancel(c, row)
                }
            }
        }
    }

    fun open(c: Context, intent: Intent): String? = synchronized(gate) {
        val current = binding(c) ?: return null
        if (intent.getStringExtra("accountId") != current.account || intent.getStringExtra("generation") != current.generation) return null
        val key = intent.data?.lastPathSegment ?: return null
        ReminderDatabase(c).use { db ->
            val row = db.get(current.account, key)?.takeIf { it.status == local || it.status == remote } ?: return null
            val target = row.item.targetPath.takeIf { policy.permits(ServerEnvironment.origin + it, true) } ?: return null
            NotificationEvidence.opened(c, intent, if (row.status == local) Arrival.ALARM else Arrival.FCM)
            target
        }
    }

    private fun recordOutcome(c: Context, text: String) {
        prefs(c).edit().putString("outcome", text).putLong("outcomeAt", System.currentTimeMillis()).apply()
    }

    fun status(c: Context): JSONObject = synchronized(gate) {
        val current = binding(c)
        val p = prefs(c)
        val count = if (current == null) 0 else ReminderDatabase(c).use { db ->
            db.rows(current.account).count { it.status == scheduled && hasRemainingWindow(it.item, System.currentTimeMillis()) }
        }
        JSONObject().put("count", count).put("lastSyncAt", p.getLong("last", 0))
            .put("accessExpiresAt", if (p.getString("generation", null) == current?.generation) p.getLong("expires", 0) else 0)
            .put("result", p.getString("result", "等待同步"))
            .put("lastOutcome", p.getString("outcome", ""))
            .put("lastOutcomeAt", p.getLong("outcomeAt", 0))
            .put("batteryUnrestricted", c.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(c.packageName))
    }
}

class ReminderReconcileWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): Result = if (ReminderSync.reconcile(applicationContext)) Result.success() else Result.retry()
}

class ReminderAlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val key = intent.getStringExtra("key") ?: return
        val revision = intent.getStringExtra("revision") ?: return
        if (!key.matches(Regex("[a-f0-9]{64}")) || !revision.matches(Regex("[a-f0-9]{64}"))) return
        val pending = goAsync()
        ReminderSync.fire(context.applicationContext, key, revision, pending::finish)
    }
}

class ReminderRestoreReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED, Intent.ACTION_TIME_CHANGED,
            Intent.ACTION_TIMEZONE_CHANGED, AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED -> {
                if (intent.action == Intent.ACTION_BOOT_COMPLETED) NotificationSupport.recordBoot(context)
                ReminderSync.restore(context)
                ReminderSync.enqueue(context)
            }
        }
    }
}
