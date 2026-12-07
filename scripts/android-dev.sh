#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
ANDROID_DIR="$ROOT_DIR/android"
DEFAULT_APK="$ANDROID_DIR/app/build/outputs/apk/debug/app-debug.apk"
BUILD_TOOLS_VERSION=36.0.0
DEBUG_PACKAGE=io.github.t1mothys.orbit.debug
PERSONAL_DEBUG_PACKAGE=io.github.t1mothys.orbit.personal.debug

usage() {
    cat <<'HELP'
Usage: scripts/android-dev.sh <command>
  doctor
  build [--local-url http://127.0.0.1:4198] [--dev-tools] [--personal]
  install [--serial <id>] [--apk <path>]
  reverse [--port 4198] [--serial <id>]
  logs [--serial <id>] [--package <debug package>]
  wireless pair <host:port> <code>
  wireless connect <host:port>
HELP
}

fail() {
    printf '%s\n' "$*" >&2
    exit 1
}

is_jdk17() {
    local candidate=$1 version
    [[ -n "$candidate" && -x "$candidate/bin/java" && -x "$candidate/bin/javac" ]] || return 1
    version=$("$candidate/bin/javac" -version 2>&1) || return 1
    [[ "$version" == "javac 17" || "$version" == "javac 17."* ]]
}

find_java() {
    local candidate brew_jdk system_jdk javac_path
    if is_jdk17 "${JAVA_HOME:-}"; then printf '%s\n' "$JAVA_HOME"; return; fi
    if command -v brew >/dev/null 2>&1; then
        brew_jdk=$(brew --prefix openjdk@17 2>/dev/null || true)
        for candidate in "$brew_jdk/libexec/openjdk.jdk/Contents/Home" "$brew_jdk/libexec" "$brew_jdk"; do
            if is_jdk17 "$candidate"; then printf '%s\n' "$candidate"; return; fi
        done
    fi
    if [[ -x /usr/libexec/java_home ]]; then
        system_jdk=$(/usr/libexec/java_home -v 17 2>/dev/null || true)
        if is_jdk17 "$system_jdk"; then printf '%s\n' "$system_jdk"; return; fi
    fi
    javac_path=$(command -v javac || true)
    if [[ -n "$javac_path" && -x "$javac_path" ]] && command -v realpath >/dev/null 2>&1; then
        candidate=$(dirname "$(dirname "$(realpath "$javac_path")")")
        if is_jdk17 "$candidate"; then printf '%s\n' "$candidate"; fi
    fi
}

find_sdk() {
    local configured='' candidate
    if [[ -f "$ANDROID_DIR/local.properties" ]]; then
        configured=$(sed -n -E 's/^[[:space:]]*sdk\.dir[[:space:]]*=[[:space:]]*//p' "$ANDROID_DIR/local.properties" |
            tail -n 1 | tr -d '\r' | sed -E 's/\\([ :\\])/\1/g')
    fi
    for candidate in "${ANDROID_HOME:-}" "${ANDROID_SDK_ROOT:-}" "$configured" "$HOME/Library/Android/sdk" "$HOME/Android/Sdk"; do
        if [[ -n "$candidate" && -d "$candidate" ]]; then
            (cd "$candidate" && pwd)
            return
        fi
    done
}

find_adb() {
    if command -v adb >/dev/null 2>&1; then
        command -v adb
    elif [[ -n "$SDK" && -x "$SDK/platform-tools/adb" ]]; then
        printf '%s\n' "$SDK/platform-tools/adb"
    elif [[ -x /opt/homebrew/bin/adb ]]; then
        printf '%s\n' /opt/homebrew/bin/adb
    fi
}

require_adb() {
    [[ -n "$ADB" ]] || fail "adb not found. Install Android Platform-Tools or configure the Android SDK."
}

select_device() {
    local requested=$1 devices serial state count=0
    devices=$("$ADB" devices) || fail "Unable to list adb devices."
    while IFS=$'\t ' read -r serial state _; do
        [[ "$state" == device ]] || continue
        if [[ -n "$requested" && "$serial" != "$requested" ]]; then continue; fi
        SERIAL=$serial
        count=$((count + 1))
    done <<< "$devices"
    if [[ -n "$requested" && "$count" -eq 0 ]]; then fail "Device $requested is not online in adb."; fi
    [[ "$count" -ne 0 ]] || fail "No online adb device. Connect it and authorize debugging."
    [[ "$count" -eq 1 ]] || fail "Multiple adb devices are online. Specify --serial <id>."
}

debug_package() {
    [[ "$1" == "$DEBUG_PACKAGE" || "$1" == "$PERSONAL_DEBUG_PACKAGE" ]]
}

valid_port() {
    local port=$1
    [[ "$port" =~ ^[0-9]{1,5}$ ]] && ((10#$port >= 1 && 10#$port <= 65535))
}

doctor() {
    local status=0
    if [[ -n "$JDK" ]]; then
        printf 'JDK 17: %s (%s)\n' "$JDK" "$("$JDK/bin/javac" -version 2>&1)"
    else
        printf 'JDK 17: missing\n'
        status=1
    fi
    printf 'Android SDK: %s\n' "${SDK:-missing}"
    if [[ -n "$SDK" && -f "$SDK/platforms/android-36/android.jar" ]]; then
        printf 'Android Platform 36: installed\n'
    else
        printf 'Android Platform 36: missing\n'
        status=1
    fi
    if [[ -n "$SDK" && -x "$AAPT2" ]]; then
        printf 'Android Build-Tools %s: installed\n' "$BUILD_TOOLS_VERSION"
    else
        printf 'Android Build-Tools %s: missing\n' "$BUILD_TOOLS_VERSION"
        status=1
    fi
    if [[ -f "$ANDROID_DIR/local.properties" ]]; then
        printf 'android/local.properties: present\n'
    else
        printf 'android/local.properties: absent\n'
    fi
    if [[ -f "$ANDROID_DIR/orbit.local.properties" ]]; then
        printf 'android/orbit.local.properties: present\n'
    else
        printf 'android/orbit.local.properties: absent (optional for --local-url)\n'
    fi
    if [[ -n "$ADB" ]]; then
        printf 'adb: %s\n' "$ADB"
        "$ADB" version || status=1
        "$ADB" devices -l || status=1
    else
        printf 'adb: missing\n'
        status=1
    fi
    return "$status"
}

build() {
    local local_url='' developer_tools=false personal=false hash bytes
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --local-url) [[ -n "${2:-}" && "$2" != --* ]] || fail "Missing --local-url value."; local_url=$2; shift ;;
            --dev-tools) developer_tools=true ;;
            --personal) personal=true ;;
            *) fail "Unknown build option: $1" ;;
        esac
        shift
    done
    [[ -n "$JDK" ]] || fail "JDK 17 is required. Run doctor."
    [[ -n "$SDK" && -f "$SDK/platforms/android-36/android.jar" && -x "$AAPT2" ]] ||
        fail "Android Platform 36 and Build-Tools $BUILD_TOOLS_VERSION are required. Run doctor."
    export JAVA_HOME="$JDK" ANDROID_HOME="$SDK" ANDROID_SDK_ROOT="$SDK"
    set -- -p "$ANDROID_DIR" :app:assembleDebug :app:lintDebug :app:testDebugUnitTest --no-daemon \
        "-PorbitDeveloperTools=$developer_tools" "-PorbitPersonal=$personal"
    if [[ -n "$local_url" ]]; then set -- "$@" "-PorbitDebugLocalUrl=$local_url"; fi
    sh "$ANDROID_DIR/gradlew" "$@"
    [[ -f "$DEFAULT_APK" ]] || fail "Gradle did not produce the expected Debug APK."
    bytes=$(wc -c < "$DEFAULT_APK" | tr -d '[:space:]')
    if command -v shasum >/dev/null 2>&1; then
        hash=$(shasum -a 256 "$DEFAULT_APK")
    else
        hash=$(sha256sum "$DEFAULT_APK")
    fi
    printf 'APK: %s\nSize: %s bytes\nSHA-256: %s\n' "$DEFAULT_APK" "$bytes" "${hash%% *}"
}

device_command() {
    local command=$1 requested='' apk="$DEFAULT_APK" port=4198 package="$DEBUG_PACKAGE" badging pid
    shift
    while [[ $# -gt 0 ]]; do
        [[ -n "${2:-}" && "$2" != --* ]] || fail "Missing value for $1."
        case "$command:$1" in
            *:--serial) requested=$2 ;;
            install:--apk) apk=$2 ;;
            reverse:--port) port=$2 ;;
            logs:--package) package=$2 ;;
            *) fail "Unknown $command option: $1" ;;
        esac
        shift 2
    done
    require_adb
    case "$command" in
        install)
            [[ -f "$apk" ]] || fail "APK does not exist: $apk"
            [[ -n "$SDK" && -x "$AAPT2" ]] || fail "Build-Tools $BUILD_TOOLS_VERSION is required to verify the APK."
            apk="$(cd "$(dirname -- "$apk")" && pwd)/$(basename -- "$apk")"
            badging=$("$AAPT2" dump badging "$apk") || fail "Could not read the APK manifest."
            package=$(sed -n "s/^package: name='\([^']*\)'.*/\1/p" <<< "$badging")
            debug_package "$package" || fail "Refusing installation. APK must use an Orbit .debug package name."
            select_device "$requested"
            "$ADB" -s "$SERIAL" install -r "$apk"
            ;;
        reverse)
            valid_port "$port" || fail "Port must be between 1 and 65535."
            port=$((10#$port))
            select_device "$requested"
            "$ADB" -s "$SERIAL" reverse "tcp:$port" "tcp:$port"
            "$ADB" -s "$SERIAL" reverse --list
            ;;
        logs)
            debug_package "$package" || fail "Select an Orbit .debug package."
            select_device "$requested"
            if ! pid=$("$ADB" -s "$SERIAL" shell pidof -s "$package" | tr -d '\r') ||
                [[ ! "$pid" =~ ^[0-9]+$ ]]; then
                fail "Start $package before collecting its logs."
            fi
            "$ADB" -s "$SERIAL" logcat --pid="$pid" 'chromium:V' 'WebView:V' 'AndroidRuntime:E' '*:V'
            ;;
    esac
}

wireless() {
    local action=${1:-} address=${2:-}
    if [[ ! "$address" =~ ^([A-Za-z0-9._-]+|\[[A-Fa-f0-9:%]+\]):([0-9]{1,5})$ ]] ||
        ! valid_port "${BASH_REMATCH[2]}"; then
        fail "Use the host:port shown in Android Wireless debugging."
    fi
    require_adb
    case "$action" in
        pair)
            [[ $# -eq 3 && "$3" =~ ^[0-9]{6}$ ]] || fail "Pairing requires the six-digit Android pairing code."
            printf '%s\n' "$3" | "$ADB" pair "$address"
            ;;
        connect)
            [[ $# -eq 2 ]] || fail "Connect requires only host:port."
            "$ADB" connect "$address"
            ;;
        *) fail "Choose wireless pair or wireless connect." ;;
    esac
}

command=${1:-help}
if [[ "$command" == help || "$command" == --help || "$command" == -h ]]; then usage; exit; fi
shift
SDK=$(find_sdk)
AAPT2="$SDK/build-tools/$BUILD_TOOLS_VERSION/aapt2"
ADB=$(find_adb)
case "$command" in
    doctor|build)
        JDK=$(find_java)
        if [[ "$command" == doctor ]]; then
            [[ $# -eq 0 ]] || fail "doctor takes no arguments."
            doctor
        else
            build "$@"
        fi
        ;;
    install|reverse|logs) device_command "$command" "$@" ;;
    wireless) wireless "$@" ;;
    *) usage >&2; fail "Unknown command: $command" ;;
esac
