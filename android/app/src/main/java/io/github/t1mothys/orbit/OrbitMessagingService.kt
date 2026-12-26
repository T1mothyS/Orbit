package io.github.t1mothys.orbit

import android.annotation.SuppressLint

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import org.json.JSONObject
import java.text.DateFormat
import java.util.Date

// The legacy lint rule does not recognize onRegistered; this build uses the FID API.
@SuppressLint("MissingFirebaseInstanceTokenRefresh")
class OrbitMessagingService : FirebaseMessagingService() {
    override fun onRegistered(installationId: String) {
        if (!BuildConfig.FCM_CONFIGURED) return
        val p = NotificationSupport.prefs(this)
        if (p.getString("account", null) != null && !p.getBoolean("reset_pending", false)) p.edit().putString("fid", installationId).putString("fcm_state", "已注册，等待网页同步绑定").apply()
    }
    override fun onMessageReceived(message: RemoteMessage) {
        if (!BuildConfig.FCM_CONFIGURED) return
        val at = System.currentTimeMillis()
        val data = message.data
        val id = data["notificationId"] ?: return
        val account = data["accountId"] ?: return
        val generation = data["generation"] ?: return
        val reminder = data.containsKey("occurrenceKey")
        var event: DeliveryObservation? = null
        val matched = ReminderSync.withBindingChange {
            val p = NotificationSupport.prefs(this)
            if (p.getString("account", null) != account || p.getString("generation", null) != generation) {
                return@withBindingChange false
            }
            val channel = if (reminder) NotificationSupport.reminderChannel(JSONObject(data).optInt("tier"))
                else NotificationSupport.CHANNEL
            val observed = NotificationEvidence.receive(this, Arrival.FCM, id, at, channel)
            p.edit().putString("fcm_result", "收到 ${DateFormat.getTimeInstance().format(Date(at))}").apply()
            if (!reminder && NotificationSupport.show(this, (id.hashCode() and 0x3fffffff) + 2000,
                    message.notification?.title ?: "Orbit", message.notification?.body ?: "", id, account, generation, observed)) {
                NotificationEvidence.posted(this, observed)
            }
            event = observed
            true
        }
        // Revalidate the binding after releasing the gate. Verification may use the network.
        if (matched && reminder) ReminderSync.remote(this, data, event)
    }
}
