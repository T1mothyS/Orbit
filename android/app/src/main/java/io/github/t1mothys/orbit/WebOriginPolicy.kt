package io.github.t1mothys.orbit

import java.net.URI

/** One fixed origin, with no credentials, port aliases or privileged subframes. */
class WebOriginPolicy(appUrl: String, allowDebugLoopback: Boolean = false) {
    private val allowed = URI(appUrl)
    private val debugLoopback = allowDebugLoopback && allowed.isDebugLoopbackOrigin()

    fun permits(value: String, mainFrame: Boolean): Boolean = permits(value, mainFrame, false)

    // Chromium omits HTTP's default port from WebView URLs and bridge source origins.
    internal fun permitsWebViewUrl(value: String, mainFrame: Boolean): Boolean = permits(value, mainFrame, true)

    private fun permits(value: String, mainFrame: Boolean, fromWebView: Boolean): Boolean {
        if (!mainFrame) return false
        return try {
            val uri = URI(value)
            val expectedScheme = if (debugLoopback) "http" else "https"
            val expectedPort = if (debugLoopback) allowed.port else -1
            val portMatches = uri.port == expectedPort || (fromWebView && debugLoopback && expectedPort == 80 &&
                uri.port == -1 && uri.rawAuthority == uri.host)
            uri.scheme == expectedScheme && uri.host?.equals(allowed.host, ignoreCase = true) == true &&
                portMatches && uri.rawUserInfo == null
        } catch (_: Exception) { false }
    }
}
