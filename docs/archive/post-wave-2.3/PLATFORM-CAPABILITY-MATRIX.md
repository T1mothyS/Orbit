# 运行架构及跨平台矩阵

2026-12-16 +08 · [验证源 e3b55df](WAVE-2.3-CLOSEOUT.md)。支持依据是源码和构建目标，真实运行另列。

```mermaid
flowchart LR
  Browser[浏览器] --> Web[React Web / src/App.tsx]
  Main[Electron 主进程] --> Renderer[远端 Renderer]
  Renderer --> Web
  Renderer <--> Preload[preload 白名单]
  Preload <-->|IPC| Main
  Main --> Helper[签名 Swift helper]
  Helper --> Group[App Group] --> Mac[WidgetKit]
  Mac -->|打开今日| Main
  Android[Android WebView] --> Web
  Android <--> Bridge[原生桥]
  Bridge --> AW[AppWidget]
  Bridge --> Alarm[WorkManager / AlarmManager]
  Web --> API[Linux Express API]
  AW --> API
  API --> Stores[四库与业务文件]
  API --> External[邮件 / 模型 / 存储 / 日历]
  API --> FCM[FCM] --> Push[OrbitMessagingService]
  Push --> Sync[ReminderSync.remote]
  Push --> Notice[NotificationSupport.show]
```

|平台和入口|共享业务及专属代码|依赖、已有证据与缺口|
|---|---|---|
|Web · src/main.tsx|React、Orbit UI、行动中心、日程、记事、AI、日报，Web Notification 和剪贴板|浏览器权限与同站 API。Linux Chromium 两轮通过，厂商浏览器、后台到达和真实外部待验|
|macOS · electron/main.ts|远端 Web、菜单托盘、可选 WidgetKit，macos-widget/|DMG、签名链、App Group；仅桌面编译暂存，无本版系统组件或安装证明|
|Windows · electron-builder.yml|Web、托盘关窗隐藏、NSIS x64 自选目录快捷方式|Electron、安装器；tests/ui/baselines/win32 存在，不代表本版 Windows 实测|
|Linux · server/index.ts 或 AppImage|后端 Express、sql.js、共享 src；桌面另走 electron/main.ts|x64 glibc、原生图像库与 WASM。服务运行包离线通过，AppImage、桌面托盘和生产接收端未验|
|Android · android/app/src/main/AndroidManifest.xml、MainActivity.kt|WebView 和 src/services/android-bridge.ts，原生提醒、推送、组件|系统权限、KeyStore、Firebase、ReminderDatabase.kt 使用 SQLiteOpenHelper。历史设备记录范围有限，当前签名包及真实通道待验|

server/application.ts:97,106,149 另装配 Cloud OAuth/MCP 和受保护工具，CalDAV 走 server/routes/caldav.ts。检查 index.html、src、public、vite.config.ts 和 package.json，未见 Web App Manifest 接线、Service Worker 注册或 Vite PWA 插件。浏览器添加快捷方式与离线可安装应用需分开验证。三种桌面壳均沿用旧 userData 目录“智能日程表”。Windows 仅声明 x64，未见 ARM64 安装目标；Linux 未指定多架构，AppImage 之外的包型无此配置证据。

AndroidManifest.xml:7,22–29 禁备份和明文流量，LocalTestReceiver 不导出，恢复广播含 BOOT_COMPLETED、MY_PACKAGE_REPLACED 和时区变化。MainActivity.kt:57,200–204,249–251,294 涉及 WebOriginPolicy、电池设置、__orbitHandleBack 与精确闹钟授权引导。

Android 原生目录为 android/app/src/main/java/io/github/t1mothys/orbit。ReminderSync.kt:95,204–221,359–377 负责 WorkManager 对账、AlarmManager 精确或降级调度、重启及时区恢复。OrbitMessagingService.kt 接收 FCM，TodayWidget.kt 另行获取只读快照。保留 ReminderAlarmReceiver、ReminderRestoreReceiver、设备归属和提醒凭据。服务侧 server/application.ts、server/android-push.ts 的 Firebase 装配与本地闹钟分别验收，不能以模拟推送替代。见[测试地图](TEST-ARCHITECTURE-MAP.md)。

MainActivity.kt:113,160,239,353 还处理外链、原生文件选择、系统返回、通知与组件深链。验收须覆盖旧签名升级、解绑、飞行模式、改期与取消、重复 FCM、本地提醒展示及系统强停边界。OrbitMessagingService.kt 对账号与 generation 作筛选，含 occurrenceKey 的通知进 ReminderSync.remote，其他走 NotificationSupport.show。
