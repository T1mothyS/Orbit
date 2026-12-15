# Orbit 发布与部署流程

- Status: RUNBOOK / LIVING；2026-10-01 整理。
- Scope: 获得对应授权后的 main/tag/Release 与代码部署；不含服务器地址、凭据或真实用户数据。
- Authority: 当前 Git、package.json、实际测试和生产 .deploy；本机可执行细节在被忽略的 DEPLOY.md。

## 本地冻结与平台证据

本地准备以冻结源码为边界。对照 package.json、锁文件根版本、产品帮助索引、应用显示和 Android 安装包版本，版本语义或安装包身份只按本次授权调整。合并、推送、Tag、GitHub Release、生产切换、发信、外部 Work 任务分别授权。

Web 界面按 [UI 验收清单](UI-GUIDELINES.md#6-验收清单)保留实跑截图及人工核对结果。仅候选运行使用 `ORBIT_UI_VISUAL_CANDIDATES=1`，批准图与比较阈值通过独立审核流程更新。公开截图应在隔离服务中使用演示数据，核对画面和元数据，排除真实个人信息、凭据和生产地址。

Android 单列源码编译／JVM 单测、正式签名安装包、实体设备验证。普通本地准备可运行 Debug 单测，保持现有签名配置。WebView 真机登录、系统返回、通知权限、后台恢复及自然送达需要明确的实体环境和对应授权。桌面浏览器截图只验证 Web 界面。

## 可复用任务指令

先只读核对 checkout、工作区、刷新后的 origin/main、目标 commit、package.json/lock 版本、现有 tag/Release，以及生产 .deploy、Node、依赖清单和配置变化。已经在 main 不制造 merge；有未提交工作先保护，不强行 reset。冻结目标后按 [Release 层级](TEST-MATRIX.md#分级执行)执行一轮完整静态/服务/构建/视觉和隔离业务检查；同任务同源码同环境的有效 Full 结果可引用，不为了形式重复构建。涉及相关合同时另做跨项目和平台验证，真实外部验收另授权。

按当前版本创建 annotated tag V<version>，推送 main 与 tag，创建或核对对应 GitHub Release，写明具体更新与验证边界；已存在且指向不同提交时停止，不覆盖 tag。根据线上依赖/运行环境证据选择 DEPLOY.md §8.1 或 §8.2，使用 2 GB 本地预构建包，核对双端 SHA-256、暂存清单与配置/数据恢复方案；停写后备份，原子切换，检查 PM2、loopback/public health、页面、实际 JS MIME/hash 与回滚材料。失败保留现场并恢复旧代码；涉及迁移时另核数据兼容性，不盲目覆盖新数据。

分别报告 Git、Release、代码部署、登录/AI、Cloud、SMTP 和 IMAP；未验的明确标未验。不得因代码部署主动发信或切换正式 Work 任务。

macOS 菜单栏使用独立的透明 Orbit 模板图标，打包包含标准和 Retina 两个尺寸，系统根据菜单栏亮度着色。普通 Electron 安装包可用于验证菜单栏和在线应用；今日待办组件使用下面的签名构建入口。

## macOS 今日待办小组件

在 macOS 14 及以上使用 WidgetKit。正式打包沿用已有 `com.smartschedule.agent` 身份。设置 `ELECTRON_APP_URL`、`ORBIT_WIDGET_APP_GROUP`（Team ID 前缀的 macOS App Group）和同 Team 的 `ORBIT_WIDGET_MAC_IDENTITY`（Developer ID Application），运行 `node scripts/build-macos-widget.mjs`。可选 `ORBIT_WIDGET_HOST_PROFILE` 和 `ORBIT_WIDGET_EXTENSION_PROFILE` 分别指定已配置的描述文件。签名输入只在构建机管理。

该入口在 Electron 应用内嵌扩展和原生同步工具并签名。安装并打开 Orbit 后，在桌面右键选择「编辑小组件」，搜索「Orbit 今日待办」，选择小、中或大尺寸。点击组件打开 Orbit 今日页面。正式交付前验证已签名应用和扩展的签名与公证、系统组件库注册、登录/换号、任务改期/完成、断网和跨日状态。Swift 编译检查只覆盖扩展和同步工具的源码。

## 避免重复与慢步骤

| 项目 | 执行规则 |
| --- | --- |
| 本地检查 | 同一源码/锁文件只运行一轮；独立的类型与服务/跨项目测试可并行，构建与打包保持顺序。修复失败后只重跑受影响项；修改源码/依赖使相关旧证据失效。 |
| 文档提交 | 只改文档且应用/依赖/构建输入未变，可引用同一代码基线的验证并做链接/diff 检查；正式发布仍需有冻结目标对应的有效构建证据。 |
| tools/evolution | 已由 build:client 执行，不再为了形式额外重复同一源检查；解包后必须核发布内容。 |
| 依赖安装 | 已有与 lock 匹配的本地环境不每次 npm ci；生产 2 GB 不安装/测试/构建。依赖变更才在兼容 Linux 环境准备，不做未授权的 audit fix --force。 |
| 依赖判定 | 比较 dependencies/devDependencies/optional/peer、overrides、engines 和完整锁定包；忽略根版本字段及不影响运行的描述/任务脚本变化。以实际线上文件为准，不只对比 origin/main。 |
| 数据迁移 | A/B 由依赖和运行环境决定。兼容的新增表/列可以走 A 的附加迁移步骤，仍要停写备份、幂等测试、新旧读取和应用级回滚核对；无需因此重复安装依赖。 |
| 备份 | 解包、校验和健康预检先做；停止唯一写进程后备份，避免活库备份不一致。大附件压缩/可恢复空间不能跳过，记录耗时后再选择低压缩级别等已验证方案。 |
| 远程往返 | 将独立只读探针和切换/验收分别批量执行，明确阶段时间；上传一次已校验包，复用已证实的依赖，不重复传 node_modules。 |
| 等待 | 健康检查有明确超时；CI 有界查询并记录状态，持续不变时退避，不频繁轮询或把排队当成功。 |

旧 deploy.sh 仅 `--bootstrap` 运行环境首次准备；deploy-continue.sh 仅 `--server-install` 的首次/明确资源例外，仍需相应授权。日常升级不要调用这两个脚本。给出参数不替代人类授权。

Luna 上次为何慢，需要对应执行记录才能确认。当前可确认的潜在耗时是旧服务器安装/构建、重复检查、混杂的长文档、重复远程探针以及压缩备份。按阶段记录本地验证、构建、打包、上传、备份、切换/就绪时间；不能把模型速度、网络或服务器故障作为未经证实的根因。

## 状态与幂等

UI 发布前先核对 [批准基线与平台验收](archive/engineering/TEST-MATRIX-20261018.md#2026-10-18-批准基线与第一轮收口)。普通 CI 严格比较批准截图；缺图/差异保留失败状态，独立重跑只采集 `orbit-ui-candidates`（PNG 与来源/平台/浏览器/hash 元数据），不写基线、不代替批准。首次 Linux 候选必须按已确认视觉审阅，落入 `tests/ui/baselines/linux/` 后重新通过普通 CI；不能把 Windows 图复制为 Linux 图。CI 显式安装中文字体，字体及 Linux 渲染是否成立仍以当次运行证据为准。截图、源代码与最终发布 artifact 必须对应同一冻结提交。

CI 的 verify 作业预留浏览器、中文字体安装和严格比较失败后重新采集候选图的时间。若作业在截图采集前超时，先从完整作业日志核对耗时阶段，再重跑严格比较；已有的部分输出不作为批准证据。

前端构建同时从现有 canonical 文档生成 `server/.product-help.json`；它不属于公共 `dist`，也不提交 Git。CI 暂存明确复制此产物；其他预构建打包入口也必须复制到包内同一位置。Linux release 准备核对索引版本和原文 hash，缺失或过期直接阻止发布。运维的 running/success/failed 记录、十个旧版与日志保留、配置/恢复引用见 [部署路径](DEPLOYMENT-PATHS.md#受控运维记录与保留)。成功前不得启动旧版删除；首轮服务器配置、timer 与 Shadow 日志切换需要单独上线验收。

main 的 CI 在 Ubuntu 上生成短期保留的 `orbit-linux-release`，包含冻结提交的后端入口、Worker、共享模块、工具、字体、帮助索引、前端构建和独立安装的 Linux 生产依赖。已授权自动部署时，将冻结提交快进推送到 main，由 `ORBIT_CD_ENABLED` 控制的生产作业接续验证签名制品、生产暂存、冷备切换和公网就绪检查。手动触发 CI 可生成制品以供检查。生产旧依赖保留用于回滚。

只合并、暂缓上线时，在将要推送到 main 的最后一条提交正文中单独加入 `[hold production]`。推送前核对 GitHub 将收到的提交和标记，推送后确认完整验证、制品上传均成功且生产作业为 skipped。标记仅作用于这次推送的末端提交。此后若获准上线同一提交，按手工发布流程使用对应已验证制品，过期可手动触发 CI 重建。

构建机在完整构建之后运行 `scripts/stage-linux-runtime.mjs`。它从冻结提交提取入口所需的模块和显式资源，在独立空目录仅用 npm 清单和锁执行 `npm ci --omit=dev --no-audit --no-fund`。保留 tsx、esbuild、平台可选包和 SDK，开发工具不随运行包分发。新增非字面量加载、Worker、子进程或文件资源时须同步检查装配清单与解包验证。帮助原文在构建检出中复核。生产运行依赖 Node、系统 Python 3（资源采样）和解包内容，无需现场下载。

上传 Linux 制品前，CI 在独立临时目录验证 tarball SHA-256、解包并记录块占用，使用合成配置启动包内应用。验收健康、首页、`/today`、入口 JS/CSS 响应类型和内容，以及受保护 Tools 的匿名访问边界。应用数据在空的同级临时目录，不启动后台任务。严格 UI 原门禁继续执行。

`verify-release-archive.py` 在解包前比对期望的 SHA-256、commit、版本和归档 manifest，核对源码文件哈希、依赖文件和链接的树摘要、锁定安装位置与必需资源，并阻止不安全的归档条目。制品同时上传 `orbit-linux-release.inventory.json`（压缩字节、文件字节、条目数和按常用 4 KiB 块估算的体积）。解包后的实际块占用记录于同次 CI 日志。估算不替代目标挂载、备份和临时写的容量预检。隔离运行时用 `/api/ready` 的版本和 commit 核对启动的是这一份制品。

如果变化仅限可证明的纯JavaScript补丁，可以采用[路径B受控暂存条件](DEPLOYMENT-PATHS.md#路径-b依赖或环境变更升级)，复用未变化的Linux原生运行时；完整锁定差异、SRI、无安装脚本、平台及实际版本/运行探针必须同时通过。不把Windows依赖复制到Linux，也不因部署授权自动执行GitHub push。

- main/tag 已同步且服务器目标 commit/包/配置相同且验收有效时，只做复核，不再切换重启。
- 没有对应 Release 时创建；已有同 tag 时核对/更新说明，不新建重复 Release。
- GitHub Actions 是可移植的独立检查；其状态单列，不能替代本次本地/服务器证据。
- 未经审核的保留策略不删除旧目录、失败现场或备份；当前保留机制见部署路径，冷备和业务数据始终排除。不替换用户运行中的 Work Prompt/时间/收件人。
- 生产业务验收与部署是不同结果，具体判据见 [部署路径](DEPLOYMENT-PATHS.md)和 [测试矩阵](TEST-MATRIX.md)。
