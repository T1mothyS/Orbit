import java.util.Properties
import java.net.URI
import com.google.gms.googleservices.GoogleServicesTask
import groovy.json.JsonSlurper
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins { id("com.android.application") }
val personal = providers.gradleProperty("orbitPersonal").orNull == "true"
val orbitApplicationId = if (personal) "io.github.t1mothys.orbit.personal" else "io.github.t1mothys.orbit"
val requestedTasks = gradle.startParameter.taskNames.map { it.substringAfterLast(':') }
val debugOnly = requestedTasks.isNotEmpty() && requestedTasks.all { it.contains("Debug", ignoreCase = true) }
val debugLocalUrl = providers.gradleProperty("orbitDebugLocalUrl").orNull?.let { value ->
    val uri = runCatching { URI(value) }.getOrNull()
    require(uri != null && uri.scheme == "http" && uri.host in setOf("127.0.0.1", "localhost") &&
        uri.port in 1..65535 && uri.rawUserInfo == null && uri.rawQuery == null && uri.rawFragment == null) {
        "orbitDebugLocalUrl requires HTTP, 127.0.0.1 or localhost, an explicit port, and no credentials, query or fragment"
    }
    "http://${uri.host}:${uri.port}/"
}
fun checkReleaseUrl() {
    require(debugLocalUrl == null) { "orbitDebugLocalUrl is Debug-only and cannot be used in a Release build" }
}
val releaseRequested = requestedTasks.any { it in setOf("assembleRelease", "bundleRelease") }
if (releaseRequested) checkReleaseUrl()

val firebaseFile = file("google-services.json")
val firebasePackages = if (firebaseFile.isFile) {
    val config = try { JsonSlurper().parse(firebaseFile) as? Map<*, *> }
    catch (_: Exception) { error("Invalid Firebase configuration in google-services.json") }
    fun child(parent: Any?, key: String) = (parent as? Map<*, *>)?.get(key)
    (config?.get("client") as? List<*>).orEmpty().mapNotNull { client ->
        val info = child(child(client, "client_info"), "android_client_info")
        child(info, "package_name") as? String
    }.toSet()
} else emptySet()
val debugFirebase = "$orbitApplicationId.debug" in firebasePackages
val releaseFirebase = orbitApplicationId in firebasePackages
if (debugFirebase || (!debugOnly && releaseFirebase)) {
    apply(plugin = "com.google.gms.google-services")
    // The plugin registers a task for every variant even with a one-client JSON file.
    tasks.withType<GoogleServicesTask>().configureEach {
        if ((name == "processDebugGoogleServices" && !debugFirebase) ||
            (name == "processReleaseGoogleServices" && !releaseFirebase)) {
            // Avoid merging resources left by a prior build with a matching client.
            outputDirectory.set(layout.buildDirectory.dir("generated/res/disabled-google-services/$name"))
            enabled = false
        }
    }
}

val orbitConfig = Properties().apply {
    val configFile = rootProject.file("orbit.local.properties")
    if (configFile.exists()) configFile.inputStream().use { load(it) }
}
val appUrl = providers.gradleProperty("orbitAppUrl").orNull ?: orbitConfig.getProperty("appUrl")
if (appUrl != null) {
    val parsedUrl = runCatching { URI(appUrl) }.getOrNull()
    require(parsedUrl != null && parsedUrl.scheme == "https" && parsedUrl.host != null &&
        parsedUrl.userInfo == null && parsedUrl.port == -1 && parsedUrl.query == null && parsedUrl.fragment == null) {
        "appUrl must be a public HTTPS URL without credentials, port, query or fragment"
    }
} else if (debugLocalUrl == null) {
    error("Set appUrl in android/orbit.local.properties (fixed public HTTPS URL, no credentials)")
}
val releaseSigningFile = rootProject.file(if (personal) "signing.personal.local.properties" else "signing.local.properties")
val loadReleaseSigning = !debugOnly && debugLocalUrl == null && releaseSigningFile.isFile
val releaseSigning = Properties().apply {
    if (loadReleaseSigning) releaseSigningFile.inputStream().use { load(it) }
}
fun checkRelease() {
    checkReleaseUrl()
    require(loadReleaseSigning) {
        "Release requires the matching keystore configuration in ${releaseSigningFile.name}"
    }
    require((!personal && !firebaseFile.isFile) || releaseFirebase) {
        "Release requires its matching Firebase client configuration for $orbitApplicationId"
    }
}
if (releaseRequested) checkRelease()
gradle.taskGraph.whenReady {
    // Include aggregate and abbreviated tasks that actually package a Release artifact.
    if (allTasks.any { it.path in setOf(":app:packageRelease", ":app:packageReleaseBundle", ":app:signReleaseBundle") }) {
        checkRelease()
    }
}
val orbitVersion = JsonSlurper().parse(rootProject.file("../package.json")) as Map<*, *>
android {
    namespace = "io.github.t1mothys.orbit"
    compileSdk = 36
    defaultConfig {
        applicationId = orbitApplicationId
        minSdk = 26
        targetSdk = 36
        versionCode = 77000
        versionName = orbitVersion["version"] as String
        manifestPlaceholders["orbitAppLabel"] = if (personal) "orbit 个人版" else "orbit"
        buildConfigField("String", "APP_URL", "\"${appUrl.orEmpty().replace("\\", "\\\\").replace("\"", "\\\"")}\"")
        buildConfigField("boolean", "FCM_CONFIGURED", releaseFirebase.toString())
        buildConfigField("boolean", "ALLOW_DEBUG_LOOPBACK", "false")
        buildConfigField("boolean", "DEVELOPER_TOOLS", "false")
    }
    buildFeatures { buildConfig = true }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    signingConfigs {
        if (loadReleaseSigning) create("orbitRelease") {
            fun read(key: String): String = releaseSigning.getProperty(key)?.takeIf { it.isNotBlank() }
                ?: error("Missing signing setting: $key")
            storeFile = rootProject.file(read("storeFile"))
            storePassword = read("storePassword")
            keyAlias = read("keyAlias")
            keyPassword = read("keyPassword")
        }
    }
    buildTypes {
        getByName("debug") {
            applicationIdSuffix = ".debug"
            manifestPlaceholders["orbitAppLabel"] = if (personal) "orbit 个人 Debug" else "orbit Debug"
            buildConfigField("boolean", "FCM_CONFIGURED", debugFirebase.toString())
            buildConfigField("boolean", "DEVELOPER_TOOLS", (providers.gradleProperty("orbitDeveloperTools").orNull == "true").toString())
            if (debugLocalUrl != null) {
                buildConfigField("String", "APP_URL", "\"$debugLocalUrl\"")
                buildConfigField("boolean", "ALLOW_DEBUG_LOOPBACK", "true")
            }
        }
        getByName("release") {
            isMinifyEnabled = false
            signingConfigs.findByName("orbitRelease")?.let { signingConfig = it }
        }
    }
}
kotlin { compilerOptions { jvmTarget.set(JvmTarget.JVM_17) } }
dependencies {
    implementation("androidx.work:work-runtime-ktx:2.10.5")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("androidx.webkit:webkit:1.16.0")
    implementation("com.google.firebase:firebase-messaging:25.1.3")
    implementation("com.google.firebase:firebase-installations:19.1.2")
    testImplementation("junit:junit:4.13.2")
}
