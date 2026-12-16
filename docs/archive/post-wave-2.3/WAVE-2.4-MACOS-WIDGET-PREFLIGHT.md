# Wave 2.4 · macOS 今日小组件预审

2026-12-16 +08 · [e3b55df](WAVE-2.3-CLOSEOUT.md) · 只读。延续 2.4-MACOS-WIDGET.md 的冻结建议。2026-11-05 结束签名与系统组件库交付工作，不能据此认定没有私发包、安装者或依赖者。

## 它是什么

macos-widget/Info.plist 注册系统扩展，TodayWidget.swift 的 OrbitToday 由 SwiftUI、WidgetKit、SF Symbols 渲染。系统能独立读取缓存。当前分发、更新缓存、点击返回依赖 Electron。Android TodayWidget 是另一个原生实现。网页「今日」是普通行动中心页。未发现 Electron 另建悬浮窗口。

只读方法为 TypeScript 5.9.3 createSourceFile 和 forEachChild 遍历受版本控制的 690 个 JS/TS 系列文件，覆盖 3653 条导入导出声明与 709 处动态 import 或 require。沿标识符、模板、字符串、事件和路由反查调用者，再查 Swift、Kotlin、XML、plist、构建配置及合同。动态命中含 server/android-push.test.ts:12。静态结果不能排除仓外消费者。

复核口径为 git ls-files 过滤正则 `\.[cm]?[jt]sx?$`，逐节点计 ImportDeclaration、ExportDeclaration 以及表达式为 ImportKeyword 或 require 的 CallExpression。检索 `git grep -ilE 'orbitTodayWidget|today-widget|todayWidget|orbit-today|action-center/widget|electronAPI' -- src electron scripts server tests/ui`，结果除下表和测试清单外，CalendarView.tsx:944 与 tokens.css:162,266 是日历颜色 --orbit-today-soft，排除同名误报。另查 macos-widget/ 和 android/ 的注册、资源和协议。

## 从添加到点击

|功能及平台|入口 → 依赖及状态|接口、寿命与影响|替代和风险 / 测试编号|
|---|---|---|---|
|Mac 注册与签名|scripts/build-macos-widget.mjs:8–67 手动 opt-in，electron-builder 的 DMG afterPack；Developer ID 与 App Group 同 Team，生成宿主及沙箱 entitlement，可选 profile|macOS 14，arm64 或 x86_64，xcrun swiftc、codesign 验证，装入 PlugIns/OrbitToday.appex、Helpers/OrbitWidgetSync、Resources/orbit-widget-group.txt 与 URL 协议|脚本第 42 行 signIgnore 避免重复签 helper，Info.plist:8 扩展标识 com.smartschedule.agent.today 与宿主前缀配套。普通桌面打包不需该扩展，失去签名可能无法回装，T4|
|系统速览|macos-widget/TodayWidget.swift:31–135 读取 App Group，解码最多 32 KiB，三档 2/3/6 行，大号显示进度，标题标记隐私|系统请求时间线，建议 15 分钟后刷新，45 分钟陈旧点及账号午夜失效，缺失显示空态。无直接网络或业务写入|网页 /today 可查详情，不能等价桌面速览，T3|
|网页触发同步|src/App.tsx:39 → src/hooks/useTodayWidget.ts:11–73，登录且可见，首轮、15 分钟、focus、visibilitychange、orbit:data-change，事件合并 400ms|同一 effect 防重入，卸载中止并复核当前 token。src/components/OrbitScheduleEditor.tsx 派发，useCalendarBrowserReminders.ts 与 src/components/ActionCenterPage.tsx:232–236 共用，不能删除事件|后台不保证及时，普通 Web 无桥则跳过，T2|
|共享只读快照|server/application.ts:154 → server/routes/action-center.ts:36–52 → server/today-widget.ts:12–55 → server/action-center.ts，按账号和时区取 schedule-store、reminder-store、activity-store|GET /api/action-center/widget，Mac 网页用 Bearer。去 event，待办优先至多 12 条，计数、标题、时间、完成状态、站内 path，private no-store。无专用业务表|src/components/ActionCenterPage.tsx:219 走普通接口，删快照会破坏 Android，T1|
|Mac 写入与清理|electron/preload.ts:12–18 → electron/main.ts:30–76，darwin 专用 orbitTodayWidget，today-widget-available/write/clear，主窗口、顶层、同源、打包及 helper 检查|生成时间偏差最多 5 分钟、跨度最多 26 小时，服务快照本就不含凭据，桥上限 12 项，丢弃非法项，截断标题至 160、时间至 8，去掉 path，spawnSync 最长 2.5s。macos-widget/WidgetSync.swift:8–31 通过 stdin 原子写 orbit-today.json，0600 或删除，通知 WidgetCenter 刷新|主进程可能等待。401/403、退出或换号由 hook 和 src/hooks/useAuth.ts 尽力清除。失败可能残留上一账号标题，T2/T3|
|点击返回|TodayWidget.swift 整卡 orbit-today://open → electron/main.ts:78–89、153–154|冷启暂存标志，热启聚焦，加载同源 /today，不直接执行完成操作|替代需处理协议旧链接与未登录回跳，T4|
|Android 刷新与点击|同一 hook → src/services/android-bridge.ts → MainActivity.kt:197–215，点击经 onCreate:258 或 onNewIntent:353 → handleWidget:350–352 → TodayWidget.kt:29–223。AndroidManifest.xml 注册 AppWidgetProvider|已安装且余期大于一小时则刷新，否则 Bearer POST /api/action-center/widget/access 换 OrbitWidget，再由原生 HTTPS GET。用途、authVersion、账号、会话及最长 24h 约束，AndroidKeyStore 与私有偏好，RemoteViews、行级跳转、禁用清理|独立于 Mac，Web 不提供等价桌面控件。不得删访问凭据或 path，T1/T5|

退出链为 src/hooks/useAuth.ts:38 → src/services/android-bridge.ts:57–64 的 logout 与设备撤销 → MainActivity.kt:197 的 TodayWidget.clear 和 NativeSession.logout。webAuth:211–215 同步观察账户。TodayWidget.kt:133–138,161–163 在解密异常或 401/403 时检查当前凭据再清除，须保护换号时迟到的响应。

Android 路径相对 android/app/src/main，Kotlin 根为 java/io/github/t1mothys/orbit。res 下 layout、xml、values、values-night 的 today_widget.xml 定义布局、刷新和主题。Mac 使用 SwiftUI，无独立网页样式。见[测试清单](WAVE-2.4-TEST-COVERAGE.md)。

## 边界与放行建议

- A 可独立评估的部分包括 Swift、plist、签名脚本、Mac 专用桥及协议分支。宿主文件保留，先验证所有旧消费者。
- B 共享保护范围包括认证和换号、Web hook 的 Android 分支、事件、快照 DTO 与路径、提醒服务、普通 Electron 打包。未见主业务读取 Mac 快照，也未发现其负责系统通知调度。
- C 先解决存量安装、同 Team 回装、缓存隐私清理与用户移除指引。是否保留系统速览、替换深链或仅冻结签名由[所有者决定](OPEN-DECISIONS.md)。若保留速览而移除宿主，需另建签名宿主和刷新/登出通道。

正式退役前建议锁定使用与私发证据、旧包摘要、快照格式和回装验证，执行 T1–T5 的适用项，普通桌面和 Web 业务无回退、Android 真机通路保持、无残留账号信息。全部结果交 AGY 独审及所有者专项签署。缺证据维持冻结。
