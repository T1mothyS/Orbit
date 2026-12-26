# Orbit Android 构建

状态：一期试验。Kotlin / Android WebView 在线壳，包名 `io.github.t1mothys.orbit`。行为和设备验收合同见 [架构](../docs/ARCHITECTURE.md#android-客户端与-push) 与 [测试矩阵](../docs/archive/engineering/TEST-MATRIX-20261018.md#android-一期)。已有账号级本地通知快照和原生对账；业务页面仍在线，厂商 Push 暂无接入。

## 连接正式站点

Android 应用显示名称为「orbit」。常规冷启动进入构建时配置的 HTTPS 站点首页 `/`，旧配置中的 `/today` 路径也会归一到首页。小组件和已绑定通知的深链接继续打开对应事项。连接失败时可重试。原生容器统一处理系统栏、刘海和键盘边距，状态栏图标随网页明暗主题切换。覆盖安装继续使用既有正式环境的 WebView 登录、缓存、安装身份和小组件账户范围。旧测试环境的登录、小组件凭据和待解绑记录与正式站点隔离。

系统返回键和系统返回手势先交给受信任的 Web 页面处理，按浮层、抽屉、二级页、首页的层级返回，首页再退出应用。旧网页、离线界面或未取得有效响应时，原生按 WebView 历史返回，历史为空则退出。

## 工具链

使用 JDK 17、Android SDK Platform 36 / Build Tools 36.0.0、Gradle Wrapper 9.6.0、AGP 9.4.0（内置 Kotlin）。工具链放在项目级或用户缓存目录，不修改全局 PATH。首次运行需要访问 Google Maven、Maven Central 和 Gradle 下载站。原仓库在 Windows 非 ASCII 路径内，`android.overridePathCheck=true` 只关闭 AGP 路径预检查；实际构建和 lint 仍需通过。

1. 在被忽略的 `android/local.properties` 填入 `sdk.dir=C\:/path/to/AndroidSdk`，Windows 盘符冒号需要转义。
2. 连接 HTTPS 站点的构建在被忽略的 `android/orbit.local.properties` 填入 `appUrl=https://your-public-site.example/`。只允许无端口、凭据、query、fragment 的 HTTPS URL；安装包固定使用该站点。Debug 使用下文的本地预览参数时可省略此文件。
3. 按需配置 Firebase。未配置也可以编译、安装、登录、聊天和测试本地通知。

```powershell
$env:JAVA_HOME = 'C:\path\to\jdk-17'
.\android\gradlew.bat -p android :app:assembleDebug :app:lintDebug :app:testDebugUnitTest --no-daemon
# Windows 非 ASCII 路径：使用用户缓存中的独立 ASCII 副本验证，再把 APK 放回原输出路径。
.\scripts\build-android.ps1 -JavaHome $env:JAVA_HOME
# 生成 android/app/build/outputs/apk/debug/app-debug.apk
& 'C:\path\to\AndroidSdk\platform-tools\adb.exe' install -r .\android\app\build\outputs\apk\debug\app-debug.apk
```

`versionName` 直接读取根 `package.json`；`versionCode` 在 `app/build.gradle.kts` 维护，发布新安装包时递增。调试 APK 仅适用于本轮试验；正式 release 需要独立签名、禁用 WebView 调试并单独授权发布。禁止提交签名文件和密码。

### macOS / Linux 的 Debug 与 ADB

常规 Debug 为 `io.github.t1mothys.orbit.debug`（orbit Debug），加 `--personal` 得到 `io.github.t1mothys.orbit.personal.debug`（orbit 个人 Debug）。两者可与正式包并存，应用数据独立。脚本按 `JAVA_HOME`、Homebrew JDK 17 或系统 JDK 17 探测 Java，并从 `ANDROID_HOME`、`ANDROID_SDK_ROOT`、`android/local.properties` 或用户 SDK 目录查找 SDK。macOS 可通过 Homebrew 安装 `openjdk@17`、`android-platform-tools` 和 `android-commandlinetools`，再用 SDK Manager 安装 `platforms;android-36` 与 `build-tools;36.0.0`。

先在开发电脑运行使用隔离数据的 Orbit 预览服务，将端口设为 4198，再执行以下命令。

```sh
./scripts/android-dev.sh doctor
./scripts/android-dev.sh build --local-url http://127.0.0.1:4198 --dev-tools
./scripts/android-dev.sh install
./scripts/android-dev.sh reverse --port 4198
./scripts/android-dev.sh logs
```

`build` 同时运行 Debug lint 和 JVM 单测，并输出 APK、大小与 SHA-256。默认连接 HTTPS。`--local-url` 仅允许含显式端口的 `http://127.0.0.1` 或 `http://localhost`，Release 构建会拒绝该参数。`install` 先读 APK 包名，只覆盖安装同包名 Orbit Debug。多台设备在线时，给 `install`、`reverse`、`logs` 加 `--serial <id>`；个人 Debug 的日志加 `--package io.github.t1mothys.orbit.personal.debug`。同一 APK 输出路径会被后续构建覆盖，可用 `install --apk <path>` 安装先前保留的制品。

Android 11 或更新版本可在「无线调试」中按配对页面的地址、端口和六位代码运行 `./scripts/android-dev.sh wireless pair <host:port> <code>`。再以无线调试主页面显示的地址和端口运行 `./scripts/android-dev.sh wireless connect <host:port>`，通过 `doctor` 确认设备上线。

## 正式 APK

使用现有应用签名材料。在被忽略的 `android/signing.local.properties` 配置 `storeFile`、`storePassword`、`keyAlias`、`keyPassword`。不要更换发布证书。已有正式 FCM 的安装包必须沿用同一 Firebase 客户端配置。

macOS / Linux 可运行 `sh android/gradlew -p android :app:assembleRelease --no-daemon`，Windows 用 `android\gradlew.bat`。输出位于 `android/app/build/outputs/apk/release/`。使用 Android Build Tools 的 `apksigner verify --print-certs` 与上一正式包比较证书指纹，再记录版本、大小、SHA-256、覆盖安装及启动结果。调试构建只用于本地验证。

### 原签名暂不可用时的个人版

原 APK 可以用于核对包名与证书指纹。覆盖安装需要持有匹配的原私钥。个人版使用 `io.github.t1mothys.orbit.personal` 和独立长期签名，可与旧版并装。把个人版登记到同一 Firebase 项目，下载包含个人包名的客户端配置。将个人签名配置放在被忽略的 `android/signing.personal.local.properties`，密钥库放在受保护的位置并另做安全备份。构建使用 `-PorbitPersonal=true`，校验包名、版本、签名和 Firebase 资源后再交付。正式包与个人版签名配置分别读取。

在新包登录同一个 Orbit 账号可读取已有数据。重新授权通知、注册设备及添加桌面组件。优先用测试账号验证新包，切换正式账号时检查旧安装已退出并解绑，以免两个安装同时接收正式提醒。

## 桌面今日待办

在手机桌面长按空白处，打开系统小组件列表并添加「orbit 今日待办」。添加后打开 Orbit，沿用正式站点和已登录账号同步。点击标题打开今日，点击任务打开对应事项，点「刷新」主动同步。系统约每 30 分钟安排后台更新，实际频率由桌面和省电策略决定。可调整大小查看更多任务。组件会将可用的额外高度分配给标题和任务行，便于点击。组件通过原生桌面接口运行，无需 Google Play 服务。服务端需提供 [今日待办接口](../docs/ARCHITECTURE.md#今日待办小组件)。切换账户后清理旧快照，断网时同日最后一次同步可继续展示。

## Firebase 配置

客户端锁定 Firebase Messaging `25.1.3` / Installations `19.1.2`；服务端锁定 `firebase-admin` `14.5.0`（Node >=22）。按官方 FID API 使用 `register` / `onRegistered` / `unregister` 和 Admin `fid` 目标，不使用已弃用的 token 注册链路。

- 用户自建 Firebase 项目，注册上述包名、开启 Cloud Messaging，下载配置到被忽略的 `android/app/google-services.json`。
- 变体只使用与实际包名匹配的 Firebase 客户端。只有正式包客户端的配置仍能构建 Debug，此时 Debug 不调用 Firebase。常规 Release 可在无配置文件时构建，个人 Release 必须有匹配客户端。已有配置文件的 Release 要求其中包含对应包名。改动配置后重新构建 APK。
- 服务端使用专用服务账号，只授予 `roles/firebasecloudmessaging.admin`（FCM 发送及订阅管理，不授予数据库或存储权限）。账号 JSON 放在服务器 release 目录之外的私有安全目录，目录 700、文件 600，通过 `FIREBASE_SERVICE_ACCOUNT_FILE` 指向绝对路径。开发时可放在被忽略的 `.local-secrets/firebase-service-account.json`。不要上传到 APK、对话、Git 或日志。
- `ANDROID_PUSH_ENABLED=true` 仅在唯一 worker 启动独立扫描；默认 `false`。不需要启用 SMTP 或 AI 任务。账号的“Android 手机提醒”也默认关闭。
- 发送端必须能访问 Google 的认证与 FCM 服务。配置路径存在不证明凭据权限和网络有效；点击测试的结果与真机后台观察分别记录。
- 若复用既有选择性出网代理，仅将 `oauth2.googleapis.com` 和 `fcm.googleapis.com` 两个发送端域名加入已验证线路；备份并校验代理配置，保留其他分流与 TLS 验证。Node 22 原生环境代理必须在进程启动前设置，单独 SSH 探针不会自动继承应用的 PM2 环境。先验证凭据交换及 `dryRun` 请求，明确记录没有投递，再接入扫描；这些结果不证明手机的 Google 长连接可达。

退出或换账号会取消本地测试、清理系统通知、解绑当前设备并撤销 FCM 注册/FID。离线时保留仅能解绑的补偿凭据，下次启动或回到前台联网时自动重试，不把登录 JWT 交给原生存储。已经发送的后台系统通知无法保证撤回。

## 正式事项的本地提醒

在 **设置 → 通知与提醒 → Android 手机提醒** 开启账号开关。新版手机用受限凭据同步未来 14 天的活跃日程、周期和延后提醒，显示预约数量和最近同步时间，并支持立即同步。断网时保留已同步的提醒；联网触发会先核对最新状态。网页改动、回到前台、重启和权限事件均有补偿，系统还会约每两小时联网对账。已有正式 FCM 的服务端仍可同时推送，客户端按同一事项标识互斥展示。

系统若提前交付一次性闹钟，本地诊断按原触发时间加一秒重新预约。正式提醒也加一秒，但最迟只约到失效前一毫秒。恢复、唤醒、联网核验后和提交前都要检查有效期，到期即停止。已取消、已提交或核验失效的事项不会因提前唤醒重新预约。

本地和同版本 FCM 共用通知槽。较短的 FCM 窗口在准备时耗尽，或者通知权限和类别已关闭，仍保留原有较长的本地预约。通知构建后再检查绑定和权限。系统接口正常返回只表示已提交，仍需真机核实展示和点击。异版替换须联网核验通过。核验被拒的版本在原期限内不会因本地记录已清而重新当作首次到达。

普通定时项目走精确闹钟，未授权或低优先级时降级为系统窗口。新建有明确时间的日程默认强提醒。可在新建时取消强提醒或选择不提醒，详情可调整。多段提醒保留原序列。旧记录不批量调整。通知设置会检查权限、强提醒类别、同步和本次启动广播记录。荣耀用户请在系统启动管理中手动核实自启动，首次解锁后再测一次。应用不会自动更改权限，收到启动广播不保证提醒到达。设置中的电池页面入口是可选的。系统没有电池优化设置页时会打开 Orbit 的应用详情。手机厂商、省电、强行停止和系统权限会影响实际到达。升级版用 `-PorbitPersonal=true` 构建并确认 versionCode 大于旧版、签名证书一致。原生功能需要站点提供新版同步 API。

## 常规 APK 的通知诊断

在 **设置 → 通知与提醒** 查看系统权限、通知类别和本地提醒同步状态。打开 **高级 → 通知诊断** 查看 Google Play 服务及设备绑定状态、刷新注册、安排或取消本地测试、发送 FCM 测试，并在系统通知栏核对后记录结果。最近 10 条手动观察按账号保存在这台设备，复制报告仅包含版本、权限、状态、时间及观察结果。旧普通 APK 提示更新并保留刷新注册入口，旧开发者 APK 可继续使用原有测试能力。

在 **投递记录 → 手机推送** 查看本账号的远端请求。单条暂停、恢复和人工核对只作用于原设备的推送，不取消本地预约。更换绑定不会把暂停的条目转给新设备。FCM 接受和本人确认分别记录。手机收到、展示和点击时间仍为「未记录」。

连接失败页内置「通知诊断」，断网仍能操作本地测试并查看系统触发状态。正式 APK 包含通知诊断；`-PorbitDeveloperTools=true` 仍仅在 debug 开启 WebView 调试和顶部快捷入口。网页通过站点发布更新，原生面板、桥接、Firebase 配置或安装版本变化时重新打包。

面板底部分开显示最近一次有效事项闹钟回调和匹配当前绑定的 FCM 回调。通知权限与类别是处理回调时的样本。只有系统通知调用成功返回才记提交时间。只在本应用的[活动通知列表](https://developer.android.com/reference/android/app/NotificationManager#getActiveNotifications())中找到本次标记时记列表观测。列表可能在采样前已清空。恢复到前台时异步采样，若刚打开的面板仍显示「未记录」，可关闭面板后再打开核对。点击由对应通知的应用入口回调单独记录。系统代为处理的后台通知、旧入口或进程中断时可能缺少证据，均不据此判定实际展示或阅读。更换绑定时清理原设备的诊断和待处理入口。

实际展示、声音、锁屏、划掉 App、强行停止、国内无代理网络及键盘按 [真机矩阵](../docs/archive/engineering/TEST-MATRIX-20261018.md#android-一期) 验证。2026-10-08 用户曾确认旧构建的精确、非精确和后台通知正常；新包的设备表现单独验收。

### 后台与延迟排查

本地试验由系统 `AlarmManager` 和清单注册的 `LocalTestReceiver` 触发，不依赖 WebView 的计时器；`onResume` 不补发本地通知，回桌面和 Activity 销毁也不取消预约。退出账号、换账号、点击取消或再次安排测试会清理或替换原预约，每次只测试一种模式。

非精确测试使用 `setAndAllowWhileIdle`，系统可批处理和延后；一次实测延迟不能当作固定等待时间。Android 12 起，在没有省电限制时官方允许预约时间后一小时内触发，Doze/省电限制另有边界。精确测试使用 `setExactAndAllowWhileIdle`，仍需单独验证设备后台策略。

安排精确测试后先只按 Home 回桌面或锁屏，不划掉任务、不退出账号、不强行停止。到时先看系统通知栏，再打开试验面板对照触发时间、延迟与预约状态：面板显示“已提交系统展示”只证明接收器调用了系统通知，实际展示/声音/点击须另记；如果仍待触发，继续排查闹钟权限与后台唤醒。正常回桌面、最近任务划掉、系统回收与强行停止分别记录，不能统称“关闭”。Android 15 的强行停止会撤销 PendingIntent，本轮不绕过系统停止语义。

FCM 是独立的联网推送链路，配置成功也不证明本地后台问题已解决；设备仍需要兼容的 Google Play 服务和可达的 Google 推送网络。网页正常联网不能替代 FCM 长连接证据。客户端配置与服务端私钥分开存储；改配置后生成新的试验 APK并记录文件 hash，不能仅凭相同应用版本推断是否已带 Firebase 配置。

官方资料：[FID 注册](https://firebase.google.com/docs/cloud-messaging/android/get-started)、[Admin 发送](https://firebase.google.com/docs/cloud-messaging/send/admin-sdk)、[前后台行为](https://firebase.google.com/docs/cloud-messaging/android/receive-messages)、[网络要求](https://firebase.google.com/docs/cloud-messaging/network-configuration)、[系统定时](https://developer.android.com/develop/background-work/services/alarms)、[Android 15 强行停止](https://developer.android.com/about/versions/15/behavior-changes-all#enhanced-stop-states)。
