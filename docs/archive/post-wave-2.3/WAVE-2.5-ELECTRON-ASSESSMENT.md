# Wave 2.5 · Electron 职责与选择

2026-12-16 +08 · [e3b55df](WAVE-2.3-CLOSEOUT.md)。桌面是加载远端 Web 的系统壳。Linux 后端已排除 Electron，桌面开发依赖和客户端均保留。沿用 2.5-ELECTRON.md 的必要维护建议，使用人数未知。[架构图与平台](PLATFORM-CAPABILITY-MATRIX.md)。

## 功能与替代代价

代码行号默认指 electron/main.ts。静态未发现表示在本源码内没有对应实现证据。

|职责|实现及调用方|替代与风险|
|---|---|---|
|启动与会话|20–28、91–120、229–249，沿用旧“智能日程表”userData。开发取 ELECTRON_DEV_URL 或 localhost:5173，正常生产依次取 ELECTRON_APP_URL、APP_URL、app-url.json，要求无凭据 HTTPS，错误弹框退出|浏览器可加载业务。会话、下载、存储隔离和旧用户重新登录需实测|
|窗口与安全|132–177，1400×900，最小 390×640，禁 Node，隔离、沙箱与 webSecurity。158–163 同源新窗也直接拒绝，跨源导航过滤后交系统|浏览器标签页可替大部分显示，须验证外链、登录回跳与关闭语义|
|托盘与常驻|179–194，PNG 和 Mac Template/@2x，显示、聚焦、退出。Mac 关窗销毁，activate 重建。Win/Linux 关窗隐藏|网页无同等托盘。图标无效时恢复入口、Mac 窗口已销毁后的托盘显示需验证|
|菜单、快捷键和剪贴板|196–209 应用菜单 CmdOrCtrl+Shift+A、退出、编辑角色、缩放全屏。未见 globalShortcut。src/utils/note-clipboard.ts 使用浏览器能力|浏览器快捷键可能冲突，剪贴板权限与粘贴格式需验，无全局热键迁移证据。Mac 主窗销毁后菜单“显示主窗口”与托盘同样不会重建窗口|
|IPC 与通知|electron/preload.ts:4–18 暴露冻结的 electronAPI，window-minimize/maximize/close 三个 send，platform 以及 show-notification invoke。211–227 三个窗口操作按发送窗口处理，show-notification 忽略 _event，未检查窗口或来源，仅检查支持、输入并限制 120/500 字符|冻结源 git grep -n electronAPI -- src 无匹配，仅说明未见直接文本消费，动态或外部调用未知。src/components/BrowserNotifications.tsx、src/hooks/useCalendarBrowserReminders.ts、src/features/settings/sections/NotificationSettings.tsx 使用 Web Notification。需比较后台送达、权限和点击语义|
|本地文件及权限|主进程读配置、图标和 helper，无通用文件桥，未见显式 session 权限策略、登录自启或自动更新器|浏览器导出、备份下载与上传恢复需实测。普通 IPC 未见与组件相同的主 frame 验证。保留时应复查来源和分发更新策略|
|Mac 集成|30–89，darwin 专有 orbitTodayWidget 三个 invoke、Swift helper、协议与 App Group，useTodayWidget、useAuth 实际引用|见[Widget 预审](WAVE-2.4-MACOS-WIDGET-PREFLIGHT.md)，保留组件须先保住宿主链|
|Windows / Linux|electron-builder.yml 的 NSIS x64 可选目录、桌面与开始菜单快捷方式，Linux AppImage|Web 入口不能自动继承快捷方式、安装卸载和托盘，需迁移指引|

## 构建与体积口径

package.json 的开发入口 dev:electron、electron:dev 与 electron 系列脚本启动主进程及开发 Web。tsconfig.electron.json 编译，scripts/prepare-electron-config.mjs:5–45 将 main.js、preload.js、三张图、app-url.json 和无依赖的模块型 package.json 放入 dist-desktop。build:electron 负责暂存，electron:build 才做安装包。electron-builder.yml 指定 com.smartschedule.agent、npmRebuild false、DMG/NSIS/AppImage。签名 Widget DMG 另走专用脚本。

|边界|核验依据|结论|
|---|---|---|
|根开发树|package.json 与 package-lock.json|electron ^43.4.1 锁 43.4.1，electron-builder ^26.15.3 锁 26.15.3，均 dev。wait-on 8.0.5 用于桌面启动，concurrently 与普通开发共享|
|静态可达性|按安装位置向上解析 dependencies、optionalDependencies、已存在的 peer，从所有根去重|1150 个位置。两根闭包 13、281，合并 288，其中 189 仅两根可达且均 dev，99 共享，含 85 个生产根可达。加入 wait-on 后 303，独占 209，共享 94。不能整树删除|
|历史 Mac 开发树抽样|相同版本的 189 个位置逐个累加普通文件，跳过符号链接及嵌套 node_modules|97150413 字节，其中 electron 21103482、builder 84535、electron-winstaller 32062092、app-builder-lib 4412452。整锁不同且 dist 缺完整运行时，不能当作可节省空间|
|原生与工具|@electron-internal/extract-zip 含 9 个 .node，Darwin universal 1、Linux 6、Windows 2；另有 @electron/rebuild、node-gyp|开发树跨平台字节与目标安装包不同。Linux 服务保留 sharp、canvas、esbuild 等运行依赖|
|制品|15 棵工作树 release 目录前三层|仅见历史 Orbit-0.66.1-261105.2212-arm64.dmg 119136401 字节。本版三平台安装体积、冷启、内存和耗电未知。[Linux 服务包](WAVE-2.3-CLOSEOUT.md)单列|

正式 full/build.log:501–508 仅证明桌面代码编译与暂存。未见直接桥/壳专测。首验应核实 ESNext preload.js 在沙箱内实际加载、桥对象可用、跨源拒绝、通知、托盘恢复、备份导出、安装升级和回装。构建通过不能替代该验证。

## 供裁决的路径

|路径|保留及重建|成本、兼容与体验|性能、安全及维护|
|---|---|---|---|
|A 继续维护|保留窗口、托盘、菜单、Mac 兼容；补安装冒烟|初期低，持续维护三平台；用户变化最小|保留 Chromium 占用及补丁、签名和 IPC 审查，须明确手动更新责任|
|B 缩小职责|先证实旧客户端调用，逐条收紧未用桥；保留托盘和必要 Mac 能力|中等，引入版本兼容与回退验证，系统体验可保留|权限面可缩小，内核资源不会自动消失，更新和平台维护仍在|
|C 未来退出|先验证 Web 或可安装网页能否承接业务；若要托盘或 Widget 须另建受控原生宿主|迁移最高，逐平台核登录、导出、后台提醒、入口和存量回装|可减少独立壳维护，浏览器资源与权限仍须测。网页更新无法自动更新旧安装，新宿主另负签名和更新责任|

建议先维持 A，收集目标用户实际依赖再比较 B/C。若任何必需能力无等价路径，继续冻结退出。决策集中见[所有者清单](OPEN-DECISIONS.md)。

STEP 4 的 02-target-architecture.md 曾记录旧版 0.66.1 已安装且未见组件扩展。该时点证据不能证明现在没有用户。后续授权前，建议对每个平台用同一合成账号比较客户端与浏览器的文件选择取消、中文文件名、备份导入导出、通知点击、登录保留、升级和旧版回装。若批准缩减，逐项检查 package.json 的 main、编译与安装脚本、tsconfig.electron.json、共享图标和 CI，保留上一可恢复签名包及兼容期。
