package io.github.t1mothys.orbit

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.View
import android.webkit.CookieManager
import android.webkit.SslErrorHandler
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.net.http.SslError
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.ScrollView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.text.DateFormat
import java.util.Date

internal enum class NativeBackAction { CONSUMED, WEB_GO_BACK, FINISH }

internal fun resolveNativeBackAction(rawJsResult: String?, webCanGoBack: Boolean): NativeBackAction =
    when (rawJsResult) {
        "\"handled\"" -> NativeBackAction.CONSUMED
        "\"exit\"" -> NativeBackAction.FINISH
        else -> if (webCanGoBack) NativeBackAction.WEB_GO_BACK else NativeBackAction.FINISH
    }

class MainActivity : ComponentActivity() {
    private lateinit var web: WebView
    private lateinit var offline: LinearLayout
    private var chooser: ValueCallback<Array<Uri>>? = null
    private val appUrl = ServerEnvironment.url
    private val policy = WebOriginPolicy(appUrl, BuildConfig.ALLOW_DEBUG_LOOPBACK)
    private val origin = ServerEnvironment.origin
    private var widgetTarget: String? = null
    private var mainFrameFailed = false
    private var localStatus: TextView? = null
    private var evidenceStatus: TextView? = null
    // ComponentActivity only: there are no Fragment classes or an old Fragment dependency to upgrade.
    @SuppressLint("InvalidFragmentVersionForActivityResult")
    private val permissionLauncher = registerForActivityResult(ActivityResultContracts.RequestPermission()) { NativeSession.register(this); refreshLocalStatus(); notifyWebStatus() }
    @SuppressLint("InvalidFragmentVersionForActivityResult")
    private val files = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val value = if (result.resultCode == RESULT_OK) WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data) else null
        chooser?.onReceiveValue(value); chooser = null
    }
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        NativeSession.initialize(this)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        applyWebTheme(resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES)
        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        if (BuildConfig.DEVELOPER_TOOLS) root.addView(Button(this).apply { text = "本地通知试验"; setOnClickListener { localDialog() } })
        offline = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL; visibility = View.GONE; setPadding(24, 20, 24, 20)
            addView(TextView(this@MainActivity).apply { text = "orbit 暂时无法连接。检查网络后重试。" })
            addView(Button(this@MainActivity).apply { text = "重试 orbit"; setOnClickListener { loadOrbit() } })
            addView(Button(this@MainActivity).apply { text = "通知诊断"; setOnClickListener { localDialog() } })
        }
        root.addView(offline)
        web = WebView(this).apply {
            isFocusable = true
            isFocusableInTouchMode = true
        }
        root.addView(web, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))
        setContentView(root)
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val safeArea = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            val keyboard = WindowInsetsCompat.Type.ime()
            val bars = insets.getInsets(safeArea)
            val ime = insets.getInsets(keyboard)
            view.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
            // Keep the root's resize on older WebViews and deliver inset changes without double padding.
            WindowInsetsCompat.Builder(insets).setInsets(safeArea or keyboard, Insets.NONE).build()
        }
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEVELOPER_TOOLS)
        web.settings.apply {
            javaScriptEnabled = true; domStorageEnabled = true
            allowFileAccess = false; allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            setSupportMultipleWindows(false); javaScriptCanOpenWindowsAutomatically = false
            userAgentString += " OrbitAndroid/${BuildConfig.VERSION_NAME}"
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false)
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url
                if (trusted(url)) return false
                if (request.isForMainFrame && url.scheme in listOf("https", "http", "mailto", "tel")) {
                    try { startActivity(Intent(Intent.ACTION_VIEW, url)) } catch (_: Exception) {}
                }
                return true
            }
            override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
                handler.cancel(); mainFrameFailed = true; offline.visibility = View.VISIBLE
            }
            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) { mainFrameFailed = true; offline.visibility = View.VISIBLE }
            }
            override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
                if (trusted(Uri.parse(url))) mainFrameFailed = false
            }
            override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, error: WebResourceResponse) {
                if (request.isForMainFrame) { mainFrameFailed = true; offline.visibility = View.VISIBLE }
            }
            override fun onPageFinished(view: WebView, url: String) {
                if (!mainFrameFailed && trusted(Uri.parse(url)) && view.progress == 100) {
                    offline.visibility = View.GONE
                    // The error overlay is dismissed only after a successful main-frame response.
                    // Hide the retired selector when connected to an older hosted frontend.
                    view.evaluateJavascript("""
                        document.documentElement.dataset.orbitAndroid = 'true';
                        if (window.OrbitNative && !window.orbitNativeThemeObserver) {
                            const sync = () => window.OrbitNative.postMessage(JSON.stringify({
                                version: 1, id: 'native-theme-observer', method: 'webTheme',
                                params: { dark: document.documentElement.classList.contains('dark') }
                            }));
                            window.orbitNativeThemeObserver = new MutationObserver(sync);
                            window.orbitNativeThemeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
                            sync();
                        }
                        if (!document.getElementById('orbit-retired-server-settings')) {
                            const style = document.createElement('style');
                            style.id = 'orbit-retired-server-settings';
                            style.textContent = '#settings-android-server, #setting-result-android-server-settings { display: none !important; }';
                            document.head.appendChild(style);
                        }
                    """.trimIndent(), null)
                    view.evaluateJavascript("document.documentElement.classList.contains('dark')") { dark ->
                        if (dark == "true" || dark == "false") applyWebTheme(dark == "true")
                    }
                    view.evaluateJavascript("""(()=>{let accountId=null;try{const token=localStorage.getItem('aicalendar_token');if(token){const payload=JSON.parse(atob(token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));if(typeof payload.userId==='string')accountId=payload.userId;}}catch{}window.OrbitNative?.postMessage(JSON.stringify({version:1,id:'native-auth-observer',method:'webAuth',params:{accountId}}));})()""", null)
                }
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                if (!trusted(Uri.parse(view.url ?: ""))) { callback.onReceiveValue(null); return true }
                chooser?.onReceiveValue(null); chooser = callback
                try { files.launch(params.createIntent()) } catch (_: Exception) { chooser?.onReceiveValue(null); chooser = null }
                return true
            }
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebViewCompat.addDocumentStartJavaScript(web, """
                if (window === window.top) {
                    if (document.documentElement) document.documentElement.dataset.orbitAndroid = 'true';
                    else new MutationObserver((_, observer) => {
                        if (!document.documentElement) return;
                        document.documentElement.dataset.orbitAndroid = 'true';
                        observer.disconnect();
                    }).observe(document, { childList: true });
                }
            """.trimIndent(), setOf(origin))
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(web, "OrbitNative", setOf(origin)) { _, message, source, main, reply ->
                if (!policy.permitsWebViewUrl(source.toString(), main)) return@addWebMessageListener
                val request = try { JSONObject(message.data ?: "") } catch (_: Exception) { return@addWebMessageListener }
                val id = request.optString("id")
                val response = JSONObject().put("id", id)
                try {
                    require(request.optInt("version") == 1) { "客户端桥接版本不兼容" }
                    val params = request.optJSONObject("params") ?: JSONObject()
                    var result: JSONObject? = null
                    when (request.optString("method")) {
                        "status" -> Unit
                        "webTheme" -> {
                            applyWebTheme(params.getBoolean("dark"))
                            return@addWebMessageListener
                        }
                        "account" -> NativeSession.account(this, params.getString("accountId"))
                        "binding" -> NativeSession.bind(this, params)
                        "logout" -> { TodayWidget.clear(this); NativeSession.logout(this) }
                        "reminderSyncAccess" -> ReminderSync.access(this, params)
                        "syncReminders" -> ReminderSync.enqueue(this)
                        "batterySettings" -> try {
                            startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
                        } catch (_: ActivityNotFoundException) {
                            startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
                        }
                        "todayWidgetStatus" -> result = TodayWidget.status(this, params.getString("accountId"))
                        "todayWidgetAccess" -> TodayWidget.access(this, params.getString("accountId"), params.getString("credential"), params.getLong("expiresAt"))
                        "todayWidgetRefresh" -> {
                            TodayWidget.observeAccount(this, params.getString("accountId"))
                            TodayWidget.refresh(this)
                        }
                        "webAuth" -> {
                            val account = if (params.isNull("accountId")) null else params.getString("accountId")
                            TodayWidget.observeAccount(this, account)
                            NativeSession.observeWebAccount(this, account)
                        }
                        "abandonBinding" -> NativeSession.abandon(this, params)
                        "permission" -> askPermission()
                        "exactPermission" -> openExactAlarmSettings()
                        "notificationChannel" -> openNotificationChannel(when (params.getString("kind")) {
                            "local" -> NotificationSupport.LOCAL_CHANNEL
                            "fcm" -> NotificationSupport.CHANNEL
                            "urgent" -> NotificationSupport.URGENT_CHANNEL
                            else -> error("未知通知类别")
                        })
                        "openLocalDiagnostics" -> localDialog()
                        "scheduleLocal" -> NotificationSupport.schedule(this, params.getBoolean("exact"))
                        "cancelLocal" -> NotificationSupport.cancel(this)
                        "consumeNotification" -> if (params.optString("id") == NotificationSupport.prefs(this).getString("pending_notification", null)) NotificationSupport.prefs(this).edit().remove("pending_notification").apply()
                        else -> error("未知 Android 操作")
                    }
                    response.put("result", result ?: NativeSession.status(this))
                } catch (e: Exception) { response.put("error", e.message ?: "Android 操作失败") }
                if (localStatus != null) refreshLocalStatus()
                reply.postMessage(response.toString())
            }
        } else {
            AlertDialog.Builder(this).setMessage("请更新 Android System WebView 以启用网页通知设置。")
                .setNeutralButton("通知诊断") { _, _ -> localDialog() }.setPositiveButton("继续", null).show()
        }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            private var awaitingPage = false

            override fun handleOnBackPressed() {
                if (offline.visibility == View.VISIBLE || !trusted(Uri.parse(web.url ?: ""))) {
                    applyBackAction(resolveNativeBackAction(null, web.canGoBack()))
                    return
                }
                if (awaitingPage) return
                awaitingPage = true
                web.evaluateJavascript(
                    "(function(){try{return typeof window.__orbitHandleBack==='function'?window.__orbitHandleBack():'legacy';}catch(_){return 'legacy';}})()"
                ) { raw ->
                    awaitingPage = false
                    if (!isFinishing && !isDestroyed) applyBackAction(resolveNativeBackAction(raw, web.canGoBack()))
                }
            }
        })
        handleNotification(intent)
        handleWidget(intent)
        loadOrbit()
    }
    private fun applyBackAction(action: NativeBackAction) {
        when (action) {
            NativeBackAction.CONSUMED -> Unit
            NativeBackAction.WEB_GO_BACK -> web.goBack()
            NativeBackAction.FINISH -> finish()
        }
    }
    private fun loadOrbit() {
        val target = widgetTarget
        widgetTarget = null
        web.loadUrl(if (target != null) origin + target else appUrl)
    }
    private fun applyWebTheme(dark: Boolean) {
        WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightStatusBars = !dark
        window.decorView.setBackgroundColor(Color.parseColor(if (dark) "#0c0e12" else "#f8f9fb"))
    }
    private fun trusted(uri: Uri): Boolean = policy.permitsWebViewUrl(uri.toString(), true)
    private fun askPermission() {
        val p = NotificationSupport.prefs(this)
        if (Build.VERSION.SDK_INT >= 33 && !NotificationSupport.permission(this) && !p.getBoolean("permission_requested", false)) {
            p.edit().putBoolean("permission_requested", true).apply()
            permissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
        else if (!NotificationSupport.permission(this)) startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
    }
    private fun refreshLocalStatus() {
        val p = NotificationSupport.prefs(this)
        fun state(allowed: Boolean) = if (allowed) "已开启" else "未开启"
        val pending = p.getLong("local_due", 0L)
        val due = if (pending > 0) "\n预计触发：${DateFormat.getTimeInstance().format(Date(pending))}" else ""
        localStatus?.text = "通知权限：${state(NotificationSupport.permission(this))}\n本地通知类别：${state(NotificationSupport.channelEnabled(this, NotificationSupport.LOCAL_CHANNEL))}\n精确闹钟：${state(NotificationSupport.exactPermission(this))}$due\n${p.getString("local_result", "尚未安排")}"
        evidenceStatus?.text = NotificationEvidence.localSummary(this)
    }
    private fun openExactAlarmSettings() {
        if (Build.VERSION.SDK_INT >= 31) startActivity(Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:$packageName")))
    }
    private fun openNotificationChannel(channel: String) {
        val intent = Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
            .putExtra(Settings.EXTRA_APP_PACKAGE, packageName).putExtra(Settings.EXTRA_CHANNEL_ID, channel)
        startActivity(intent)
    }
    private fun localDialog() {
        if (localStatus != null) return
        val padding = (16 * resources.displayMetrics.density).toInt()
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL; setPadding(padding, padding, padding, padding)
        }
        content.addView(TextView(this).apply {
            text = "安排测试后按 Home 或锁屏，先查看系统通知栏，再回来对照结果。非精确测试可能延迟。手机重启后需重新安排。联网后可在设置里测试谷歌推送。"
            setPadding(0, 0, 0, padding)
        })
        localStatus = TextView(this).also { content.addView(it); it.setPadding(0, 0, 0, padding) }
        val actions = buildList<Pair<String, () -> Unit>> {
            add("授权系统通知" to { askPermission() })
            add("本地通知类别设置" to { openNotificationChannel(NotificationSupport.LOCAL_CHANNEL) })
            if (Build.VERSION.SDK_INT >= 31) add("开启闹钟和提醒" to { openExactAlarmSettings() })
            add("一分钟后精确测试" to { NotificationSupport.schedule(this@MainActivity, true) })
            add("非精确测试（可能延迟）" to { NotificationSupport.schedule(this@MainActivity, false) })
            add("取消本地测试" to { NotificationSupport.cancel(this@MainActivity) })
        }
        actions.forEach { (label, action) ->
            content.addView(Button(this).apply {
                text = label; minHeight = (48 * resources.displayMetrics.density).toInt()
                setOnClickListener {
                    try { action() } catch (e: Exception) {
                        AlertDialog.Builder(this@MainActivity).setMessage(e.message).setPositiveButton("确定", null).show()
                    }
                    refreshLocalStatus()
                    notifyWebStatus()
                }
            })
        }
        evidenceStatus = TextView(this).also { content.addView(it); it.setPadding(0, padding, 0, 0) }
        refreshLocalStatus()
        AlertDialog.Builder(this).setTitle("Orbit 通知诊断")
            .setView(ScrollView(this).apply { addView(content) })
            .setNegativeButton("关闭", null).create().apply {
                setOnDismissListener { localStatus = null; evidenceStatus = null }; show()
            }
    }
    private fun handleNotification(intent: Intent?) {
        if (intent?.action == ReminderSync.openAction) {
            widgetTarget = ReminderSync.open(this, intent)
            return
        }
        val p = NotificationSupport.prefs(this)
        val id = intent?.getStringExtra("notificationId") ?: return
        val account = intent.getStringExtra("accountId") ?: return
        val generation = intent.getStringExtra("generation") ?: return
        ReminderSync.withBindingChange {
            if (p.getString("account", null) == account && p.getString("generation", null) == generation) {
                NotificationEvidence.opened(this, intent, Arrival.FCM)
                p.edit().putString("pending_notification", id)
                    .putString("fcm_result", "已打开通知入口 ${DateFormat.getTimeInstance().format(Date())}").apply()
            }
        }
    }
    private fun handleWidget(intent: Intent) {
        if (intent.action == TodayWidget.openAction) widgetTarget = TodayWidget.target(this, intent)
    }
    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); setIntent(intent); handleNotification(intent); handleWidget(intent); loadOrbit() }
    private fun notifyWebStatus() {
        if (::web.isInitialized && trusted(Uri.parse(web.url ?: ""))) web.evaluateJavascript("window.dispatchEvent(new Event('orbit:android-state'))", null)
    }
    override fun onResume() { super.onResume(); ReminderSync.sampleNotifications(this); ReminderSync.restore(this); ReminderSync.enqueue(this); NativeSession.compensate(this); NativeSession.retryReset(this); NativeSession.register(this, true); NotificationSupport.clearObsoleteTest(this); refreshLocalStatus(); notifyWebStatus() }
    override fun onDestroy() { chooser?.onReceiveValue(null); web.destroy(); super.onDestroy() }
}
