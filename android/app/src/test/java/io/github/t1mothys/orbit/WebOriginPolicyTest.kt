package io.github.t1mothys.orbit

import org.junit.Assert.assertFalse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class WebOriginPolicyTest {
    private val policy = WebOriginPolicy("https://orbit.example.invalid/today")
    @Test fun configuredServerUsesItsOwnOrigin() {
        val policy = WebOriginPolicy(ServerEnvironment.url, BuildConfig.ALLOW_DEBUG_LOOPBACK)
        assertTrue(policy.permits(ServerEnvironment.origin + "/today", true))
        assertFalse(policy.permits(ServerEnvironment.origin, false))
        assertFalse(policy.permits("https://retired-server.invalid", true))
    }
    @Test fun coldStartUsesHomeEvenWithALegacyConfiguredPath() {
        assertEquals("https://orbit.example.invalid/", ServerEnvironment.homeUrl("https://orbit.example.invalid/today"))
        assertEquals(ServerEnvironment.origin + "/", ServerEnvironment.url)
    }
    @Test fun fixedOriginMainFrameOnly() {
        assertTrue(policy.permits("https://orbit.example.invalid/assistant?conversation=123", true))
        assertTrue(policy.permits("https://orbit.example.invalid", true))
        assertFalse(policy.permits("https://orbit.example.invalid", false))
    }
    @Test fun rejectOriginAndCredentialConfusion() {
        for (url in listOf("http://orbit.example.invalid", "https://orbit.example.invalid.evil.test", "https://evil.test@orbit.example.invalid", "https://orbit.example.invalid:8443", "file:///etc/passwd", "javascript:alert(1)", "data:text/html,test", "about:blank", "https://[invalid")) {
            assertFalse(url, policy.permits(url, true))
        }
    }

    @Test fun debugHomeUrlKeepsTheLoopbackHostAndPort() {
        assertEquals("http://127.0.0.1:4198/", ServerEnvironment.homeUrl("http://127.0.0.1:4198/today", true))
        assertEquals("http://localhost:8080/", ServerEnvironment.homeUrl("http://localhost:8080", true))
        assertEquals("https://orbit.example.invalid/", ServerEnvironment.homeUrl("https://orbit.example.invalid/today", true))
        assertThrows(IllegalArgumentException::class.java) { ServerEnvironment.homeUrl("http://localhost:8080") }
    }

    @Test fun debugLoopbackRequiresOptInAndAnExactMainFrameOrigin() {
        val url = "http://127.0.0.1:4198"
        val local = WebOriginPolicy(url, true)
        assertTrue(local.permits("$url/today?filter=all#list", true))
        assertFalse(local.permits(url, false))
        assertFalse(WebOriginPolicy(url).permits(url, true))
        for (other in listOf("http://localhost:4198", "http://127.0.0.1:4199", "http://127.0.0.1",
            "http://127.0.0.2:4198", "https://127.0.0.1:4198", "http://user@127.0.0.1:4198")) {
            assertFalse(other, local.permits(other, true))
        }
        assertTrue(WebOriginPolicy("http://localhost:4198", true).permits("http://localhost:4198/today", true))
    }

    @Test fun invalidDebugConfigurationCannotEnableCleartext() {
        for (url in listOf("http://remote.example.invalid:4198", "http://localhost", "http://localhost:0",
            "http://localhost:65536", "http://user@localhost:4198", "http://localhost:4198?x=1",
            "http://localhost:4198#fragment")) {
            assertFalse(url, WebOriginPolicy(url, true).permits(url, true))
            assertThrows(IllegalArgumentException::class.java) { ServerEnvironment.homeUrl(url, true) }
        }
        assertTrue(WebOriginPolicy("https://orbit.example.invalid", true).permits("https://orbit.example.invalid/today", true))
        assertFalse(WebOriginPolicy("https://orbit.example.invalid", true).permits("http://orbit.example.invalid:4198", true))
    }

    @Test fun webViewNormalizesPort80OnlyWhenItIsTheConfiguredDebugPort() {
        val local = WebOriginPolicy("http://localhost:80", true)
        assertTrue(local.permits("http://localhost:80", true))
        assertFalse(local.permits("http://localhost", true))
        assertTrue(local.permitsWebViewUrl("http://localhost/today", true))
        assertFalse(local.permitsWebViewUrl("http://localhost", false))
        assertFalse(local.permitsWebViewUrl("http://localhost:4198", true))
        assertFalse(local.permitsWebViewUrl("http://user@localhost", true))
        assertFalse(WebOriginPolicy("http://localhost:4198", true).permitsWebViewUrl("http://localhost", true))
    }

    @Test fun nativeBackHonorsHandledAndExitRegardlessOfWebHistory() {
        for (hasHistory in listOf(false, true)) {
            assertEquals(NativeBackAction.CONSUMED, resolveNativeBackAction("\"handled\"", hasHistory))
            assertEquals(NativeBackAction.FINISH, resolveNativeBackAction("\"exit\"", hasHistory))
        }
    }

    @Test fun nativeBackFallsBackToBrowserHistoryForLegacyAndUnexpectedResults() {
        for (result in listOf(null, "null", "\"legacy\"", "\"unexpected\"", "true")) {
            assertEquals(NativeBackAction.WEB_GO_BACK, resolveNativeBackAction(result, true))
            assertEquals(NativeBackAction.FINISH, resolveNativeBackAction(result, false))
        }
    }
}
