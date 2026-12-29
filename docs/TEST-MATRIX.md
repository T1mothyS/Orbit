# Orbit 测试与验收矩阵

- Status: LIVING；本文件只维护执行方法、风险覆盖和证据边界。实际执行结果按日期进入 [工程归档](archive/README.md)。
- 入口与影响映射以 scripts/verify.mjs、scripts/test-suite.mjs、playwright.config.ts、package.json 为准；历史通过不等于当前 HEAD 通过。
- 整理前完整原文见 [2026-10-18 快照](archive/engineering/TEST-MATRIX-20261018.md)，更早材料见 [2026-10-01 快照](archive/engineering/TEST-MATRIX-20261001.md)。

[选测](#分级执行) · [严格视觉](#严格视觉与执行回执) · [Linux 预验收](#本地-linux-预验收) · [专项入口](#常规测试与专项入口) · [发布与外部验收](#发布与外部层级)

## 分级执行

日常人工实看范围按 [UI 验收清单](UI-GUIDELINES.md#6-验收清单)选择，不改变以下自动化范围。

| 层级 | 何时执行 | 命令与范围 |
| --- | --- | --- |
| Quick | 开发中或可明确界定的局部修改 | `npm run verify:quick -- --base <任务开始SHA>`；选择相关服务文件、静态检查和必要浏览器范围 |
| Full | 模块完成、重要 PR、认证/恢复/依赖/共享核心变化、未知影响面 | `npm run verify:full`；typecheck、UI lint、一次 build、全量 `npm test`、全部 Playwright、Gallery 生产排除、文档/hash 和 diff |
| Release | 正式发布前 | `npm run verify:release`；Full 加 92 项业务 Smoke 与原生弹窗检查（数量仅为本次历史基线，实际以结果为准）；相关平台和外部验收另外完成 |
| 文档 | 非帮助输入的普通说明/归档 | `npm run docs:check` 与 diff；七份帮助输入变化还需生成索引和产品帮助回归，Quick 自动选择 |

正式零重试验收使用 `npm run verify:full -- --formal-zero-ui-retries`，独立严格视觉使用 `CI=true ORBIT_UI_SCOPE=all node scripts/verify-ui-execution.mjs --formal-zero-retries`。仅 Playwright 实际执行追加 `--retries=0`。发现、服务测试及其临时自测沿用各自配置，不通过全局预加载传参。核验 execution.json 中每个项目的 retries 为 0、每个用例仅一次成功记录，另核对发现清单和严格视觉回执。

Quick 默认包括当前未提交的暂存/未暂存/未跟踪文件；任务已提交后用任务开始 SHA，避免把空差异当通过。`--list` 只显示计划；`--files <路径...>` 仅用于明确的开发范围，不替代整项任务完成检查。基线不可解析会失败，不能报告 Quick 成功。项目忽略未跟踪的 `.DS_Store`。相对指定基线（默认 HEAD），只有 package.json 的 version 与 package-lock.json 的顶层、根包 version 三处同步更新且其余内容不变，才按其余输入选测。不同步、无法核实、依赖、脚本或运行配置变化均升级 Full。未映射输入或共享高风险变化升级 Full；CI 无论参数如何都不能降为 Quick。

本地验证以输入和证据有效性为准，跨会话可引用原始证据。相关源码、锁文件、配置、截图基线、平台/Node/浏览器和字体环境未变时，可引用有效结果；失败修复后重跑受影响项。没有跨任务缓存、自动跳过 Full/Release 或永久成功凭证。正式 CI 每轮重新执行完整闸门。runner 在系统临时目录输出各步骤耗时、日志和 result.json，失败原样返回非零。

`tests/ui/version-display.spec.ts` 核对构建后的个人菜单、项目成长当前版本和历史截止提交。变更前端构建入口时，另在同一输入下比较[测量构建](BUNDLE-BASELINE.md)与普通构建的资源、帮助索引及清单差异。

build 已包含 Tools、项目成长和帮助生成，不再额外调用同一轮检查。默认构建须在未提供桌面地址时成功。跨项目只在相关合同变化时显式提供 DAILY_REPORT_V2_ROOT 并运行 `npm run test:cross-project`，不访问另一项目的个人配置。

### 严格视觉与执行回执

浏览器范围由 `scripts/ui-test-scope.mjs` 统一分类。Gallery 包含 `gallery.spec.ts` 与 `design-system-primitives.spec.ts`，只启动 4196，不构建或创建业务会话。其余 `tests/ui/**/*.spec.ts` 默认归 app（含新增文件）；app 先构建，启动 4187、4188 及合成登录夹具，多连接用例另按尝试独占随机端口。两类改动同时出现时运行 all，包含两组且无重叠。CI 严格步骤要求 all，环境变量不能降级。

`verify:*` 与 CI 的严格 UI 步骤先核对磁盘中的 spec 与 Playwright 的发现结果，再将实际 JSON 回执与发现的测试 ID、文件和执行状态对比。缺文件、零执行、测试集合不符或跳过都会失败。回执记录预期和实际文件、测试数量、通过、失败、跳过与 flaky，并保留原始发现和执行报告。单文件调试只能证明指定文件已运行。严格视觉在 Playwright 发现和启动服务之前记录平台、选定范围和批准图状态。平台缺少所需截图组或政策中该范围已登记的图时，退出非零并保存前置校验回执；其余逐图要求继续由原视觉断言检查。只有显式设置 `ORBIT_UI_VISUAL_CANDIDATES=1` 才按原候选流程运行，候选结果不作为严格比较通过。

GitHub CI 对同一非 main 分支的连续 push、同一 PR 的连续更新分别取消过时运行。PR 验证合并结果，独立于分支推送。main 推送、标签和手动运行各自保留。取消不能作为通过证据。常规测试仅在本轮临时目录内共享 Node 编译缓存，不缓存测试结果。GitHub 严格 UI 步骤设置 `ORBIT_UI_GITHUB_STRICT=1`，保留 2 个 Playwright worker。失败 trace 保留操作与 DOM 快照，关闭连续画面帧采集，仍单独保存失败截图与视觉差异图。仅首轮跳过 `checkVisual` 中不参与比较的候选图和经 `diagnosticScreenshot` 标记的页面中间图，保留批准图比较、显式比较、重试诊断图、失败截图和 trace。人工候选流程不变。自动化 Home 合成模型异步返回，手动演示保留模拟延迟。BYOK 每次尝试仍使用独立服务和数据库。

GitHub 严格步骤校验成功后，按耗时降序输出 `UI timing (ms)`，每行记录 Playwright spec ID 和该测试各次尝试的累计毫秒数。使用同一提交的 `npx playwright test --list --reporter=json` 按 ID 匹配文件和标题。日志不输出测试上下文和请求内容。并行用例耗时相加用于定位热点，整轮耗时和用量分别按工作流起止与各作业运行时长统计。

产品 Linux CI 安装中文字体后刷新系统字体缓存。先前的图片测试可能已生成另一版本的用户字体缓存，系统刷新无法保证 Chromium 看到新字体。每轮预检和严格 UI 共用新建的 `XDG_CACHE_HOME`，安装与运行通过 `PLAYWRIGHT_BROWSERS_PATH` 指向同一浏览器目录，不清理已有缓存。预检使用与严格测试相同的中文进程环境执行 `node scripts/verify-ui-fonts.mjs <独立诊断目录>`。Chromium 按页面字体栈排版，12 个汉字必须实际使用 Noto Sans CJK SC，且逐字截图互异。预检失败即停止。失败时 `orbit-ui-failures` 保留环境日志、合成样张、浏览器字体及字形摘要和已产生的原始测试输出，保留 7 天。人工补图见[发布流程](RELEASE.md)。

## 测试临时目录与验收证据

一次性测试库和普通 UI 预览使用 [createTemporaryFixture](../scripts/temporary-fixture.ts) 创建进程独占的随机空目录。子进程必须先关闭，再由创建者退出回收。已有按用例清理的测试可继续使用局部 teardown。禁止按前缀、年龄、当前 DATA_DIR 或临时目录全局扫描清理。遇到路径替换、仍有使用者或归属不明时保留待核。

普通 UI 预览处理 SIGINT、SIGTERM，Playwright 在支持的平台先给两台预览服务 5 秒退出。BYOK 每次尝试在子进程关闭后再清外层目录。启动报错和普通测试失败也会执行进程退出清理。强杀、主机断电、普通测试被信号中止或 Windows 强制终止预览时可能残留，不在下一轮自动接管。

保留验收日志、截图、跟踪文件、回执和显式输出目录，包括浏览器 Smoke、verify、日报预览的 evidenceDirectory 和 HTML、支持 --resume 的 AI 沙箱。它们按[本地存储与归档](DEVELOPMENT.md#本地存储与归档)管理。回归时使用独立临时根，检查并行预览、启动失败、同名替换和外部链接，核对退出后证据仍可读。

## 本地 Linux 预验收

日常 Linux 回归优先在本地 WSL2 执行。按本节核验干净候选和完整回执后，再按需申请独立的 GitHub 正式验收。保留原有 Node、Full、独立严格视觉、平台专项以及首轮失败证据要求。主检出有改动时保留现场，不把其他提交的结果记到当前候选。私库验收包按[制品保留与清理](RELEASE.md#github-actions-制品保留与清理)处理。

Mac 可执行文件为 `~/.local/bin/orbit-linux`，程序、`source.py`、`verify.sh`、`accept.sh` 和说明位于 `~/.local/share/orbit-linux/`。本机 `USAGE.md` 记录固定主检出位置，`comparison-20261214.md` 保留历史对照、缓存口径、接入记录和实际步骤。主检出可用 `git worktree list` 核实。任何工作树的当前目录都不会重定向该入口。默认入口不支持远程 quick、文件过滤或任意 SHA 检出。

| 目的 | 实际命令 |
| --- | --- |
| 首次接入或恢复后验证 | `orbit-linux accept` |
| 仅在本机筛查并打包，打印完整提交号 | `orbit-linux check` |
| 默认预验收，复用下载缓存 | `orbit-linux test` |
| 新建空下载缓存 / 指定同轮冷测缓存 | `orbit-linux test --cold` / `orbit-linux test --cache 运行ID` |
| 复现历史对照 | 给 check 或 test 加 `--benchmark` 只选历史 bf9cda6，绝不作为当前候选结果 |

架构分支并行开发时，使用本机专用入口 `orbit-linux-architecture check <完整SHA>`，输出与独立工作树的 `git rev-parse HEAD` 相同后再用 `orbit-linux-architecture test <同一完整SHA>`。只接受已登记的固定架构工作树、`codex/wave3-database` 分支及其干净 HEAD。SHA 仅用于比对，不允许检出任意历史。主检出可继续工作，禁止为此切换主检出。复用原历史筛查、打包、WSL2 端口锁、完整测试和回执检查，同一时间只安排一个 Linux 作业。Wave 3 合成数据库实验另外运行，单独核对证据。

普通应用工作树 `Orbit-Architecture-App` 使用独立的本机入口 `orbit-linux-application`。它只接受与主检出共用 Git 仓库、基于 `48086ef` 的 `codex/wave4-application` 干净 HEAD。先在该工作树运行 `check <完整 SHA>`，逐字比对本机打包输出，确认设备及端口空闲后再对同一 SHA 运行 `test`。其他工作树及其未提交内容不参与。本机入口和操作记录见主检出本机流水。原主检出与架构入口的选源范围不变。

统一候选使用 `Orbit-Architecture-Unified` 的本机入口 `orbit-linux-unified`，限定从本地 `main` 的 `321de02e` 和应用整合提交 `adb543a9` 延续的 `codex/wave4-integration` 干净 HEAD。先执行 `check <完整 SHA>`，确认输出与 HEAD 一致。设备和端口空闲后，用 `test <同一完整 SHA>` 预验收，核实原始回执后再串行安排独立 Node、Full 和严格视觉。主检出、原架构和应用分支的入口、批准图及 CI 要求保持不变，各分支验收按提交分别记录。

只有对应运行的完整回执、原始尝试、锁文件和批准图库核对通过，才可在该 Linux 检出串行执行独立 Node、Full 和独立严格视觉。每项各自记录。失败、重试或工作树变化不得沿用旧结论。应用入口不调度数据库实验或发布专项，不能代替 GitHub CI。

1. 使用默认入口时，先核对候选和主检出的状态、分支与完整 SHA。若分支已在另一工作树检出，仅在主检出干净、无人并行写入并已记录原分支和 HEAD 时，才可在主检出临时 `git switch --detach <候选完整SHA>`，完成后确认仍干净且 HEAD 未变再还原原检出。遇到本地修改立即保留并停止切换。不强制 checkout。确认 `orbit-linux check`、候选与主检出三者一致。只在可信历史上运行，常见敏感路径和内容筛查不能替代人工审查。
2. 默认模式发送 HEAD 可达历史和可达版本标签的 Git bundle。每轮在 WSL2 `~/orbit-runner/workspace/<运行ID>/repo` 新建仓库，校验 FETCH_HEAD 后分离检出。无 Mac 工作区、配置、SSH 凭据或生产数据同步。使用干净进程环境、独立 HOME、临时目录与合成测试账号及数据库。端口有互斥锁，共用 Linux 用户，不用于不可信代码。普通预验收只对齐 CI 验证段，无发布和生产动作。
3. 每轮 `npm ci --no-audit --no-fund`，仅复用 cache 中的下载、Playwright 浏览器和预置运行库、字体。冷测不清系统、不重启 Windows。库及字体按进程启用。工具链与网络边界见本机 AGENTS.local.md 和 Linux 使用手册。CI 未固定 Python 补丁版本，常规测试不要求 uv 或 pnpm。改变锁、CI 或入口前先重核实际约束。
4. 远端 `timeout -k 20 3600`，SSH 命令上限 3660 秒，单次传输 600 秒。远端日志和产物分别在 `~/orbit-runner/{logs,artifacts}/<运行ID>/`。Mac `~/.local/share/orbit-linux/<运行ID>/` 下核对 `result.json`、`logs/{stdout,stderr,steps.tsv}`、各步骤 .out/.err 和 `artifacts/`。远端失败保留非零码，超时通常 124，端口占用 75，SSH 连接问题常见 255。两项回收返回值均须为 0。远端失败时仍尝试回收，传输中断时按运行 ID 定位现场。
5. 核对完整 SHA、锁摘要、预期文件、Node 分文件汇总、Python 计划和执行 ID、UI 原始 discovery.json 与 execution.json、execution-receipt.json 和批准图哈希。严格回执必须是本轮同 SHA、all、strict、零缺项、零跳过、零失败、零波动、零重试并经严格视觉验证。仅退出 0 或有 verified 文件不充分。常规套件带参数的 Node 过滤不含 Python。Full 另核 `result.json`、`suite.json` 和各步状态。Independent strict visual 另用新输出、新数据执行，拒绝复用 Full 的回执。
6. 连接失败先查 Windows 登录、唤醒、家庭网络、双方当前 IP 与单一来源规则，再核 SSH 别名、严格主机指纹和 Mac 钥匙串。必要时由 Windows 操作者按原交接脚本查 Runner 状态和转发，地址变化后通过可信渠道重核、重新授权单一来源。不得写入认证材料。业务失败先读首个失败步骤和原始尝试，禁止盲重跑、放宽阈值或覆盖基线。
7. 分开统计 cache、workspace、logs、artifacts 和 Mac 回收目录。保留当前候选、失败截图与 Trace、里程碑和性能对照。只列出已回收核验、无活动任务且无报告引用的普通成功轮可再生副本供人工确认，不自动删除。明确授权前保留被引用文件。不同提交、入口和缓存范围的耗时不可直接比较。

## 常规测试与专项入口

无参数 `npm test` 同时输出 TAP 和 `Orbit suite receipt`，按 Node 逐文件事件对照磁盘清单、汇总用例数，再核对 Python unittest 的计划和实际 ID。Linux 不接受跳过。Full 为每轮生成 runId，并强制核对服务和 UI 回执的 runId、提交和原始执行结果。UI 回执保留非正常用例的首次及全部尝试，原始报告保留所有用例。候选图和缺失或不完整的严格回执不得作为通过依据。开发态有未提交变更时，HEAD 只表示基点，不视作冻结验收。

事实安全评测检查 20 项身份、逐项已提取值与独立标签及零错误事实。现有漏提清单用于诊断，不擅自改变业务漏提阈值。百万字符用例验证大正文声明在上传前即拒绝跨账号修改，并以完整小请求另验 404，真实大正文的创建、修改、冲突、超限、读取和加密恢复继续执行。

`npm test`、Full/Release 和 CI 共用 `scripts/test-suite.mjs` 的常规测试发现，保留全部顶层 `server/*.test.ts`，再执行下表的四个常规套件。运维测试需要 PATH 上的 Python 3（macOS/Linux 的 `python3`，Windows 的 `python`），沿用已有 Unix 专属用例条件。

| 文件 | 归属和运行方式 |
| --- | --- |
| `tests/ui/design-values.test.ts` | 常规 Node 测试。Quick 修改该文件、`src/ui/dateValue.ts` 或 `src/ui/TimePicker.tsx` 时实际执行。两个控件源码仍保留 Gallery 验证。 |
| `scripts/measure-bundle.test.mjs` | 常规 Node 测试。Quick 修改此测试或 `scripts/measure-bundle.mjs` 时执行。 |
| `scripts/digest-v3-d08-fact-safety-evaluate.test.ts` | 常规 Node 测试。Quick 修改此测试、事实评测脚本、离线提取器或 R3 冻结语料/预期结果时执行。 |
| `scripts/orbit_operations_test.py` | 常规 Python 运维测试；可单独运行 `npm run test:operations` 或沿用 `python3 scripts/orbit_operations_test.py`。Quick 修改测试文件时执行，测试夹具使用默认系统临时目录的真实路径。 |
| `infra/caldav-poc/test_poc.py` | 显式专项。需要独立 Python/Radicale 环境和回环服务，运行方式见 [CalDAV POC](../infra/caldav-poc/README.md)。 |
| `integration/daily-report-cross-project.test.ts` | 显式跨项目专项。依赖另一个 V2 checkout，通过 `DAILY_REPORT_V2_ROOT` 指定，再运行 `npm run test:cross-project`。 |

## 浏览器范围与隔离

`tests/ui/theme.spec.ts` 验证登录、主页面、个人菜单、日报独立阅读、设置草稿的系统配色变化，以及键盘、触屏、多标签、持久化和受限存储。`tests/ui/gallery.spec.ts` 另验 Gallery 与独立演示。共享主题变更跑 Full，检查四尺寸双主题，候选截图不代替批准图。

`tests/ui/settings.spec.ts` 配合 `server/notification-preferences-client.test.ts` 及 `server/settings-state.test.ts` 覆盖通知和日报邮件的完整响应、每日提醒的账号时区与旧版缺省、提交中断、回读失败、分类切换、返回重读、独立字段与对话框草稿。即时保存补测免打扰开关与时间项的失败提示、依赖项出现、焦点和原位只读核对。覆盖旧快照缺省新编辑的字段、清空恢复默认、输入改回旧值、已确认后按 Enter 不重复提交，以及浏览器返回时区分有效地址恢复与真实草稿。用合成地点核对常驻地搜索、空列表、无效结果、切换查询、关闭、中断重读和完整搜索行保存后的六字段回读。不得调用真实天气服务。

`tests/ui/settings-history.spec.ts` 验证历史模块地址含末尾斜杠、大小写、路径编码和指定设置 ID 时的目标页、退出路径及焦点。另从真实隔离登录和资料草稿出发，验证设置内返回、离开时拒绝和同意、跨多步前进后退、原生锚点新增和替换、空片段、既有前进项及历史栈裁剪。在等待离开确认时再次后退或前进至设置内，检查过期弹窗关闭、焦点、草稿、历史栈和下一次离开目标。拒绝后核对地址、草稿和原历史条目，确认离开后重新进入不得恢复旧草稿。从“相关设置”分别前往知识库和日报，核对目标焦点、返回后的普通草稿和真正离开时的确认。在无草稿时刷新个人资料，再核对返回主应用的来源及焦点。浏览器中隐藏 Navigation API 和调用系统返回桥只验证兼容分支，Android 实体设备仍按平台矩阵验收。

| 入口 | 运行条件和保护目标 |
| --- | --- |
| Gallery | Quick 的 src/ui、design、dev 改动；只启动无业务 API 的 /dev/ui，运行 Gallery 和原语两份 spec，验证基础控件、焦点、减动、对比度和布局 |
| 账户/Settings/第二阶段业务 | Quick 的设置、帮助和相关导航；先构建当前 Web，再启动独立合成 API；真实页面验证保存、冲突、草稿、身份和帮助行为 |
| 完整 Playwright | Full/Release、CI；Gallery、业务主服务各启动一次，BYOK 按尝试独占预览，覆盖四尺寸明暗与批准截图比较 |
| 业务 Smoke | Release，或记事/图片/筛选/阅读/导出/壳变动时提前运行 mobile-compact-browser-smoke.cjs；保留独特业务链及故障断言 |
| 原生弹窗 | Release，或 confirm/beforeunload/未保存保护/自动化引导变化时提前运行 native-dialog-browser-smoke.cjs |
| 其余专项 Smoke | 按领域和变更运行，历史专项没有证明对等替代前保留；不作为每次小改动的统一前置 |

`tests/ui/home-manual.spec.ts` 验证空参数的手动入口和普通详情编辑。检查单条读取失败、重新联网、PATCH 版本、冲突对照、中断核对及原草稿保留。周期日期覆盖缺版本、全天副本日期与状态、冲突后已完成、断线核对、部分回执、恢复到期日的原请求，以及退出期间的按键和回焦。明暗小屏核对冲突提示对比度、日期完整显示、链接与操作热区、跳转前取消留稿和确认放弃。`item-reminders.spec.ts` 和 `server/item-reminders-client.test.ts` 核对多次提醒单改强度、时间替换、全天兼容、重新读取及草稿。详情操作覆盖完成、重开、拒绝、断线刷新与删除后重新核对标题。快速核对后，双击的第二下不得反向切换状态，下一次单独操作仍可提交。连同 `server/schedule-edit.test.ts` 验证 PUT、PATCH 和核对读取不能把缺失的提醒字段当作已保存的空列表。首读缺提醒时，编辑前须取得完整值，拒绝版本降级，改标题保留多档提醒。首页行内表单与对话弹窗收到不匹配回执时，核对相似项、断线保留草稿、仅由用户再次提交，均不得发起 AI 计划请求。双击核对和按住 Enter 返回标题都不能再次提交。`server/calendar-client.test.ts` 区分省略提醒和明确不提醒，拒绝以缺失的提醒字段确认已关闭提醒，也拒绝以部分结果或仅受理作为完成回执。

`tests/ui/home-reads.spec.ts` 在 320、390、768 和 1440 宽度分别控制事项和日报的返回顺序。核对首屏、单个结果、折叠卡片与日报错误同屏、手动重试期间和日报卡加入后的问候纵坐标以及重试范围。

`server/home-client.test.ts` 和 `tests/ui/home-reads.spec.ts` 验证旧版字段、时区、局部结果、卡片结构、打卡、过期提示与恢复。慢读可被重试替换，也须接受跨过分钟边界的首次响应。已打开的打卡表单遇到失败、错时段仍留稿，原时段核实后恢复。到期定时器与提交当刻均须检查截止时间，截止后保留草稿且不发请求。日报重试只读列表，加更须有对应版本。手动推荐不随恢复重放。推荐均为本机合成响应。

`tests/ui/home-day.spec.ts` 在设备 Honolulu 和账号 Kiritimati 跨年时核对首页问候日期、新开日程卡、已有草稿、焦点、时区更新和日期标记，保留旧快照且不提交。

`home-commands.spec.ts` 使用实际队列、计划接口与合成模型，验证 Home 写入前缀后才发送、原地表单和结果、AI 计划确认、续聊与清爽初态。主页与对话的 `/`、`@` 在四尺寸明暗实点检查 URL、键盘、触屏和溢出，并断言首页推荐浮卡在未悬停时使用浮面背景和叠卡圆角。业务保存进入独立合成数据库。仅首页计划卡确认场景从夹具认证（含备用登录）到每轮日程计数使用 `Connection: close`，保留同一认证上下文与 Cookie。不得重放失败请求。保持确认前、取消后计数不变，确认后轮询验证只增加一条。

`server/checkin-slots-client.test.ts` 与 `tests/ui/checkin-receipt.spec.ts` 覆盖打卡页、首页卡片和快捷指令。计划新增遇到已有记录时展示原值并保留草稿，不出现本次成功或撤销。对中断、错项和部分响应只读核对，206 和其他时段均不能解锁。保留原有计划重复登记、更正与撤销回归。

Phase 3A 交互回归覆盖打卡自由标签、跳过、常用选项与归档恢复。延迟编辑后的列表刷新，核对立即归档仍提交新修订号及新选项，重试隔离合成账号。另覆盖四尺寸明暗的 AI 空态、右侧记事板动效和手机抽屉。侧滑退出在松手前开始观测，保留逐帧位移与模糊度检查，并在目标元素的 translate 过渡结束时、卸载前测量实际终点。Android 单元测试覆盖旧配置路径归一到首页，状态栏、键盘和覆盖安装仍需设备验证。

业务 Smoke 的手机端导航从底栏进入首页和日程，从个人菜单进入周期提醒、日报和知识库。逐项确认路由进入后再返回对话检查草稿。

日历键盘回归在切换视图后验证 Shift+F10 从当前日程打开操作菜单、End 到达最后一项，以及 Escape 关闭菜单并把焦点还给打开菜单的日程。

浏览器和依赖：首次可用 `npx playwright install chromium`；已有 Chrome 或 Edge 时可在进程级设置 ORBIT_BROWSER_CHANNEL=chrome 或 msedge。输出默认系统临时目录，ORBIT_UI_QA_DIR 可指定目录。服务仅 loopback、临时 DATA_DIR，后台邮件/Push/主动任务和真实模型关闭，不加载生产配置。Release 的两个可变 Smoke 分别创建新的服务/数据库；不为了复用登录共享可变账号状态。 只在隔离预览中，稳定合成账号每轮经真实登录建立一次会话并在 worker 间复用。每个测试继续通过认证 API 建立独立 Cookie，登录与改密用例继续执行真实请求，生产限流规则照常生效。

第三轮导航后的业务 Smoke 通过邮箱独立页返回今日再进入原对话，验证未发送草稿仍在；知识库浮层选择立即生效，排序失败保留已保存值及筛选，Escape 关闭并归还焦点。C3 的待办编辑先确认筛选浮层关闭，再进入已完成行的操作菜单。弹窗 Smoke 按来源核对设置返回目标。设置和日程使用应用内确认，核对取消留稿、确认离开、焦点及浏览器返回。刷新仍验证真实 beforeunload。日报验证旧筛选链接回到已接收列表，图文记事先聚焦待调整图片，再核对前移后的保存次序。平台截图必须覆盖展开改密及全部设置/帮助页面，不能把只检查首张账户截图的专项结果当作完整视觉差异清单。

设置视觉矩阵共用专属只读合成账号并固定提醒邮箱和保存时间，与并行保存用例的账号分开；各用例保留独立浏览器上下文，沿用 worker 内真实登录缓存以遵守 IP 登录预算。普通业务用例继续使用真实隔离 API。周期提醒深链接回归在编辑保存后等待列表 GET 完成与网络空闲，再断言 URL 已消费且弹窗保持关闭，防止只观察保存瞬间而漏掉刷新重开。

打开帮助后登录和受保护工具登录重试共用独立的登录预览服务。两项都核对真实登录 HTTP 状态，再断言原页面正确恢复，避免共享业务预览的测试夹具消耗登录预算。

Full/Release 的 UI 覆盖 390×844、430×932、768×1024、1440×900 明暗主题，包含长文本、键盘、错误/加载/禁用、焦点返回与无横向溢出；低高度 Sheet、对比度与 reduced-motion 由 Gallery 保护。业务矩阵不能由 Gallery 代替。

设置矩阵包含账号、个人资料和统计历史。Home 验证双层光效和减动模式；对话验证从模型状态进入设置，切换模型后返回仍保留草稿。模型能力目录覆盖快速切换服务时的迟到响应，避免旧目录覆盖当前选择。

`settings-foundation.spec.ts` 验证 Android 通知诊断的导航、权限与离线行为、知识库令牌确认和隔离数据库上的加密备份恢复。知识库连续操作从真实隔离导出进入 390×844，使用剪贴板替身验证复制失败、重试反馈，在生成提示仍在时核对导出、轮换、撤销按钮中心的实际命中、危险确认的取消焦点与位置。离页后清除本次明文和导出提示，轮换或再次复制失败时不得沿用复制成功状态。另验搜索结果可以选中、轮换失败就地提示、重试成功移除旧错误。Python 操作测试抽取 ReminderDatabase 实际建表与清理条件，用文本毫秒参数验证保留边界、跨账号、近期触发、重开及重复清理。Android 设备仍须另验系统闹钟与重启恢复。Android 专项 Smoke 使用合成原生桥和隔离 API，覆盖旧客户端、取消与退出清理以及脱敏报告。首批设置交审另采集 360×800 的明暗截图并检查 200% 缩放；合成桥和 FCM 接受模拟只作浏览器证据。

Gate 1.5 增加固定日期的中文和数字时间边界、四入口提交、真实隔离确认、持久化日程和提醒候选检查。补充混合字宽分段控件、Toast 与确认按钮同屏、备份弹层焦点、桥读取重试、Web 搜索到诊断说明页，以及个人菜单的账号隔离与授权状态。浏览器授权和移动桥接可使用合成替身，真机到达仍属于设备验收。

设置 Phase 3 扩展 `settings-foundation.spec.ts`，通过真实隔离 API 验证日报令牌轮换、撤销和接收开关回退。CalDAV、QQ 测试读取和 Tavily 写入使用合成响应，核对确认取消、手机验证门槛、凭据离页清空及窄屏布局。报告与设置交审候选覆盖 360、390、768 和 1440px 明暗。AI 四入口与固定日期服务端回归使用省略提醒开关的合成模型输出，确认明确请求仍写入默认提前量，全天事项和明确关闭仍按各自规则处理。

周期提醒紧凑 Demo 的 `round3 reminder demo` 回归覆盖四尺寸明暗下三种类型与生活事务四种周期的默认主区无内部滚动、可见字段和提交区；展开更多设置及420px低高度检查正文滚动、关闭/提交可达和未保存取消。另通过隔离真实 API 验证三类型创建/编辑后折叠配置、原分钟值不变，以及原生校验、保存失败保留、保存中关闭/重复保护。Select 浮层须位于所属原生 Dialog 内并可实际选择。截图为候选，不能在用户确认 Demo 前批准基线或推进后续阶段。

批准状态以 tests/ui/visual-policy.json 为准，平台基线与 Linux 来源分别位于 tests/ui/baselines/ 和 linux-provenance.json。普通比较缺图或差异必须失败；CI 不更新或批准基线。候选采集保留失败状态，只供审阅，不作为通过。保留 threshold/maxDiffPixelRatio，不增加盲目重试；可变账户/设置测试仍禁止重试。`node scripts/verify-ui-build.mjs` 验证开发 Gallery 未进入公开产物。

设置分类截图从页首采集，固定账本所展示的月份。AI 与模型需等账本加载完成，同步与集成需等同步状态和接入指南就绪，再执行同一截图断言。

### 合成浏览器与原生弹窗

移动业务 Smoke 在输入框聚焦时用 Tab 移出输入区，等底部导航恢复后点击首页和日程。个人菜单保留周期提醒、日报和知识库入口。缩短再恢复视口后，先核实实际高度和指针落点，再分别验证横拖切换和竖向防误触。

Phase G 的 `mobile-gestures-noteboard.spec.ts` 逐帧检查设置、个人菜单和记事板松手后的位移单调向外及模糊收尾，并覆盖短滑回弹、点击和返回桥接的进场样式清理、设置内部返回时独立启动的 pop 动画、草稿取消与减少动态效果。与 Settings、日程、对话、首页、个人活动报告和次级导航的候选矩阵，以及 `mobile-compact-browser-smoke.cjs` 和 `native-dialog-browser-smoke.cjs` 一同执行。Android 仅使用并装 Debug 和隔离预览，设备 WebView 的触摸、Android 返回键与 Supervisor 实际手滑验收分别记录。

Phase H 在 Settings 和手机手势套件验证搜索焦点、中文过滤、短视口、失焦、Escape 与 Android 返回桥。统一搜索分别模拟布局高度先收缩而视觉视口仍保留旧值，以及仅视觉视口变小并上移内容的情况，检查弹层、焦点、搜索框和首条结果。Android 壳继续按系统栏和键盘动态调整原生边距，并向 WebView 分发已处理边距清零后的变化。Android Debug 在隔离预览依次检查全局搜索、设置搜索、首页输入与记事板编辑，记录键盘可见状态、视口和真机画面。ADB 触屏、调试注入文本和手指使用中文输入法分别记证。对话候选覆盖未连接提示与草稿、旧版降级、长目录筛选、分组模型一步选择、保存期间刷新与记事模式。首页候选覆盖 2 张及 3 张卡的弧线换层、短拖、滚轮、详情点击、展开与减少动态效果。批准基线比较按原策略单列。

单独调试时先构建，再启动 `node --import tsx scripts/orbit-ui-preview.ts 4198 --iteration --browser-audit`，创建新的合成数据库并提供普通端 4198、自动化端 4199。端口被占用时换一对空闲端口，不停止其他任务的进程。

聊天分轮本地体验可在构建后运行 `node --import tsx scripts/orbit-ui-preview.ts 4188 --chat-round-preview`，用启动日志给出的合成账号登录 `/assistant`。正式页面使用临时数据库和真实请求队列，合成模型提供可重复的讨论和草稿结果。预览覆盖轮次分隔、计时、提醒保存及确认边界。

给 Smoke 进程设置 ORBIT_UI_AUDIT_SYNTHETIC=true、ORBIT_PREVIEW_URL=http://127.0.0.1:4198、ORBIT_AUDIT_URL=http://127.0.0.1:4199，然后执行对应脚本。普通模式验证设置导航与日程关闭的应用内确认，以及刷新时的原生 beforeunload；ui-audit 模式只处理显式合成样本，不能作为生产绕过保护的方法。

scripts/browser-automation.cjs 必须在导航前附加；每次原生确认先用 expectDialog 指定类型、消息和 accept/dismiss。未知弹窗默认拒绝并记失败；权限按合成 origin 显式授予，不改全局浏览器。IAB 引导仅在 serve + ui-audit + 显式合成 + loopback 条件生效。具体故障现场保留在日期快照，不由工具限制推定产品失败。

## 重点行为

### 兼容接口和后端装配

`server/retired-routes.test.ts` 在回环端口启动实际应用，验证[旧客户端兼容入口](ARCHITECTURE.md#旧客户端与兼容窗口)。覆盖无授权、无效授权和两个独立账号，断言 410 与迁移指引，逐入口比对四库快照，检查没有模型任务或发信，并复查历史读取与当前通知偏好。此项不证明旧安装已退出。

后端装配变更按 Full 执行。`server/runtime-composition.test.ts` 在新进程先证实阻断生效，再分别导入建库、知识库、统计与日程上下文、独立渲染入口，确认没有回引上层服务或新建数据文件。另测账号隔离、经历导出、日期解析、日报与知识库 HTML 转义，成品冷启动仍需独立验收。

`server/phase4-runtime.test.ts` 在独立进程中阻断调度器，验证三组任务关闭时可启动、维护和停止，分别启用时在初始化业务库之前失败。另验注入调度、真实任务回收、无效备份时区不残留任务和注册到一半失败的清理。`server/optional-oss.test.ts` 检查每日备份及补传仍在同一任务表内。

`server/optional-adapters.test.ts` 在阻断网络的合成进程内验证可选模型与邮件模块的冷启动、未配置、缺包、不完整导出、正常调用、同时取消、超时及迟到结果。用可控单调时钟覆盖截止前、恰好到期、逾期返回和逾期报错，以及启动前已耗尽等待时间。核对同轮并发者、业务调用次数和下轮重试。核对模型授权代次、会话释放、邮箱改配和轮询解锁、SMTP 提交顺序。配置错误、传输受理、设备观测与真实收件分别判定。

同一测试还阻断 `undici` 的提前导入。核对服务启动、禁用或配置错误、预先取消、代理缺包与部分导出、装入时取消、提交次数、错误脱敏及图片连接释放。ChatGPT 用隔离测试账号核对请求明细和按连接月账，准备失败不记调用，传输接手后失败和重试逐次计数。配合 `server/openai-fetch.test.ts`、`server/ai-byok.test.ts` 和 `server/daily-report-media.test.ts` 验证回环代理、目标限制、解析地址固定及重定向。合成调用不证明真实外部服务可用。

`server/optional-media.test.ts` 用离线进程验证缺少图片或对象存储模块时的冷启动、无图路径、前置拒绝、加载途中取消与并发、失败后资料保持原状、本地日报图和 R2 批次隔离。用模拟对象服务核对命令顺序、大小和摘要冲突、缺包时不产生托管地址。覆盖 R2 忽略取消、事件循环延迟、HEAD 迟到、响应截断、流清理报错、镜像保留、维护排空和重定向。对象恢复另核整批校验、哈希和读回。

`server/digest-metadata.test.ts`、`digest-v2-dns.test.ts`、`digest-research-trigger.test.ts` 覆盖元数据及回执的跨阶段超时、读取和取消、迟到缓存、许可与总预算。`server/digest-connection.test.ts` 用内存连接和 HTTP 解析器核对排空期间的 DNS、隧道、握手、签名、请求重试、101 升级与提前关闭。复跑来源和照片、日报媒体、搜索及恢复用例。

`server/optional-push.test.ts` 分别模拟 Firebase Admin 子模块缺失、正常装入和等待期间设备撤销、消息过期或删除配置。核对提交前的复核、失败分类和模拟发送器隔离。外部接口受理、设备接收、展示与查看仍按各自证据验收。

`server/optional-oss.test.ts` 使用临时加密快照、内存 HTTPS 替身和回环管理接口。覆盖未启用与缺配置、断连、响应截断、请求和批次超时、游标回绕、月初两次慢上传、标记持久性未知、坏标记隔离、同日代次保护、轮换及独占写入释放。正常与异常均检查本地数据和任务记录。另跑全站恢复、桥接、维护与进程中断回归。以上不证明真实 OSS 已收到或保留任何文件。

CalDAV 四组测试覆盖只读预览断开、请求及响应体超时、维护排空、锁、写入标记、旧未决项、条件更新乱序、移动两种键序及两种撤回计数。设置页在 390 和 1280 宽度核对待处理提示。按[隔离 POC](../infra/caldav-poc/README.md)另跑协议和应用到回环 Radicale 的同步，覆盖初次写入、再同步、更新、撤回和保留非受管对象。手机刷新和 24 小时观察单独记录。

`server/weather-service.test.ts` 在离线模拟中核对请求、正文和重试的时限，覆盖上游忽略中止、缓存、最后订阅者离开、重新加入和迟到响应。`server/orbit-command.test.ts` 通过合成队列和回环 HTTP 验证停止对话及关闭地点搜索能中止上游，不发布迟到结果。地点和单日预报分别计时。

### 日程、待办和周期提醒

普通日程的完成记录按 Full 验证。`completion-api.test.ts` 覆盖多入口同步、旧凭证隔离、重复提交、错误字段、文件替换失败、凭证与审计跳写、规则变更回滚。`connected-report.test.ts` 检查推迟规则没有落盘时保留原操作。生产数据和旧记录修复不在测试范围内。

完成证明界面按 Full 联跑 `server/completion-proof-client.test.ts`、`tests/ui/completion-proof.spec.ts` 与 `tests/ui/round4.spec.ts`。用隔离服务核对真实登记、今日编辑、清空、零金额、原币种和附件回读。合成回执覆盖错期、超限、同内容重选、旧端、写入中断、部分附件和逐项对照。检查键盘焦点、窄屏换行和解除待删除。界面证据不证明存储异常补偿。

`action-center-client`、`schedule-client`、`unscheduled-client`、`cycle-reminders-client` 和 `completion-proof-client` 用完整形状的 202 和 206 响应核对同步读取与回执。今日明细另实跑一次受理、部分读取、联网重读，仅允许一次写入。

今日明细的 `server/action-center-client.test.ts` 覆盖当前和旧版分组、错组、同组重复、错误状态、断线和取消。`tests/ui/action-center.spec.ts` 对照初读失败、损坏记录、全空、旧请求后到、筛选失败后联网重读和挂起待办刷新次数。模拟后台恢复联网，回到前台只重读一次。联跑 C3、完成证明、知识库联网恢复与日报阅读页面，保留原有隔离 API 回归。

`server/schedule-client.test.ts` 核对日程编号、运行状态、完成回执、周期删除条件与拒绝反馈。`action-center.spec.ts` 对照交错点选后的实际保存路径、错项重读、双分组操作与确认位置、过早的刷新和未知回执。用 Enter 和空格单独重开并检查焦点。通过隔离服务完成、从详情重开并核对同一笔记录。顺延核对两端的日期、精度和偏移，转换核对计划字段清空。320px 长列表底部重开成功后若刷新失败，重新读取按钮必须可见且不重提。

`server/calendar-client.test.ts` 与 `tests/ui/calendar-reads.spec.ts` 核对旧列表、异常响应、重复编号、单条链接与实际选择冲突、重新联网和写入前发出的迟到请求。核对可见重试入口，失败不显示虚假空日程。连续打开详情、开始编辑后再开链接、原列表中没有该项时的编辑和完成均须覆盖。只读刷新不得重放写入。

`tests/ui/calendar-actions.spec.ts` 从日历列表和链接打开编辑器，分别检查提交前重读与原修订。覆盖新增回执不完整、核对失败或收到部分响应后禁止重提、辨认相似记录与日历刷新。在 320 窄屏和 667 × 320 横屏检查多条候选、键盘滚动、4px 焦点空间、返回草稿和明暗错误文字对比度。和 `confirmations.spec.ts` 联跑，保留导入时间精度、回拨和多提醒。

`tests/ui/calendar-toolbar.spec.ts` 在普通和强制色模式下核对具名日历单选组、唯一 Tab 停靠点、方向键循环和首尾、焦点环、选中与实际视图同步。320px 到 1440px 核对明暗、触控边缘、日期与跨年周两端年份。覆盖 667×320 与 844×390 横屏，跨断点后保留焦点，320px 下将跨年标题字体放大至 125% 检查溢出。原切换、确认、手势及截图路径均保留。

`tests/ui/calendar-todos.spec.ts` 在 320、390、430、641、768、844、900 与 1440 宽度核对周、月视图两种主题的命中区域。完成和详情各至少 44 × 44 CSS 像素，检查边缘命中、长短标题与日期边界。320、390 宽的月视图另按两倍和三倍像素密度测量四字标题。390 宽亮色实测全天和定时待办，点标题不写入，点一次完成只提交一次。1440 宽检查当前冲突标记、完成按钮独立悬停和键盘焦点。

`tests/ui/calendar-all-day.spec.ts` 核对日周月全天日程的热区、四字标题与时间栏可达性，日视图保留地点并分开点按完成与查看详情。完成后日视图保留原位并可取消完成，周月视图不再列出该待办。长列表和短屏同时运行 `calendar-viewport.spec.ts`。

`tests/ui/calendar-events.spec.ts` 核对周月同一小时内多条定时日程的 44 × 44 触控区域及实际边缘点按、短标题与冲突标记的可见范围、对比度和关闭后回焦。

`tests/ui/calendar-labels.spec.ts` 在明暗主题下检查日周刻度、周待办行与月格剩余条数的 4.5∶1 对比度。检查关闭冲突提醒的 44 × 44 命中区及键盘回焦。日视图还需控制浏览器时间，确认前一晚开始的冲突在重叠结束时消失，不改变当前卡片的宽度或重读日程。

`tests/ui/calendar-columns.spec.ts` 检查同一时刻 6 个待办、上一小时跨入的日程和已结束冲突。日视图的单个日程使用自己的整列，时间、短标题和键盘详情可达，宽屏保留编辑按钮。检查冲突标记的可访问名称和边界，覆盖操作按钮出现时的可用宽度。定时待办的完成按钮至少 44 × 44，并在宽屏检查独立悬停响应和键盘焦点。原有同时段多张日程、取消点按、菜单和冲突时间边界仍须分别通过。

`tests/ui/calendar-counts.spec.ts` 对照日程列表和日、周、月视图，验证工具栏只计入已选分类中未完成且已排期的待办。覆盖全天、定时、跨月周、月末、次月边界、切换分类、计数归零和非今日隐藏。周标题的逐日角标只计定时待办。原 `calendar-reads.spec.ts` 跨夏令时周日和下周一边界仍须通过。

`tests/ui/calendar-clock.spec.ts` 在周、月视图核对三种优先级的待办、日程与已完成日程。时刻和标题在明暗主题实际叠层上达到 4.5 比 1，仅完成态显示删除线。320、390、641、900、1280 和 1440 宽度下检查定时日程不挤占相邻日期，时刻、四字标题与分类点均可见。

`tests/ui/calendar-viewport.spec.ts` 检查日、周视图在横竖屏、分屏及桌面上，全天安排较多时仍能滚动查看第一条、最后一条和定时事项。核对命中点、横向溢出、时间轴和工具栏可达，打开详情后关闭并回焦。短横屏另用滚轮从周头移到定时事项并返回。

`tests/ui/calendar-display.spec.ts` 在 320、390、768、900 和 1440 宽度核对日历分类、农历与节日开关的触摸范围、选中状态和重载行为。检查最后一个分类无法取消、未选框边界对比度至少 3 比 1。仅限制本页两个显示选项的读写，分别验证临时显示和提示。对照 2030 年 5 月的劳动节和立夏，逐项核对四种开关组合下的迷你月历、工具栏、日程列表、周和月视图，检查可见文字和日期按钮名称。开关改变日期分组后，远期选中日期仍可见。

`tests/ui/calendar-rail.spec.ts` 核对 Tab 和反向 Tab、Escape、系统返回、遮罩、选择日期以及 899/900 切换，侧栏隐藏后不应截走背景操作。短屏跨断点时检查翻月、当前日期、分类与节日控件的焦点及可见位置。左滑继续由 `tests/ui/mobile-gestures-noteboard.spec.ts` 覆盖，原生弹窗巡检同时核对日历导航对话框及关闭按钮。

`tests/ui/calendar-mini.spec.ts` 在明暗主题核对选中日、今天、邻月和农历的文字对比度。从 320 到 1440 检查七列日期和两处翻月按钮、边缘命中、日历独立滚动、跨年键盘移动与选中。核对 900、960、961 和 1024 宽度下主列表的星期与农历可用宽度。滚轮改变主列表的选中日期时，迷你月历内正在浏览的日期仍可用方向键移动。

`tests/ui/calendar-grid.spec.ts` 核对周头和月历的日期名称、正反向焦点、Enter 和空格进入日视图、相邻月日期，以及明暗下的局部滚动和触控命中。568×320、667×320、844×390 另查工具栏热区与月历跨行后日期上下边缘的遮挡。今天标记、待办角标、农历及相邻月日期按实际表面检查文字对比度，纯色叠层和透明度由 `calendar-contrast.ts` 在浏览器中合成。

`tests/ui/calendar-cards.spec.ts` 逐个打开日、周、月的全天与定时日程和待办，检查回车、空格、焦点环、关闭后回到原卡片，以及点击月视图日程不跳到日视图。另核对卡片内部按钮和快捷菜单各自操作一次。按住回车时详情保持打开，重新按下才能关闭。周视图检查首条全天事项和边缘定时事项的焦点环不被滚动区裁掉。

`tests/ui/calendar-updates.spec.ts` 检查日程列表的 Enter、空格和长按回车只触发一次当前动作。核对旧列表与新详情的不同完成状态、错项回执、取消删除、断线后核对失败与只读重连。用两个事项验证刷新使另一项的旧确认失效。并行读回必须核对每个结果，迟到的成功回执不能把已移除的条目放回日历。快捷菜单切换状态后焦点回到原卡片，周、月视图隐藏完成项后回到当前视图选择控件。

`server/schedule-edit.test.ts` 与 `schedule-edits.spec.ts` 核对双窗口条件提交、连续冲突、字段选择、旧版读取、版本丢失、错误回执与提交后断开。真实隔离记录须保留另一端的独立修改，核对不能增加写请求。已保存后又改动地点或完成状态不能引导重复提交。定时转全天时验证提醒取消提示和写入结果。`action-center.spec.ts` 另测回拨的两个同名时刻、提醒选择与放弃保护。

`server/action-dates.test.ts` 联跑 `server/calendar-time-contract.test.ts`，检查星期、跨年、回拨到前一天、多日全天与历史回执。另在 320px 核实两个偏移、完整周期说明和日程长备注预览。`action-center.spec.ts` 用洛杉矶和基里巴斯设备对照上海账号日期、详情重读和只改标题后起止时刻的精度。

周期事务按 Full 验证。客户端用 `server/cycle-reminders-client.test.ts` 检查状态码、畸形列表、任务修订、日期、提前天数与写入回执。`tests/ui/cycle-reminders.spec.ts` 覆盖真实双端编辑、冲突对照后显式保存、改回起始日期、暂停与确认删除、断线后只读核对、旧服务兼容和历史定位。联跑原周期编辑、手机卡片、删除确认和跨午夜用例，区分本机候选和严格视觉。

`server/reminder-revision.test.ts` 通过隔离服务核对跨账号、同毫秒修改、重开和导入后的旧版本、规则补丁、旧日期键、时区、日历及删除跳写。核对改期后仍可正常登记完成，恢复和删除失败需验证内存与重开结果。

`server/reminder-delivery.test.ts` 覆盖原日期恢复、信用卡同日两个提醒、退避和上限、过期回调、日志异常、活动或周期写盘失败后的重开，以及单次任务编辑后撤销和日历回滚。定向联跑通知服务、渠道投递和调度测试。普通暂停与结果不明时暂停分别验证改期、撤销、旧修订拒绝和重复风险确认。回退时分别核对已失效的日期、次数异常和跨账号归属。`server/reminder-timing.test.ts` 和 `server/completion-api.test.ts` 覆盖任务与系统时区不同、跨年与闰日、日历和实际完成日、历史日期精度、两入口重试和更正、账号隔离、同日重复推进、旧凭证撤销及审计失败后的重开。旧版未知和重复凭证保留原值。仅用测试目录和合成凭证。

周期页面还需在浏览器时区早于和晚于任务时区的环境下跨过上海午夜，核对新建日期、保持中的草稿、到期标签、实际提交日期和顺延。见 `tests/ui/stage2.spec.ts` 的周期日期用例。`cycle-reminders.spec.ts` 另核有无任务、设备时钟跳变、跨年后焦点与未改日期。`checkin.spec.ts` 对照历史窗口、闰日和实际发生日期。`design-system-primitives.spec.ts` 跨过设备午夜，核对今天、明天、键盘焦点和原选择。

日历日期与时区变更按 Full 执行。`calendar-reads.spec.ts` 补充周日回拨、下周一边界、无效链接、四位历史年份、跨午夜标记及不丢草稿。`calendar-time-contract.test.ts`、`calendar-read.test.ts`、`daily-action.test.ts`、`daily-email-template.test.ts` 和 `daily-report-cloud-api.test.ts` 覆盖公历边界、账号隔离、日期范围、跨日界线、夏令时、旧精度与缺损记录、全天、无日期、邮件与 Cloud 选日。跨时区复测使用 UTC、上海、洛杉矶、纽约、柏林、Lord Howe、Kiritimati 和开罗进程时区。`confirmations.spec.ts` 看跨年、回拨联动、换月与午夜跳时，`settings-foundation.spec.ts` 用合成浏览器权限及虚拟时钟检查预约、刷新、停用和退出。模拟通知无法证明系统送达。

### 对话、计划和模型偏好

`tests/ui/conversation-feedback.spec.ts` 与 `home-manual.spec.ts` 用合成回执核对用户确认前无写入，确认后一次更新，历史重试不再提交。另查编辑器关闭后异步异常、周期编辑通知次数和输入保留。结合 `server/plan-confirmation.test.ts` 核对分项失败、无效回执、断线、错号、重复核对和明确未执行后手动确认。调换历史更新与断线顺序，核对分页带回旧行、同位置双击、卡片与回执字段不符。使用合成接口和既有 Home 合成队列。

`server/schedule-query-time.test.ts` 在不同宿主时区核对查询的日期、星期、时段、排序与提示时间，包括纽约和 Lord Howe 的跳时与回拨、跨午夜回拨、整日跳过及公元 0 年前开始的跨日事项。`server/orbit-v2.test.ts` 使用本地合成队列核对原始时间、跨日、跳过午夜或整天以及低年份相邻月。安曼午夜跳时分别核对带偏移的时刻和浮动起止时间。另用同一天 51 项混合时刻核对日历工具先排序再取前 50 项，返回值和回调一致。全程不连接真实模型。

`tests/ui/conversation-dates.spec.ts` 与 `server/conversation-dates.test.ts` 核对对话卡片和计划预览。覆盖设备西区、纯日期、旧版全天、跳时与回拨、跨年、待办、前台跨日与草稿。共享显示函数需同时复测今日明细。`server/ai-plan.test.ts` 对照草稿快照和原始操作，核对省略、显式清空和仅修改终点。重新打开计划后，同编号同起点的当前日程不能改变原值。本周期改期按书面日期检查。`server/plan-edit-time.test.ts` 和 `tests/ui/plan-edit.spec.ts` 对照计划卡片和编辑字段，核对双端回拨、夏令时空缺、标题修改、浮动时间、未改端点和周期日期。切换全天后再切回，保存并重新打开，确认定时和全天结束日期各自保留。

`tests/ui/plan-revisions.spec.ts` 和 `server/plan-revisions.test.ts` 核对编辑中升版、条目重排、冲突按字段选择、保存中断及不完整响应。确认前不得执行，核对和生成新版草稿不得重复写入。覆盖继承终点清空、保留跨日全天时段、键盘复制无法对应的草稿及翻页和轮询晚到。

`tests/ui/plan-targets.spec.ts` 在 568×320、667×320、844×390 和 1024×430 另验减弱动态效果下滚动到头的稳定状态。复制回复按钮完整可见，高度至少 44px，上下边缘均可命中。常规动效下先确认会话末端复制按钮完整可见、首次自动滚动与视口高度已稳定，再核对触屏计划行命中区、相邻动作隔离、输入字号、单一错误说明与键盘回焦。新建周期事项的起始日期、提醒时间与操作说明须能保存后重新打开。迟到的保存不得抢走输入舱焦点。覆盖 320 窄屏、767/768 断点、1440 触屏，以及 568、667、844、1024 横屏的多行输入与快捷指令，滚动前先核对分组标题和选项可见。原 `phase3e` 的 28px 图标按钮外观仍需通过。

`tests/ui/message-receipts.spec.ts` 和 `server/chat-timeline-client.test.ts` 验证 HTTP 202 及正文、编号、对话归属。检查部分回执、旧列表、只读核对、相同内容重试、切换对话、在途继续输入、首页消息保留和确认入队后刷新失败。

`tests/ui/conversation-reads.spec.ts` 和 `server/chat-timeline-client.test.ts` 覆盖消息与进度缺失、局部响应、非当前会话、迟到翻页、切换取消和历史重复行。核对标题慢于消息、空页未读数、仅有编号的历史引用、已读回执的观察时间。标题快照早于本次回复时，检查前台确认、后台保留、再次轮询和旧字段缺失。另以 `home-commands.spec.ts` 核对首页收到回复后立即打开历史。检查正文缺失、未知请求状态、通知标签格式错误、仅有请求的历史，以及往返两个会话时各自的翻页边界和在途回执。核对旧消息字段、游标、上次读取时间与草稿，重读不得重发。

`tests/ui/conversation-list.spec.ts` 和 `server/conversations-client.test.ts` 以合成会话核对主对话选择、返回错误、二次重连、旧版字段、单一提示、列表与消息分离及草稿。新建成功但列表失败时，重试不得再次新建。模拟同一会话写入前的旧轮询迟到，确认不按旧未读数发送回执。

`tests/ui/chat-preferences.spec.ts` 和 `server/knowledge-preference-client.test.ts` 覆盖自动检索开关的迟到初读、布尔值和旧版字段、回执缺失、回读失败与只读重试。测试使用合成偏好，不发送对话。

[默认模型选择器](ARCHITECTURE.md#聊天模型偏好)用 `server/ai-selection-client.test.ts` 交换两个接口的返回顺序，覆盖旧服务、身份拒绝、限流、临时故障、离线、无效结构和换号。`tests/ui/ai-chat.spec.ts` 在输入草稿后核对错误、没有多余的服务商读取或写入、重读后恢复及旧账号迟到响应。另测写前重读时换号、点击发送前换号、回执不完整及服务暂时不可用，分别断言草稿、发送资格和写入次数。`tests/ui/settings.spec.ts` 核对默认模型行和弹窗的错误、重读与会话保留。真实连接、切换模型及路由写入仍由 `tests/ui/byok.spec.ts` 另验。

`tests/ui/settings.spec.ts` 另验默认模型首次保存失败后手动重试。确认后功能模型区随之刷新，重新打开选择器再点同一项不产生第三次写入。

推荐配置由 `server/ai-selection-client.test.ts` 核对完整预览、PUT 回执、读回及不可用项，由 `server/ai-service.test.ts` 核对原偏好、首页开关、明确留空、双修订冲突和重复撤销。`tests/ui/byok.spec.ts` 使用合成账号覆盖自动选择和主动留空在应用、撤销与重开后的实际区别。部分读取、结果未确认或模式不符时不能报告成功或继续写入。用 `server/ai-routing-compatibility.test.ts` 核对首页阻塞项及独立开关。读回中断的页面核对只读不写，另测读回漂移、显式撤销冲突和同页手动改选。

`server/home-preferences-client.test.ts` 核对两个开关、所有模型记忆、首页修订和响应体读完时换号。与 `server/ai-selection-client.test.ts` 一起覆盖部分新接口、服务升级、保留其他模型和待重选项、显式跟随默认、无效回执与取消。`tests/ui/settings.spec.ts` 验证返回 200 却改错路由、丢失首页选择、探测没有明确成功时的页面反馈，另测替换连接后迟到的结果、路由失败不读取旧目录，离开分区后再进入时路由升级或失败、写前连接已移除，以及旧弹窗写前遇到服务升级、偏好字段缺失或其他模型记忆变化。能力测试拦截在合成预览内，不调用真实模型。

[聊天附件](ARCHITECTURE.md#会话附件与共享解析)按 `server/chat-attachment-client.test.ts` 核对列表、会话和编号、处理状态、删除回执及二进制响应。另用 `server/orbit-attachments.test.ts` 实跑本机 HTTP 账号隔离，核对未授权上传在解析前拒绝，原附件仍可下载。`tests/ui/ai-chat.spec.ts` 覆盖读文件或排队中换号、变更登录后重试和移除、错误回执、排队取消、重试与删除交错、移除失败后取消仍有效且手动重试只上传一次、下载中换号及实际粘贴、拖放、重试和发送。

`tests/ui/conversation-starters.spec.ts` 覆盖旧草稿切换预设、附件列表在清空后及历史刷新中迟到或报错、加载期间工具菜单、结果未确认时的草稿和列表，以及窄屏触摸整段保存的文字标签、键盘切换、模型菜单和取消附件。模拟浏览器返回时，确认前零次写入，确认后仅原目标一次，失败时仍可核对。另验删除后返回主对话保留附件清理提示。`server/conversations-client.test.ts` 核对主对话历史与普通对话路径、部分及矛盾回执、明确拒绝和附件清理提示。

`tests/ui/conversation-switch.spec.ts` 核对确认后返回时成功、附件清理待处理、结果未确认三种回执。列表操作非当前对话时，切换后提示须指明原条目。另验旧历史读取迟到、刷新失败后只重读，以及明确拒绝后手动重试。结果未确认时原确认框不能再次提交。

### 报告翻页与费用摘要

`tests/ui/report-period.spec.ts` 补充跨年周可见文字、两端完整年份、前后周期命中、详情焦点和键盘次序，检查 320 至 1440 和 767 与 768 断点。慢读期间再次按键不得重复翻页。新周成功后恢复原按钮焦点，用户已移焦时保留新位置。分别验证上一周刷新失败后翻页、新周失败后重试。保留 `round4.spec.ts` 的同月、跨月、跨年及四个 44px 控件验证。

报告和设置共用费用摘要。`tests/ui/report-usage.spec.ts` 核验回传与估算两列的金额对齐、免费与未知次数独占末行，在两种主题下验证 320 至 1440 宽度，含 767 与 768 断点和 844 × 390 横屏。报告中的配置入口需满足 44 × 44 和四角命中，核对焦点及原设置链接。

### 页面请求和导航

`tests/ui/workspace-nav.spec.ts` 在 320、390、767、768、1440px 核对打卡历史、日程切换、滚动与重选，另验统计筛选、明确链接、浏览器前进后退、菜单来源返回和断点。另查首页指令卡直达、跨两条历史的同页日期变化、同日草稿、取消后原条目及手势打断后再次进入。真实系统返回另验。

`tests/ui/settings-history.spec.ts` 在 1440px 鼠标、390px 触屏模拟和 768px 键盘操作下核对账户、日报与使用统计子标签。每次切换须只增加一条历史，后退和前进各一步恢复原地址、标签、条目键和序号。

`server/reports-list-client.test.ts` 和 `tests/ui/reports-list.spec.ts` 检查日报列表初读与追加、旧地址、读取错误、断线恢复和搜索保留。`dot-reader.spec.ts`、`dot-layout.spec.ts` 核对旧版入口及同日正式版次。均为站内合成阅读，不能证明投递或真实接收情况。

`server/report-details-client.test.ts` 和 `tests/ui/report-details.spec.ts` 验证站内日报日期、来源、版次、完整正文、同日目录和本机已读。覆盖图文版刷新、旧 HTML、错误重试和保留旧正文，仅使用合成数据。

`server/reader-day-client.test.ts` 和 `tests/ui/dot-reader.spec.ts` 使用本地合成简报检查版次、隐藏清空和返回重读。缺损条目、日程或部分响应须可重试，正文仍可阅读。个人简报不复用网页的旧快照。同一阅读器的待办回执另测编号、未完成、核对失败、清单缺项、重连只读和响应迟到。勾选、核对、正文连续断网后仍应可在原位置核对，多个待办分别反馈。切换版次后迟到的摘要不显示。日程和待办的剩余数是合计值，两组同时为空时不得报告正数。

`server/library-detail-client.test.ts` 与 `tests/ui/library-detail-reads.spec.ts` 核对详情与子项编号、重复项、缺失正文、关联、经历内容和早期精简条目。错误仍提供返回和重试，未确认前不得请求标记已读。浏览器拦截合成条目的已读请求，覆盖已有经历及两种历史版本、空白正文、缺少经历信息和仅有导入头的原文。

`server/library-list-client.test.ts` 与 `tests/ui/library-reads.spec.ts` 检查知识库列表、旧版省略页码、首屏条数、筛选与排序、部分响应、条目摘要和断线恢复。原有 `round3.spec.ts`、`stage2.spec.ts` 继续覆盖筛选、排序与返回。

`server/library-sort-client.test.ts` 与 `tests/ui/library-sort.spec.ts` 覆盖排序偏好的兼容回执、初读降级、选择不一致、连接中断和重读。保留原有失败文字、弹层返回和焦点验证。检查面板内外仅一处保存状态，手动重读保留焦点，旧列表晚到不覆盖已确认的新顺序。

`tests/ui/library-order.spec.ts` 验证知识库的当前排序、方向切换、筛选计数、逐项清除、重置及键盘焦点。弹出层和行内排序共用偏好，原组合框和筛选不减项。核对排序锁定时的可重置项，以及筛选无结果时的恢复提示和文字对比度。

`server/experience-list-client.test.ts`、`tests/ui/experience-list.spec.ts` 核对未完成复盘的旧摘要、重复编号、异常日期、部分响应、缺失字段、错误恢复与键盘继续。用替身确认重新联网仅重读列表，重试按钮消失时保留键盘位置，新建操作不受影响。

`tests/ui/activity-hours.spec.ts` 验证热图和详细数据的分栏与全宽切换、六小时选择记忆、七天共 168 个值、表头和单位、横滚固定星期列、窄屏触控与键盘焦点。列表恢复时不改变活动统计口径。

会话和设置请求按 Full 执行。`json-client.test.ts` 与 `settings-state.test.ts` 覆盖旧错误体、401/403、冲突、限流、服务不可用、离线、请求取消、正文到达时换号、二进制与事件流透传、缺字段回读及 Cloud 旧版本。`account.spec.ts` 覆盖首次身份缺损、临时故障、会话拒绝、改密未确认、跨标签页、普通设置拒绝及回读保留。与 `settings.spec.ts`、`settings-foundation.spec.ts`、`notification-receipts.spec.ts` 一起复核草稿、备份和账号切换。

底部导航及原生 App 布局由 `home-redesign.spec.ts` 覆盖 390×844、430×932、768×1024、1440×900 的明暗矩阵。逐页验证首页卡叠、空态、草稿交接、分辨率切换导航、今日行、设置首页、AI 下拉/用量、日程编辑与 TimePicker。截图仅为本轮候选，正式基线仍需独立批准。

AI 多连接属于 Full。 `server/ai-connections.test.ts` 覆盖多连接增删改、TLS 入口、HTTPS 和混合 DNS、地址更改重填密钥、账号隔离、目录及 Anthropic Messages、原始响应脱敏和旧库备份。 `server/ai-service.test.ts` 覆盖明确目标/功能覆盖/默认路由、停用阻断、五处业务的用量和导入草稿未确认前不写日程。保留 `server/ai-byok.test.ts` 的旧端点、上游取消和队列凭据变化回归。

`server/ai-authorization-lifecycle.test.ts`、`server/chatgpt-provider.test.ts` 和 `server/ai-execution-rollback.test.ts` 覆盖多次授权变化、队列重试与继续、旧回调、账号清空、目录缓存、变更登录和[降级检查](ARCHITECTURE.md#排队任务与模型授权)。涉及授权代次时，用配套版本和隔离数据另测旧版读取、旧版重新配置、再升级和失败恢复。保留原件，不把演练副本当成生产恢复点。

`tests/ui/byok.spec.ts` 每次执行（含重试、重复运行）独占随机回环端口的预览进程和临时数据库，执行真实登录与 auth/me，结束后停止进程并清理本次临时目录。启动和清理共用独立的 70 秒预算（就绪上限 60 秒），不占用用例体时限。每个临时库仅准备普通及长模型两种 BYOK 账号。BYOK 登录后的辅助 API 探测及共享请求池的模型目录拦截转发均使用 Connection: close，避免最终路由检查复用页面交互期间接近空闲超时的连接；浏览器和生产服务保持原行为。四档明暗各用独立合成账号创建和操作多连接，覆盖焦点、表单错误、开关、测试/刷新、全局默认、功能覆盖和删除后的回退。切换默认连接时会在模型目录响应前触发连接更新，检查已选择的连接和模型能保存。保留对话与首页实际 Orbit API 调用和用量检查。候选图按四档视口和主题留存，真实外部服务、计费与生产数据另行授权验收。

### 个人报告和用量设置

`tests/ui/project-routing.spec.ts` 在独立浏览器上下文打开成长时间线、个人统计与计价设置。核对标题焦点、定价链接与返回地址、共用成本展示和各自加载的样式。`tests/ui/activity-reads.spec.ts` 对照非空已保存报告列表直接打开和从报告返回时的边距、分隔、折行与溢出。构建体积另按[构建观察基线](BUNDLE-BASELINE.md#项目成长和报告)核对。

`tests/ui/pricing-feedback.spec.ts` 和定价客户端测试使用合成响应验证目标、单价、汇率、恢复默认、明确拒绝、断线、核对失败与继续核对。核对只读，不能自动重复提交。320 宽度从表单底部键盘提交后，检查未确认和拒绝提示可见且能接收焦点。用户已移至其他位置时，延迟返回的结果不抢焦点。切换设置分类后，返回时的刷新不能清除尚未看到的拒绝说明。

`server/pricing-settings-client.test.ts` 与 `tests/ui/pricing-settings.spec.ts` 检查不完整价格、重复项目、异常汇率、目录日期、目标编号、缺省模型与已有价格、草稿、分类返回和局部重读。切换定价连接验证短列表和搜索列表、重新选择、原值、放弃范围、键盘取消和回焦，以及独立汇率草稿。切回原有预设或免费模式后，隐藏的自定义单价不触发放弃确认。320 下确认框完整展示 60 字符长的连接名。确认期间目录刷新且目标移出时，关闭确认但保留原稿。320 下重试按钮聚焦时，失败原因须完整可见，未重新确认的目标不可切换或保存。只使用合成的价格表和请求，不触发外部模型调用。

`server/settings-usage-client.test.ts` 与 `tests/ui/settings-usage.spec.ts` 核对设置的月份、连接汇总、旧行、最近记录、缺失快照、切换月份、局部重试和草稿。旧版用量没有明细入口。读取不触发实际模型调用或设置变更。

`server/report-usage-client.test.ts` 和 `tests/ui/report-usage.spec.ts` 覆盖活动报告的月度用量。检查错误月份、部分响应、旧数据分组、完整统计和单独重试。其他报告区域须可读，重试后焦点留在用量标题。

`server/activity-reports-client.test.ts` 和 `tests/ui/activity-reads.spec.ts` 验证个人活动报告。覆盖偏好无效、部分响应、已保存报告的编号和范围、变更状态迟到、重叠日期但周期不同、展示日期与时刻不一致、跳日、预览筛选不符、已打开预览后核对失败又收到变更通知、跨周期预览、失败重试和恢复联网。预览请求由浏览器合成响应，不调用模型，不确认投递。`ReadFailure` 保留默认“重试”，同一页面有多种操作时可明确标注只重读或只核对。检查提示换行、明暗对比、按钮与键盘焦点。

`server/report-range.test.ts`、`tests/ui/report-range.spec.ts` 覆盖自定义区间的偏移、回拨重叠小时、旧偏移链接重试、账号与 UTC 精确起止、选择器年份边界、未改端点的毫秒、设备时区空档、无效日期和 367 日上限。

`server/orbit-v2.test.ts` 对照账号自然月与明确的绝对区间，检查周和年边界前后 1 毫秒的事项归属、保存区间的 UTC 回读、跳过和回拨的午夜、相邻切点、低年份闰日、无效日期、重复小时与旧紧凑偏移。全天事项分别用纯日期与零点验证趋势、完成率、未知完成时间、逾期、精确区间和后续安排。验证跳过的期末整日、午夜跳时、毫秒上界及保存后按原分组核对事实，检查新增事项后提示变化且原报告不变。

`server/schedule-model-client.test.ts` 与 `tests/ui/schedule-model.spec.ts` 核对旧目录返回、刷新、当前值、保存回执和读回失败。切换分类后，分别在旧回执到达前后返回，检查当前选择、拒绝提示和提交次数。处理中途离开，回来后提示不得把前一次读到的值称为当前值。重试后焦点回到原入口，等待时已移开的焦点不得被抢走。保留 `w5-closeout.spec.ts` 的日程模型选择与拒绝回退。

`server/statistics-settings-client.test.ts` 和 `tests/ui/statistics-settings.spec.ts` 检查默认筛选的读取、部分响应、取消、确认与显式重试。核对两项变化、冲突后的焦点与草稿、切换分类和报告列表失败。离线时能单独取消草稿，重连只读，键盘重试焦点留在当前分区。`tests/ui/settings-history.spec.ts` 通过设置搜索依次定位两项，检查返回时的焦点和原草稿。原有 `settings.spec.ts`、`round4.spec.ts` 的正常保存和失败恢复仍执行。

`server/weekly-preferences-client.test.ts` 和 `tests/ui/weekly.spec.ts` 检查自动周报的时间设置。核对错误响应、缺失字段、写入范围、保存中断与只读重试、返回通知分类时的过期值和回执差异。合成设置验证不触发真实发送。

### 各领域自动化与专项验收

今日行动提醒的领域回归由 `daily-action.test.ts`、`notification-scheduler.test.ts` 与 `connected-report.test.ts` 覆盖提前周期触发、账号时区、实例去重、纯读、认证隔离、冻结与旧卡回退；`notification-cards.spec.ts` 在四尺寸明暗下检查现有编辑弹窗、快照/最新往返、加载/失败/失效对象、周报日期与展开。完成操作用真实日程和周期写入，挂起较早的历史响应，验证外部撤销与最新回读优先、快照计数不变，清理前等待路由处理结束。截图为本地候选，不自动批准基线。手动可用隔离预览参数 `--notification-cards-preview` 生成真实 API 的合成卡片；禁止连接生产数据。

| 领域 | 自动/合成覆盖 | 必须另行验收 |
| --- | --- | --- |
| 账号/备份 | 认证/归属、旧备份、替换/合并/跨账号 ID、四库同步事务和故障回滚 | 生产恢复演练、真实附件/媒体可恢复性 |
| 本人日报与邮箱撤权 | `dot-submit.test.ts`、`dot-reader.test.ts`、`user-mail-service.test.ts` 覆盖同日多期、错配信封、未知投递、禁重发，连接、锁箱、检索、信封、正文片段和登出期间撤权，以及同毫秒禁用、更换账号和凭据时的并发隔离。检查三个入口的总时限、静默关闭、异步错误、迟到的锁与命令、登出失败和撤权错误优先级 | 仅合成数据和模拟邮箱，撤销后无新读取，不返回旧内容 |
| 日报邮件领取 | `report-delivery.test.ts`、`report-state.test.ts`、`report-legacy.test.ts` 覆盖旧键、正文与刊期、来源选择、自动及手动、本人明确重试、Dot 单独限制、跨账号拒绝、旧表重建与恢复 | 真正的 SMTP 接受与收件箱到达需分开验收 |
| 通知领取与展示 | `notification-delivery.test.ts`、`notification-clock.test.ts`、`notification-visibility.test.ts` 覆盖双账号、交错扫描、天气等待、改期与拒收、旧时间偏移、静默跨日和夏令时、睡过窗口、首次已读及事务回滚 | 真实邮箱收件、浏览器系统展示、Android 设备和外部回执中断恢复 |
| 非 Push 队列逐次结果 | `delivery-attempts.test.ts`、`delivery-restart.test.ts` 与 `maintenance-defects.test.ts` 覆盖领取、提交前后进程退出、退避与截止、用户重试、晚到回执、已接受后写入失败、同一投递身份及多次重开 | 真实 SMTP、生产存储故障、Push、设备展示和查看 |
| 非 Push 回执与本人操作 | `receipt-controls.test.ts`、`receipt-backup.test.ts`、`notification-delivery.test.ts` 覆盖账号隔离、并发和旧版本拒绝、暂停期间改期、退避和次数耗尽、结果不明时确认重复风险、手动结束、晚到证据、账号导出和新旧版防误弹 | 真实投递、设备回执和全站恢复核对 |
| 设置中的投递记录 | `notification-panel.test.ts`、`tests/ui/notification-receipts.spec.ts` 覆盖账号与角色变化、筛选、历史长 ID 分页、回执证据和耗尽文案、跨渠道与日期异常、重复风险确认、失联、挂起页恢复、草稿隔离和窄屏 | 批准平台视觉、实体设备切后台及重新登录、真实邮箱与系统展示 |
| Android 推送调度 | `android-delivery.test.ts` 与 `android-push.test.ts` 覆盖发送中换号、换代、关闭、改名与变更时区，恰好到期、等待期间剩余时长、单设备测试、退避和次数上限，兼容外层通知 | 服务商接受和延时、跨进程结果不明、真机触发、系统权限与实际展示 |
| Android 逐次回执 | `android-journal.test.ts`、`android-restart.test.ts` 与设备、系统查询回归。核验提交前后及最后一次补试中断、结果不明、超租约、先关账号再撤权限、格式降级、迟到接受、回执反复写错、历史损坏、旧版读取，以及快照封装、索引查询与脱敏 | 真实 SDK 时延和推送重复、设备收到、系统展示与查看。未核清的旧行不得交给降级后的调度 |
| 手机推送的投递记录 | `android-controls.test.ts` 与 `tests/ui/notification-receipts.spec.ts` 验证同账号游标、稀疏空页、失效设备、过期与结果不明、冲突决定、待补记回执、暂停前后预算、重开及迟到接受。检查渠道切换、窄屏、重复风险确认和人工结果不冒充手机观测 | 真实 FCM 到达、系统展示、点击及本地预约独立性 |
| Android 原生截止与防重 | `ReminderDeliveryPolicyTest`、debug 构建和 lint。隔离复核短 FCM 与长本地预约、同一时刻到期、构建中撤权或换绑、401/403 交错、异常存量行及恢复。重读时检查拒绝期限和已发摘要，退出后清除 | 真机锁屏、厂商闹钟、跨重启和权限竞态。系统调用返回、通知实际可见和用户点击各自验收 |
| 浏览器前台回执 | `browser-receipts.test.ts`、`tests/ui/settings.spec.ts` 覆盖并发领取、静默延后、临界响应超时、次数用尽、构造失败、丢失确认、切换登录、乱序点击和展示、旧版导出与恢复后不重弹 | 桌面浏览器与操作系统权限组合、真实系统展示及用户点击 |
| 站内卡片操作 | `connected-report.test.ts` 与 `orbit-v2.test.ts` 覆盖普通通知与主动消息、旧卡、同账号错链、错期次、禁用、重复凭证、等价触发时刻、等待中点击与已处理痕迹，失败后核对消息、日历、周期、凭证与事件状态 | 模拟增强，真实模型与定时另验 |
| 站内通知归属 | `connected-report.test.ts` 以两个合成账号、错属周期副本和历史消息核对普通及带领取的站内入队、分页、上下文、对象引用和个人导出。本人有效快照保留，历史内部指纹不出客户端 | 不读取生产数据库、个人备份或真实消息 |
| 站内通知卡片 | `in-app-views.test.ts`、`tests/ui/notification-cards.spec.ts` 覆盖消息绑定、角色、旧版与归档已读、损坏元数据、单条及批量落盘回滚、乱序、会话切换、前后台、长卡滚动及可信操作 | 人是否读完整条内容、实体设备的前后台切换 |
| 即时今日安排邮件 | `manual-delivery.test.ts` 和 `notification-visibility.test.ts` 覆盖同键并发、跨账号、邮件和日期条件变化、连接中断、两处进程退出、双库提交回滚、早期个人备份替换和清空。原普通通知与日报套件复核 SMTP 分类 | 真实收件箱、全站回滚、旧版恢复后的外部对账 |
| Orbit | 入队发送日、跨午夜/时区、确认指纹/幂等、主对话唯一/旧历史、卡片编辑、取消重试、知识实际引用/阅读、统计分母/周期去重、主动静默/过期/改期/动作及独立 worker | 真实模型修改与召回、自然提醒、账号使用质量、网页外通知/手机 |
| 日报 V2/Cloud | 完整性、时间/精确重复、输入状态、媒体许可/字节/托管、Shadow 与 production、队列幂等、账号隔离；加粗缺失/无效仅提示、无效段落安全退回普通文字、格式提示下仍发布并只入队一次 | 实际输入/检索充分性、用户内容体验、跨日运行、真实图片下架/恢复、OAuth/Work、收件箱 |
| 三来源/拓展阅读 | AIHot 200/304/缓存缺失/限流/超时/异常结构、Gmail 结构化短摘录与来源状态、40 条截断/去重/事实变化、七天过期/恢复、冻结/账号/权限/阶段竞态、旧 generation 与三格式引用 | 网页版账号实际 Gmail 正文/链接、两个真实日期 Shadow、Polymarket 新邮件、个人相关性与搜索成本对比、正式任务切换 |
| Shadow 自动资料照/代理 | Commons 精确文件/许可/署名/日期未知、大小/维度/格式/元数据上限、空与失败、回环代理配置、私网拒绝、数字 IP CONNECT、无凭据转发、账号/权限/过期/默认关闭、Shadow 图片硬闸门 | 服务器全新图片经常驻代理核验/下载/转换/托管与公共哈希读回、网页版工具刷新、单次任务保存、自然云端触发、贴题与阅读体验 |
| V3/Research | 有界评测输入与答案隔离、不可变版本/引用冻结、人工提交和确认、租约/恢复 | D08 自动建议质量、D09 人工纠正整卡、真实 Agent/Work/Shadow；源代码存在不放行自动链 |
| CalDAV | 稳定 UID、投影/归并/完成策略、锁/自动重试/恢复互斥 | 手机更新/删除/提醒、断网和 24h；协议回执不能代替真机 |
| Tools/成长 | 清单/hash、受保护跳转、生成数据校验。`tools.spec.ts` 核对响应完整、空状态、错误重试、断线重读。隔离预览另核对清单缺失与损坏时核心仍可用，恢复后能进入启用工具 | 本次浏览器实际渲染；个人统计不进入共享工程 JSON |


## 覆盖映射与测试增长

| 风险 | 服务层 | 浏览器/Smoke | 是否可以直接删减 |
| --- | --- | --- | --- |
| 账号身份、改密和恢复 | account-security、http-security、persistence | account 的真实改密、跨页签/旧响应/敏感输入 | 不可；分别保护服务安全与页面集成 |
| Cloud 共享草稿、409、账号切换 | settings-state、context、notification-preferences | settings 的真实保存/跨分类/换账号 | 不可；模型状态与 HTTP/路由集成不同 |
| 基础控件与业务页面 | ui-lint、ui-request-error | Gallery 与 account/settings | 同视口/主题不等于同风险，保留 |
| 未保存与原生弹窗 | browser-automation、composer-draft 等 | native-dialog 的实际 dialog 与自动化引导 | 不可被普通 Dialog 或状态单元测试替代 |
| 业务布局/阅读/图片 | 各领域服务 | mobile Smoke 的六业务页、搜索、图片/失败/下载 | 与设置矩阵的页面不同；调整为按领域/Release |
| 帮助生成与用户答案 | maintenance-scripts、system-assistant | /help、生成索引后的真实查询 | 同时验证原文标记、片段权限、常见问题与接口门禁 |
| 维护工具 | maintenance-scripts | 不需要新增视觉套件 | 合成数据验证选测升级、归档原文/幂等/恢复/并发保护 |

重复覆盖比例不能由题目相似或静态断言数量推断；未逐条证明时不报告百分比。新增测试优先扩展已有套件，说明保护的具体失败模式，避免为相同风险再建平行 Smoke。

测试用例、运行时断言、静态断言调用点、Smoke 检查项、检查组及截图比较数量分别统计；它们都不能替代实际耗时。Playwright 并行用例耗时之和不是整套 wall time；落盘 PNG 数也不等于截图比较次数。

## 发布与外部层级

[冻结提交与制品身份](RELEASE.md#冻结提交与制品身份)由 `server/maintenance-scripts.test.ts` 在无远端的临时库验证同版不同提交、标签缺失或错绑、锁版本、变更记录、界面版本来源与就绪响应。`scripts/orbit_operations_test.py` 验证两份包文件与冻结摘要逐一对应。合成验收后仍须分别对照实际构建、签名、安装包、界面显示和获准的运行证据。

Android 固定站点增量覆盖由 JVM 检查配置的 HTTPS 来源、外部来源与子框架限制，并运行 Gradle assemble/lint/unit。实体手机另验覆盖安装、正式账号会话、离线/证书失败后的重试及通知和组件同步。桌面弹窗回归覆盖 15 分钟边界、账号隔离、旧通知留存及确认失败重试。Web 四尺寸明暗保留高级入口、无头像重复入口、纯图标发送/保存及44px触控断言。图片证据回归覆盖三新闻分区的拒绝、精确路径/修复提示、纯校验不改稿、引用补齐后通过，以及跨条目不可借用证据。

Android 本地调试用 [Debug 与 ADB 脚本](../android/README.md#macos--linux-的-debug-与-adb)构建，核对 `.debug` 包名、精确 loopback 来源及 Release 拒绝本地 URL。JVM 单测覆盖 Web 返回值到原生动作的映射。真机单独验收 Debug 与正式包并存、ADB 转发和无线连接、系统返回逐层退出与旧网页历史回退，以及键盘弹出时记事板编辑位置和状态栏。

Android 正式本地提醒用 `android-push.test.ts` 验证设备/账号/scope/authVersion 隔离、14 天边界、移除及本地与 data-only FCM 标识一致。原生构建与测试覆盖调度策略；设备分别观察两个到达顺序、两个账号切换、断网触发、多设备完成、权限撤销和重授、重启/升级/时区、低优先与强提醒、锁屏/省电、点击定位及真实 FCM 到达。个人包以同证书的上一包核对覆盖升级条件。

Android 通知诊断扩展浏览器桥接验收，覆盖新版普通包、旧版能力检测、类别关闭、服务端不可用时的本地测试、精确/非精确、手动观察和脱敏报告。真实设备单独验证 APK 并装或覆盖、系统后台通知、锁屏、Google 网络、点击定位与切换后的旧设备解绑。

`DeliveryObservationTest.kt` 验证两类设备回调的独立性、未提交与重复点击、重开与换绑、乱序工作线程、独立采样池和单项尾随队列，以及损坏、过期和容量边界。真机分开检查本地与 FCM 先后到达、权限和类别变更、通知立刻划走、离线面板、点开旧通知及换绑后清空。系统列表只算曾观测到活动通知，锁屏和实际展示另验。

CI 始终运行完整服务、类型、UI 边界、构建、批准截图和产物隔离；不因 Quick 或本地复用降级。Linux artifact 必须属于冻结目标；Windows 通过不能替代 Linux 比较。当前 CI 与部署流程见 [RELEASE](RELEASE.md)，本次日期证据见归档。

Release runner 仅执行隔离 Web 回归，不自动 push、tag、发布、部署、发送邮件、调用真实 AI 或触发手机。Android 原生构建运行、跨项目、生产恢复、OAuth 自然刷新、长期 CalDAV、真实 SMTP/IMAP 和手机自然通知按本次影响与授权分别验收。PUBLISHED/QUEUED、health、PM2、SMTP accepted 与收件箱/系统展示不是同一结果。

发布准备可本地运行 `python3 scripts/orbit_operations_test.py`，覆盖制品 SHA、源码清单、错误身份、路径和符号链接边界，资源采样缺字段或计数重置，以及用合成目录演练停写、冷备和回滚。管理员性能面板验证授权、移动端明暗布局、请求关联、读取失败和禁用态。HTTP 安全套件覆盖 `/api/ready` 启动前和存储阻断时的 503，以及实际匹配版本才公开归档 commit。隔离启动需要匹配的合成归档标识与外部空数据目录。

## 文档与流水维护

`npm run docs:check` 检查当前 Git 文档及待提交新文档的相对链接/锚点、索引目标、版本来源、帮助输入和 hash；`--generated` 额外要求生成索引与当前输入完全一致。历史项目成长引用按 commit:path 验证，评测 JSON 稳定路径不移动。外链可用性和语义准确性仍需针对性审阅，不把静态检查当作全自动文档审计。

流水与历史版本的滚动条件、原文保护、备份和恢复只维护在 [归档 runbook](archive/README.md#滚动维护流程)。


## 分阶段业务回归

第二阶段的 `tests/ui/stage2.spec.ts` 随 app/all 范围执行，覆盖帮助滚动、视口导航菜单、搜索内容行与紧凑 Context 输入；C2追加四尺寸明暗的目录/阅读返回、日报、成长/架构、活动报告/筛选、经历与研究，以及研究证据失败/确认取消、低高度筛选。真实登录重试使用独立的回环预览进程与临时数据，避免共用测试账号登录占用同一个 IP 限流额度。显著布局重组的截图以候选保存在测试输出；`ORBIT_UI_VISUAL_CANDIDATES=1` 运行只能证明功能与候选采集，必须另行报告批准基线的比较状态，不可将其称为全部视觉比较通过。原有批准图和断言保留，最终由审阅后的显式基线流程接纳。


C3追加今日/待办四尺寸明暗、菜单键盘与嵌套编辑、真实隔离API完成失败/重试/重开/删除取消、低高度脏表单与邮箱确认失败保留；AI/记事/邮箱场景同时保留真实截图。旧待办专项 `scripts/unscheduled-browser-smoke.cjs` 使用合成HTTP，在新菜单/选择器/手机浮层几何下继续保留全部历史/编辑/状态与焦点断言。复制预览另存业务Smoke截图供主动视觉复查。

挂起列表用 `server/unscheduled-client.test.ts` 和 `tests/ui/unscheduled.spec.ts` 核对首读失败、异常响应、历史来源不匹配、修改后断线、联网重读、原筛选与编辑冲突。未修改、改回原值或采用最新内容可直接关闭。C3 嵌套编辑须在实际修改后核对取消放弃、保留草稿与确认放弃。低高度长列表末项失败后，重试入口须在视口内。上一次已核对的操作不得影响下一次错误提示。

专项脚本默认 Edge，可显式用 `ORBIT_BROWSER_CHANNEL=chromium` 在本机生成候选。保留四个尺寸的明暗、状态前后值、无固定期限改为指定时间后必须选日期、放弃草稿、重试和焦点断言。不同浏览器分别记录。


C4追加登录/注册、日历四视图/菜单/编辑、后台分区/账户与Tools中心四尺寸明暗；管理员失败回滚、危险确认取消、低高度操作与关闭、日志手动筛选及读取/清空失败保留；真实隔离登录重试与受保护目标恢复。五个工具按390/1440检查键盘、局部滚动、保存恢复、扑克JSON备份往返、动画/滑杆和用量筛选；支付宝图表使用工具目录内的 Plotly Basic，断网验证真实 SVG、资源失败时的策略/周期明细/自检与重算恢复。复用Bearer的夹具通过真实auth/me建立每个测试上下文的网页Cookie，不放宽认证或限流。


C5补充430×520、705×402时间浮层可见/键盘/返回焦点用例；真实200%缩放另用独立临时Edge配置调用tabs.setZoom(2)，以DPR和CSS视口核实缩放，CDP采集完整可见表面。该机器专项不替代正式Windows/Linux批准图或实体软键盘验收。

第三轮 B—F（2026-10-19）：TimePicker 原语及各语义入口、普通消息 GFM 安全正文、错误分支、冷启动教程填入、联合游标历史、独立邮箱路由、设置同行保存与帮助、暗色 action 色及全局搜索边框焦点进入本地验证范围。服务端覆盖孤立失败超过40条、同刻分页不漏不重、重试稳定、账号隔离与历史周报只读适配；Context API 测试同时核对完整新版本及字段指导，不调用真实模型。新截图先保存候选，不修改既有黄金图、阈值或批准策略。完整行为与严格视觉比较须分别报告；候选模式通过不代表批准图比较通过。

扩展矩阵仍走真实登录夹具；本地与 CI 均默认两个工作进程，避免同一隔离服务 IP 的认证预算被重复夹具耗尽。保持真实认证次数限制、完整用例与断言，不用放宽限流解决测试编排。


## 第三轮反馈回归

`tests/ui/round3.spec.ts` 覆盖四尺寸明暗的静态帮助收纳、统一通知组、即时筛选与失败恢复、头像经历入口、页头移除及提醒必填标记；计划结果按操作类型区分，通知/主动提醒的图标动作和 Tooltip 另有场景。`stage2.spec.ts` 的知识库回归随确认后的即时筛选合同调整，仍保留排序、阅读返回、低高度浮层及焦点断言。候选截图与严格比较分别报告，不自动批准新图。

`tests/ui/round4.spec.ts` 覆盖二级路由/侧栏/tab 同步、设置共用头像、固定返回今日、统计默认值保存失败及历史快照、分钟范围应用/取消/刷新、随机间隔俏皮话终态停止，以及架构离屏暂停、无 URL 自动推进和减少动态效果深链接。四尺寸明暗保存候选图和关键动画帧；原有设置、账户、业务详情、提醒弹窗断言随明确的新导航合同调整，批准图与阈值不变。

本轮另覆盖430×520自定义范围及嵌套时间浮层、无效范围禁用、八个独立入口固定返回；受控时钟配合模拟visibilitychange验证后台停止，等待网络刷新后核对真实请求终态。原帮助滚动断言改为页尾可达，保留底部内容验证，不再查找已移除的“返回对话”。

架构手动暂停/继续还验证当前阶段重新获得完整绘制与停留时间；离屏/后台仍保留剩余时间，避免手动继续后节点尚未绘完就跳到下一阶段。


专项主题/成长/确认回归见tests/ui/evolution.spec.ts和confirmations.spec.ts，随app/all范围运行；四尺寸明暗验证有内容的品牌/记事颜色、离散测试证据、五站终态、聚焦，以及嵌套关闭/焦点、取消零请求、失败留存、busy/重复保护和真实隔离删除。Tools使用独立浏览器存储，覆盖输入/取消、导入不覆盖及剪贴板拒绝回退。原生弹窗Smoke继续真实检查设置导航与beforeunload，已迁移日程确认改用应用内断言，不通过合成绕过替代用户保护。当前源码保留具名的站内导航原生确认及系统渠道。

`tests/ui/mobile-refinement.spec.ts`随app/all运行：四尺寸明暗验证无字图标入口、禁用与条件角标、手机分类说明和九个一级入口、同排搜索/键盘定位、七个教程的步骤与标题动作。独立用例验证原会话文字/图片草稿不被询问AI覆盖或自动发送；俏皮话覆盖完整随机袋、2–5秒独立随机停留、淡变、减动、四类终态及宽度变化时高度稳定。后台暂停复用round4真实visibilitychange回归，不调用真实模型。


`tests/ui/evolution-stage.spec.ts`随app/all运行，覆盖四尺寸明暗及2560/3759超宽屏：成长全宽、报告内容限宽及边距滚轮、默认首屏、54个数轴节点/键盘/深链、沿用快照、居中搜索与手机同排、头像菜单收口后经设置进入资料。受控时钟逐一验证完整里程碑播放和自然终态、URL/history/正文位置不变；图形验证连接标签分离、语义颜色与聚焦共存、有界交互画布、页面自然增长、清除与视图独立。成长专项迁移旧下拉断言并保留逐快照节点/边/布局、同日记录逐个选择、触控/返回/错误/空慢/长文与登录目标覆盖，不改黄金图或阈值。

成长交互追加验收：`evolution-stage.spec.ts`覆盖固定速度的实际停留、图标播放/暂停与后台保留进度，桌面空白拖动与指针锚点、画布外滚动、适应及键盘、手机显式操作/双指缩放/恢复原生滚动、左右高度解耦和统计PageFrame限宽。`project-evolution.test.ts`逐快照核对紧凑投影节点/边/坐标不变及无重叠；原54站、31快照和静态减动/历史断言保留。候选功能与原阈值黄金比较分开报告。

原生弹窗Smoke经“设置 → 账户与安全 → 个人资料”进入资料表单，明确断言头像菜单无重复资料入口；浏览器返回按实际上一设置页核对取消留稿/接受离开。导航场景先等待合成头像完成加载，保留所有脚本错误、站内确认与原生 beforeunload 断言，不将头像加载竞态当作导航确认结果。

## AI 用量与成本

应用入口的月度归档、明细、价格核对和旧版兼容见[个人报告和用量设置](#个人报告和用量设置)。

`server/ai-pricing-usage.test.ts` 在合成账号与临时数据库覆盖调用前冻结单价、改价与并发回执、双币种和汇率、缓存和推理分项、空值与免费、连接改名与删除后保留调用快照、账号删除、180 天裁剪、私有接口和 Phase D 迁移备份。`tests/ui/byok.spec.ts` 的成本账本矩阵通过隔离 BYOK 预览完成保存价格、合成上游回执、改价验证旧快照、切月、未知用量、参考汇率和个人活动报告核对，并检查定价字段可见标签、用量徽章换行、等值汇率可以直接离开设置。在四尺寸明暗主题保存候选图。候选验收与用户服务商控制台账单核对分开。

`server/ai-pricing-boundaries.test.ts` 和 `server/ai-usage-hold.test.ts` 另验定价归属、轮间改名与改价、迟到回执、三表任一写入失败、写者停写、历史完整与单侧值、跨版本来源冲突。验证旧月账时比较查询前后原始行，并对照旧版写入和新版重开。`tests/ui/byok.spec.ts` 以合成账单检查费用合并后仍按功能显示实际次数。

`server/ai-manual-scope.test.ts` 验证默认及覆盖路由、历史映射、个人套餐和后台分支、邮件轮询、手动与定时周报四种时序、卡片及两类账号恢复。冷回退另用两套代码进程交替打开同一合成副本，验证无来源文字、仅有手动错误、独立定时状态及卡片差异都会阻止降级。`tests/ui/byok.spec.ts` 另验窄屏亮色、宽屏暗色的提示与交互，同页修改默认模型、旧偏好和自动重载均不得越过手动调用限制。

`server/email-import-identity.test.ts` 验证同消息跨账号、导入暂停、停用、标记轮换、处理中判重竞争、恢复冲突和五个表转换中断点。使用合成邮件与模拟 IMAP 核对草稿归属、已读调用和重新开库。另按连接、锁、取信、解析、模型返回、补标和登出注入中断。核对超时、锁迟到、异步错误与静默关闭、旧轮询未完成时拒绝并发、已承诺结果和后续未决错误的优先级。另在同一套测试中拦截定时注册并调用导入任务，核对配置缺失、手动轮询竞争、补标失败及恢复、维护叠加断线或清理故障的任务状态、日志和草稿数。冷回退用旧、新、停轮询旧版、误启轮询旧版、新版五次独立运行对照，旧版误标试验限隔离副本。

## AI 对话可靠性回归

`tests/ui/chat-alert.spec.ts` 检查独立对话与首页内嵌对话的长错误提示，核对 320、390、430、768、1440 和短横屏的触控、实色对比、换行和关闭后的键盘焦点。

`server/ai-intent.test.ts` 区分直接拒绝知识库、仅拒绝其他来源和普通请求。`server/ai-knowledge-scope.test.ts` 通过独立的临时应用、真实队列与模拟模型，核对自动检索、显式范围、旧版标志和追问并存时本次拒绝生效。检查文章查询次数、模型输入、工具和伪造引用，保留普通聊天、记事、公开搜索入口及原偏好，下一条可重新检索。模型替身不证明公开搜索或真实供应商已执行。

server/ai-chat-reliability.test.ts 覆盖时间范围误作月日、日期冲突/跨年、普通文本与严格草稿、SDK抛出的预算错误、缺失完成/截断、一次格式恢复、工具复用、三个反馈输入、失败单显、重试执行次数、partial/继续幂等及归属、取消恢复期间迟到结果、最终持久化故障。模型目录成功但生成 Authorization 不合法作为独立场景，目录结果不能当作认证验收。测试必须先设置临时 DATA_DIR，再动态导入任何依赖数据库的模块，并核对四个存储位于临时目录；不能因导入顺序触碰仓库 data。

tests/ui/ai-chat.spec.ts 覆盖四尺寸明暗的紧凑状态、44px停止、Tooltip/焦点、鼠标拖选、键盘调整选区、复制后粘贴回输入框、实际选区样式、取消与失败单显、部分结果继续及用户消息不重复；另验证合成 ASCII Key 经密码控件粘贴/保存请求原样传递、非法内容即时提示且不覆盖旧值、明确调用模型的连接测试反馈。截图为候选，不批准黄金图或修改阈值。App 预览读取 dist，前端变化后必须先构建，Full 自动完成该顺序。画布键盘缩放测试必须等待 requestAnimationFrame 提交后的实际缩放值，再测试 Home 复位；保留放大、复位及指针锚定断言，不能以旧帧值比较。

需要真实调用时，显式运行 `node --import tsx scripts/orbit-ai-preview.ts 4293`：仅 loopback、全新临时数据库、合成测试账号，禁用邮件/后台/Push，不加载 .env、不复制生产凭据。测试者在该账号设置中连接 Provider 后才能调用真实模型；该脚本不模拟生成结果。临时目录会保留本次测试的凭据与对话，应按本机私有材料保护；进程退出不会删除用户刚配置的测试连接。真实验收记录实际模型、步骤、耗时和结果，不确认正式事项，不将 Mock/构建或目录可读当作真实模型通过。ChatGPT 真实验收按用户当前授权单独安排。

重启同一专用测试环境可加 `--resume <临时目录>`；仅接纳系统临时目录中带专用标记的 orbit-live-ai 目录，并核对合成账号。不可用此参数加载真实数据库。WorkBuddy 原生草稿能力须检查真实终态中的 structured_output；当前 SDK 传输限制见[合同](ARCHITECTURE.md#ai-对话可靠性与恢复)，有效 JSON 文本不等同原生格式已支持。


### 聊天阅读、图片拖放和今日待办组件

`tests/ui/conversation-write.spec.ts` 和 `server/conversations-client.test.ts` 覆盖新建和重命名的完整、部分、缺失和否定回执，断线与明确拒绝，首页消息保留、只读核对、同名对话辨认、初次读取期间新建被拒、离开后迟到的刷新、重复发送保护、改名期间重新打开菜单及改名后列表不可用。已确认的创建与列表读取分别验证，完整交互仍运行 Phase 3E。

`tests/ui/plan-exit.spec.ts` 验证编辑计划时的对话切换、新对话、浏览器后退与前进（包括取消）、未改原值但正在保存或等待核对、导航离开和恢复原值、重复选择相同对话和未存编辑时的清空入口。切换取消后保留计划与输入舱各自的文字，确认离开也不能隐式保存计划。移动端还须核对首次读取期间打开抽屉和逐层返回焦点。首页合成计划由 `home-commands.spec.ts` 复核编辑时取消返回及日程数量。`server/plan-revisions.test.ts` 校验改回原值、标题首尾空格和保留本地时间后改回新版，区分秒精度及重叠时段的不同偏移，核对全天计划及周期调整跨日后仍能辨认只读结束日期、不同跨度和隐藏输入。

`ai-chat.spec.ts` 在隔离 API 上验证主动提醒标题/备注单显和触发时间、Markdown 层级、普通文字和图片粘贴、上传重试、发送读取、阅读态追加图片，以及编辑落点、继续输入、图文复制顺序和重开持久性。记事覆盖手机和桌面明暗主题下的阅读编辑字号一致、双按钮、整段保存和取消清理。该文件内的用例按顺序独立执行，避免同一合成账号并发保存记事和上传图片触发 429。同一会话连续粘贴、拖放与手动重试需验证实际请求顺序及在途上传峰值为 1。整项重试使用其他合成账号，保留首轮失败记录。全套仍使用两个工作进程，保留服务端并发限制和严格重试判定。`mobile-gestures-noteboard.spec.ts` 验证短记事板至少半屏、编号和每行纯文本在切换编辑时对齐，以及设置左半屏滑动与草稿保护。`note-item.test.ts` 和 `note-images.test.ts` 覆盖百万 Unicode 字符与图片位置的持久化和备份恢复。合成账号和受控模型回复用于隔离验收，真实系统剪贴板与移动软键盘另验。

手机输入时，`evolution.spec.ts` 从记事切回指令，四个尺寸和明暗主题都应点一次生效。`ai-chat.spec.ts` 另用触屏模拟在输入中切换发送方式、切换整段保存，核对草稿、焦点和底部导航。失焦后导航恢复，键盘仍可操作模式开关。四张引导卡按实际动作验证，取消选文件不上传，切换预设要核对输入焦点、文字与引用。

`connected-report.test.ts` 验证小组件仅访问当前账号待办、凭据用途及认证版本失效。Android 构建、lint、JVM、签名升级、荣耀 MagicOS 桌面缩放和刷新分开记录。Wave 2.4 起由 desktop-retirement.test.ts 检查桌面退役边界与 Android 同步。2.5 检查桌面源码、打包入口和专属锁依赖均未回流，保留 Web 与 Android 五种同步场景。旧安装迁移见[发布流程](RELEASE.md#桌面端转用浏览器)。实体通知仍按原矩阵验收。

`notification-cards.spec.ts` 另外覆盖日程实际完成/恢复、失败重试、精确周期完成后生成下一周期、推送数量不变；四档视口明暗主题检查图标快捷导航、高级设置箭头与无分隔线、邮箱导入跳转、周期提醒列表无测试邮件入口。

### 打卡

`tests/ui/checkin-drafts.spec.ts` 核对新增与行内修改、撤销离开、明确放弃、改回空白、浏览器后退、单次切换标签仅新增一条历史、工作区与历史日期。项目或记录失效时保留文字，不提交旧版或改为自由记。

`tests/ui/assistant-checkin-picker.spec.ts` 区分助手选择器与首页指令卡，核对部分响应、日期错位、断线重读、新建取消、迟到的清单和已选项目不可用时的重新选择。覆盖取消后保留选择、项目失效及其后重新出现。只在完整结果上继续，不提交记录。

`server/checkin-project-client.test.ts` 和 `tests/ui/checkin-project-feedback.spec.ts` 覆盖项目回执、未改修订、字段顺序、错位、断线、拒绝和重复按键。测试用合成响应，重连与核对不重复发送。新增同名和修改已有项目的结果分别判断。另测同修订冲突、无效时间、连续断线，以及改回原值后保留核对入口。

`server/checkin-month-client.test.ts` 与 `tests/ui/checkin-month.spec.ts` 覆盖闰月、逐日计数、部分与错位响应、数值走势、同范围刷新失败和重连。核对单个项目的连击与选项计数，保留空月的已选项目、多选和数值为零的趋势点。月度汇总缺失时不得展示为零，切换月份或项目不能沿用原图。保留 `checkin.spec.ts` 的真实合成项目、空月、键盘和移动宽度回归。

`server/checkin-read-client.test.ts` 和 `tests/ui/checkin-reads.spec.ts` 校验打卡日期、相邻时段与账号日期交集、项目和记录形状。覆盖部分响应、闰日跨月、旧记录窗口、刷新失败后保留弹窗草稿、联网与手动重试。只重读同一查询，不自动写入。用合成回执另验连续两次操作取最新修订号。

`tests/ui/checkin-controls.spec.ts` 覆盖键盘提交项目名称错误与继续编辑、切换模板和修正标签时的独立服务反馈、跨断点星期按钮的自然顺序、选中状态、短标签和跨午夜重复时段的可访问名称与回焦。移除选项后跨帧检查键盘焦点，直接按回车添加保留的文字，无待添加文字时依次核对相邻选项与最后一项的回焦。窄屏和触控环境验证至少 44×44px 的命中范围，宽屏鼠标另核对控件高度令牌。独立表单使用合成的日清单和项目清单，已有端到端用例保留实际预览接口。真机读屏另验。

`server/checkin.test.ts` 在临时数据库覆盖计划幂等、规则快照、固定 12 小时边界与跨午夜、Home 只读、账号与图片隔离、自由与关联随手记统计及备份恢复。`tests/ui/checkin.spec.ts` 使用隔离合成账号，在 390、430、768、1440px 的明暗主题验证今日清单、随手记、统计真实滚动和归档恢复按钮，并通过真实本地 API 验证 Home 完成、撤销和原地填写。用 `--checkin-preview` 可在仅监听回环地址的隔离预览加载打卡历史夹具。

同一矩阵覆盖统计月份切换、细柱键盘操作、数值走势、单项目选项占比、空月和失败重试。服务测试覆盖未来时段排除、未完成和未达标中断、无计划日和跨月连击、不同账号筛选、同单位趋势以及时区切换和夏令时空档。

### 首页指令和引用

`tests/ui/home-exit.spec.ts` 验证多张指令卡并存、速记失败、转入的周期名称、内嵌打卡局部取消、首页重置和离开。延迟加载对话和周期表单，验证正文交接、取消与确认、等价提前天数和非法输入。覆盖 Escape 与返回焦点、改回原值、导航取消、浏览器历史确认与前进。保存成功直接返回仍由 `home-commands.spec.ts` 覆盖。

`server/home-commands.test.ts` 验证触发边界、双语关键词和权限过滤。`server/ai-chat-reliability.test.ts` 验证真实队列引用归属、请求幂等与知识库检索。`tests/ui/home-commands.spec.ts` 覆盖四尺寸明暗、弹层位置、键盘与回焦、选择与移除引用，以及既有编辑器、全站搜索、原地打卡和只填草稿。


### Phase 3E 体验与 cURL 填写

`tests/ui/phase3e.spec.ts` 验证首页整卡弧线进出叠层、首尾方向、滚轮节流与轻扫，以及历史侧栏的桌面收起、遮罩与键盘回焦。四尺寸明暗矩阵按本次请求 ID 确认真实计划队列完成后检查三段式状态与图标动作，并覆盖加号面板贴边、打卡文件输入与拍照入口、活动报告的三层表面和表格斑马纹。重试用不同标题定位本次新对话。截图进入候选输出，批准图由独立审阅流程管理。

`server/curl-provider-parser.test.ts` 覆盖 Markdown、续行、鉴权头、HTTPS 校验、端点归一化与残缺数据。`tests/ui/byok.spec.ts` 核对三类表单的密文、追加及去重、官方地址边界和取消，监控导入期间的网络请求以确认没有保存或测试。


### Phase 3F 物理叠卡与精简计划

`tests/ui/phase3e.spec.ts` 通过真实按下、移动和松手捕获首页初始态、跟手拖动、达阈值切换和短拖回弹，核对后卡缩放及 DOM 递补。另验证滚轮拦截、首尾轮转、轻扫减动和叠卡边缘展开。计划卡用真实单条流程和明暗多条夹具核对外框、行内编辑及状态，快捷菜单截图核对标题与缩进。原任务断言保持独立。cURL 单测补齐加粗链接标签、普通链接标签与行内反引号。


生产接收 HOLD 期间，`scripts/orbit_operations_test.py` 验证 CI 保留测试和制品检查且无生产交接，旧发送参数在读取密钥前被拒绝。更改工作流时另行解析 YAML 核对所有触发器和验证步骤。

维护与恢复变更使用 `server/maintenance.test.ts` 验证目录竞争、异常接管、HTTP 和后台任务排空、凭据归档恢复后的重启以及通知回执。`server/maintenance-defects.test.ts` 补充 PID 重用、未知投递的有界恢复，以及直接 Store 的内存、文件与重启检查。故障注入使用隔离目录和模拟通道。macOS、Linux 与 Windows 的本机锁及信号边界分别报告，支持平台的严格视觉门禁保持独立。
`server/store-connection.test.ts` 覆盖四库共用连接在撤回、导出和重开后的设置、绑定错误释放、独立备份副本及空写策略。
`server/store-image.test.ts` 对 `Buffer`、非零偏移子区间和 `Uint8Array` 核对输入与两个副本的双向隔离。实跑推送脱敏和恢复回执，核验返回镜像、原始字节、内存及磁盘。四库逐一连续注入三次替换失败，再提交新写并读回。

[Wave 3 合成存储实验](../experiments/wave3/STORAGE.md#服务实验复跑)独立于 Full。以 `check-images.py` 检查存储类型、逐列计数、主键别名和启动比对例外。两个候选驱动分别跑 `read-compatibility.mjs`，核对正反向阻断、源保留、边界往返及同形异值样本被拒，再跑新旧服务、故障和原始负载复算。不得传入已有数据。
`server/persistence-boundaries.test.ts` 在独立进程和合成目录中注入临时文件、文件同步、替换、父目录同步和日志清理故障，通过 SQLite 直接读取磁盘与回执，并核对实际重启后的维护状态和下一次写入。函数级 I/O 故障与 SIGKILL 分别记录。真实设备掉电及目标文件系统耐久性需要另行验收。

数据库夹具启动前配置独立 `DATA_DIR`，放在系统临时目录的专用子目录中。常规、Quick 和直接 Node 测试受真实路径门禁保护，拒绝工作区 `data/`、其别名和越界子文件。纯单元测试可不配置数据库，并且不会写运行日志和运维状态。`server/test-data-directory.test.ts` 以真实子进程验收缺失配置、默认路径、符号链接及并行隔离。

`server/admin-account.test.ts` 对真实 HTTP 删户和清空分别注入第二及第三库写入失败、提交前后进程退出、目录同步失败及文件清理中断；直接核对四库、不同账号和操作回执。所有夹具使用本地合成账号和独立临时数据目录。

## 离线健康摘要与 CI 兼容检查

`python3 scripts/operations/health-summary.py` 从标准输入接收不超过 1 MiB 的脱敏 JSON。用 `npm run test:operations` 验证。输入示例见 `scripts/orbit_operations_test.py` 中的 HealthSummaryTests 和合成样本。samples 取自 sample-linux-resources.py 的按时间升序采样，proof 由可信采集端提供版本、卷、策略及各项检查结果。备份及异机点需同代、位置不同、完成校验且不超过 30 小时，其他检查和资源间隔限 15 分钟。磁盘或内存余量低于 15%、可用文件节点为零、备份策略与当前策略不符时报警。文件节点缺测按证据不足处理。正常、告警、证据不足分别退出 0、1、2。告警优先显示，仍需查看 missing。工具不读取生产卷、不校验签名、不联网或发告警。

常规 CI 另跑 [Dot 合成协议测试](CHATGPT-WORK-CLOUD.md#dot-校验协议的隔离联调)。工作流动作按完整提交固定。升级动作运行时不改变项目 Node 版本，复核时需检查输入键、触发条件、权限、上传制品和原测试步骤，静态核对不能代替托管运行。
