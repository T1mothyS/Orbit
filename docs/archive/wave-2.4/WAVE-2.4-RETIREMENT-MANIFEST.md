# Wave 2.4 源码及制品退役清单

已授权。起点 e3b55df15fba2d1bf3da06b6951e6409c3d7257c，Tree 7314800b4bbaf692bef13c3bf0157c2a15b8352c，文档映射 7707071 → 348fa16。引用及行号以[预审链路](../post-wave-2.3/WAVE-2.4-MACOS-WIDGET-PREFLIGHT.md)与[T1–T5](../post-wave-2.3/WAVE-2.4-TEST-COVERAGE.md)为准。R 为从上述源码在独立目录整体重建，核对 Tree、依赖、测试及视觉图，保留当前树，绝不回写用户目录。旧签名安装和生产回滚均另审。

|文件或模块|职责与调用方、依据|分类及动作|风险与验证|回滚|
|---|---|---|---|---|
|macos-widget/{Info.plist,TodayWidget.swift,WidgetSync.swift}|仅下行 afterPack 注册、显示、写缓存与唤醒|A 删除|不再速览，检查包无 appex/helper/group|R|
|scripts/build-macos-widget.mjs|手动入口，生成 entitlement、签名、profile、URL scheme，未发现独立 Xcode target、资源、npm 依赖或 CI 消费|A 删除|残留引用查 CI、builder 和包 plist|R|
|electron/main.ts、electron/preload.ts|Swift 卡片 → orbit-today://open，Web 两 hook → orbitTodayWidget → available/write/clear → helper|B 仅移除上述 A 链及暂存标志|保留同源导航、主窗、托盘菜单、通知、窗口 IPC、快捷键、配置，编译、无签名打包、隔离冷启及退出|R|
|src/hooks/useTodayWidget.ts、src/hooks/useAuth.ts|src/App.tsx 和 AuthProvider，同步及换号|B 仅去 Mac 桥与清理，保留 Android 轮询、事件、续证及退出|T1、T2、T5，防账号串用和失效桥调用|R|
|src/services/android-bridge.ts、android/app/src/main/ 下 AndroidManifest.xml、java/io/github/t1mothys/orbit/{MainActivity,TodayWidget}.kt、res/ 及提醒推送模块|上述 hook → 原生状态、刷新、点击、FCM、AlarmManager|B 原样保留|注册、资源及目录差异检查，Gradle 编译和 JVM 测试，无实机|R|
|server/application.ts、server/routes/action-center.ts、server/today-widget.ts、server/action-center.ts|GET /api/action-center/widget 供 Android、旧 Mac Bearer，POST 同路径 /access 供 Android WebView，普通 Web /today 独立|B 保留所有 API、凭据和 path|T1 connected-report、android-push，Linux 完整回归|R|
|electron-builder.yml、scripts/prepare-electron-config.mjs、.github/workflows/、package*.json|常规桌面及 Linux CI|B 保留，仅版本字段同步|禁止引回专属目标，Linux 制品检查|R|
|App Group/orbit-today.json、历史应用及偏好|旧版读写，无独立业务表或设置页|C 忽略，不读写、不卸载|旧安装可能残留标题且不再清除，提示用户自行移除组件，合成旧配置冷启|不触碰|
|仓外私发包、未知协议调用者|无法穷举|D 保留仓外现状|旧链接将失效，签名回装另验|另审|

保留 orbit:data-change、浏览器提醒、历史演进及全部原测试。更新 PROJECT-MAP.md、docs/{ARCHITECTURE,RELEASE,TEST-MATRIX}.md 和状态入口。仅新增一项 server/ 下退役边界回归，实包另检。824→825 Node，Python 25、UI 两轮各 436、批准图 122、业务 94、负向 15 不减。WSL2 执行原 Full、独立发现与严格视觉、R1、CI-2 局部零重试、离线制品及旧包回切。未过项 HOLD。

## 实施前复审补充

产品基线及唯一回滚目标是首段完整 e3b55df，另存的 7707071 与 348fa16 完全同树，a7c47ca 只追加计划。开发 HEAD 在治理提交之后，产品输入通过 git diff e3b55df HEAD -- ':!*.md' 空差异证明。回滚用 git archive e3b55df15fba2d1bf3da06b6951e6409c3d7257c 解入新空目录，核 git rev-parse 对应 Tree，npm ci 后以进程级 HTTPS 占位地址运行 npm run build，另核原脚本、测试、锁及批准图。保留治理分支与当前记录。Linux A0/A 回切只在隔离合成环境，不是 Mac 回装。

全追踪文件复查含根配置、CI、工具、帮助、脚本、Swift 及所有标识符，Mac 目录仅表中三项。README 和帮助无现行安装指引。OPEN-DECISIONS 和 PLATFORM-CAPABILITY-MATRIX 是历史快照，保留原文并在当前状态入口覆盖旧决定。

server/ 为 scripts/test-suite.mjs 的 Node 自动发现目录，不代表只验服务端。新测试实际执行 hook（模拟 React effect、Android 桥、过期和有效凭据、账号切换、失效旧桥），并检查 CI、main、preload、Android 注册资源。Mac 单独用 electron-builder --mac dir --arm64 -c.mac.identity=null，隔离 HOME 和用户目录，用本地 HTTPS 合成页检查窗口、菜单、桥、退出与旧配置，检查包及协议。Android 使用 sh android/gradlew -p android :app:assembleDebug :app:testDebugUnitTest :app:lintDebug --offline。WSL2 复用上轮 runner，Full 使用 --formal-zero-ui-retries，独立严格使用 --formal-zero-retries，真实移动与四格使用 --retries=0。任一缺证不冻结。
