package io.github.t1mothys.orbit

import java.net.URI

object ServerEnvironment {
    val url = homeUrl(BuildConfig.APP_URL, BuildConfig.ALLOW_DEBUG_LOOPBACK)
    val origin = url.removeSuffix("/")

    internal fun homeUrl(configuredUrl: String, allowDebugLoopback: Boolean = false): String {
        val uri = URI(configuredUrl)
        if (allowDebugLoopback && uri.isDebugLoopbackOrigin()) return "http://${uri.host}:${uri.port}/"
        require(uri.scheme == "https" && uri.host != null) { "Orbit requires an HTTPS origin" }
        return "https://${uri.host}/"
    }
}

internal fun URI.isDebugLoopbackOrigin(): Boolean =
    scheme == "http" && (host == "127.0.0.1" || host == "localhost") && port in 1..65535 &&
        rawUserInfo == null && rawQuery == null && rawFragment == null
