package io.github.t1mothys.orbit

import java.net.URI

object ServerEnvironment {
    val url = homeUrl(BuildConfig.APP_URL)
    val origin = url.removeSuffix("/")

    internal fun homeUrl(configuredUrl: String): String =
        URI(configuredUrl).let { "${it.scheme}://${it.host}/" }
}
