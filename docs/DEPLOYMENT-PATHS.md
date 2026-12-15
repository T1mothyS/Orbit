# 部署路径说明

本文是可以提交到仓库的部署路径总览，不包含凭据、真实生产数据、服务器连接信息或可直接运行的生产命令。实际执行前仍需检查当前源码、`AGENTS.md`、本机-only 的 `DEPLOY.md`、授权范围和生产 `.deploy` 记录。

## 先选路径

“正式”和“快速”不是两套质量标准。选择依据是线上依赖、运行环境和数据是否变化。

| 路径 | 适用条件 | 标准流程 | 何时停止并转另一条路径 |
| --- | --- | --- | --- |
| A：普通预构建升级 | 代码或样式变化；生产 `node_modules` 与目标版本依赖完全兼容；不改变 Node；兼容配置/新增表列按附加专项步骤核对 | 本地验证、构建、打包 → 上传暂存并核对 SHA-256 → 服务器备份与暂存检查 → 原子切换 → 分层验收，失败回滚 | 依赖声明/锁文件不一致、无法证明依赖可复用、Node 或不兼容运行配置变化、破坏性迁移且恢复条件不足 |
| B：依赖或环境变更升级 | 新增/升级依赖、锁文件改变、Node 变化、首次安装、运行环境重建或无法复用线上依赖 | 在兼容生产的 Linux 构建环境准备依赖并验证产物 → 独立暂存 → 服务器备份与受控切换 → 分层验收，失败回滚 | 构建环境、依赖安装或数据迁移条件未准备好时停止，不降级伪装成 A |

只有在排除根版本号差异后，`package.json` 与 `package-lock.json` 的依赖内容仍完全一致，且线上运行时与构建产物兼容时，A 才能复用线上 `node_modules`；描述或任务脚本的变化单独评估，不当作依赖变化。Windows 生成的依赖目录不能直接搬到 Linux。

路径 B 可使用 main 的 CI `orbit-linux-release` artifact 作为兼容 Linux 构建环境产物，流程和校验入口见 [发布流程](RELEASE.md#状态与幂等)。服务器只解包、校验、备份和切换；新依赖随产物进入暂存，旧依赖留在回滚代码目录。

Android 一期新增 `firebase-admin`，后端发布必须走路径 B，不能复用旧线上依赖。Firebase 服务账号文件放在 release 之外的私有目录，`ANDROID_PUSH_ENABLED` 与账号手机开关默认关闭；仅唯一 worker 在另行授权后启用。停写冷备覆盖 chat.db 的附加设备/投递表，回滚保留代码与数据库备份。APK 构建/安装、后端发布、真实 FCM 发送和 GitHub 发布分别授权；详情见 [Android 构建](../android/README.md)。

## 路径 A：普通预构建升级

项目成长另需服务端资源 `project-evolution/generated.json`；发布清单和暂存检查必须包含它，不得放入匿名静态目录。校验见 [项目成长说明](../project-evolution/README.md)。

### 准备条件

- 已明确本次代码部署授权；GitHub push、tag、Release、真实登录验收、Cloud 任务、邮件发送和收件箱验收分别授权，不因代码部署自动获得授权。
- 本地工作区、当前分支、目标 commit、版本号和依赖锁文件已核对；项目既有的 typecheck、测试和生产构建在本地完成。
- 已确认生产服务器不需要安装依赖、测试或构建。2 GB 生产机的普通升级不在服务器执行 `npm ci`、`npm test` 或 `npm run build`。
- 已准备唯一发布 ID、发布包清单、包的 SHA-256、备份位置和回滚目录；发布包排除 `.env`、`data/`、`node_modules/`、`.git/`、数据库、附件、备份和本机-only 文档。

### 步骤

1. 在本地完成类型检查、测试、生产构建和差异检查；生成不含生产配置、数据和依赖目录、但保留 `protected-tools/` 的归档包。
2. 记录归档包 SHA-256。上传到服务器临时位置后再次计算并比较哈希；只接受完全一致的包。
3. 在服务器做只读预检，确认服务、磁盘、现有 `data/`、生产配置、依赖目录和回滚空间可用；规范化比较依赖清单。
4. 完成暂存校验并停止唯一写进程后，备份生产配置和数据，保留到新版本完成验收之后；备份不下载回本地、不提交 Git。
5. 将归档包解压到独立暂存目录，检查入口文件、`dist/index.html`、静态资源和排除项；把已验证的生产配置、数据和依赖移入暂存目录。
6. 停止旧进程，将旧应用目录保留为回滚目录，再把暂存目录原子切换为应用目录。写入 `.deploy`，记录 `base_commit`、发布 ID、时间、来源和包哈希。
7. 重启进程并保存进程管理器状态。依次检查进程在线、健康接口、首页、`/today` 和实际静态 JavaScript：状态码应为 `200`，响应应是 JavaScript MIME（允许带 `charset`），内容不能是 HTML 且大小合理。
8. 保留旧目录、失败目录、日志和备份，直到人工确认本次结果；不要以“切换命令已执行”代替验收。

### 成功判据

代码部署只有在以下项目都通过后才记录为成功：包哈希一致；备份存在；`.deploy` 与目标版本一致；进程在线；健康接口正常；首页、`/today` 和实际静态资源可访问；旧目录和回滚材料仍可用。

这仍不等于登录、AI 业务、Cloud 日报、邮件发送或收件箱到达成功。它们必须按后文的独立验收边界处理。

### 回滚

如果启动失败、健康检查超时、进程不在线或静态资源验收失败：停止新进程，保留失败目录和日志；将生产配置、数据和依赖恢复到升级前的回滚目录，原子切回旧版本，重启并重新执行健康、首页和静态资源检查。确认恢复成功前不删除失败现场、回滚目录或备份。

## 路径 B：依赖或环境变更升级

### 准备条件与步骤

- 明确列出依赖、锁文件、Node、系统库、环境变量或构建工具的变化，并为每项写出兼容性、备份和回滚方案。
- 在兼容生产 Linux/Node 的构建环境安装并锁定依赖，完成 typecheck、测试、生产构建和包内容审查；不能把 Windows 的 `node_modules` 复制到 Linux。
- 仅有少量纯JavaScript包变化时，可以在独立Linux暂存目录复制已验证的旧运行时，再替换经lockfile SRI/归档哈希校验的官方包：必须证明完整锁定差异只包含这些包，依赖关系、平台条件、原生模块均不变，包无安装脚本，并逐个核对实际安装版本及Linux运行探针。原依赖保留回滚；任何条件无法证明则回到完整Linux构建路径。此方法不在生产目录安装、测试或构建。
- 对原生模块、Node ABI、系统库、内存和磁盘空间做实际验证；无法证明兼容时暂停发布或准备更合适的构建机/服务器资源。
- 生成独立归档包，按 A 的哈希、备份、暂存、原子切换和分层验收流程执行。服务器只有在资源已明确满足条件且获得专项授权时，才可采用受控的服务器安装流程；旧的服务器安装/构建脚本不是当前 2 GB 默认入口。
- 若涉及配置变化或首次安装，先在暂存环境验证启动、健康和静态资源；若涉及数据迁移，必须把迁移前备份、迁移顺序、旧代码读取能力和恢复步骤写入本次记录。

依赖或环境变更升级先用 `python3 scripts/operations/release-capacity.py <经测量的 JSON 计划>` 做只读容量检查。JSON 包含 `version: 1`、上一版的 `previousRelease` 绝对路径和 `allocations`。每个 `archive/expanded/backup/temporary/reserve` 项记录真实存在的目标 `directory`、预计 `bytes` 和 `inodes`。同设备的并存占用加总，依据有效可用块和 inode 判断。缺失、不可读或不足均拒绝。目录存在仅用于容量准备，恢复点和上一版可否启动仍需独立核验。生产 CD 需要部署专项授权，并由仓库变量控制。

### 成功判据与回滚

除 A 的代码部署判据外，还必须证明新依赖/运行时已在兼容环境验证，配置变化已生效，迁移后的数据可被目标代码读取，且升级前应用仍可用。任一项失败都保留失败环境和日志，恢复升级前的代码、配置、依赖和数据；不能只切换代码目录来回滚已发生的数据结构变化。

### 冻结制品和就绪检查

解包前从可信的同次 CI 证据传入期望 SHA-256、40 位 commit 和版本，使用 `python3 scripts/operations/verify-release-archive.py <制品> --sha256 <sha> --commit <commit> --version <version>`。默认仅接收 `production-linux-node_modules`，不自动降级。生产接收程序独立安装，后续发布前必须另行授权并先验证接收端已支持新格式。核验历史全依赖档时才显式加 `--dependency-mode complete` 并传其原始可信摘要、提交和版本。回切优先使用已核验的旧目录及配套依赖，禁止将新旧依赖混装。失败时不进入暂存。成功输出的容量估算与 CI 实际解包记录一起用于容量计划。生产切换及回滚的运行验收用 `GET /api/ready` 核对冻结身份及存储查询。存储被持久化保护阻断时返回 503。无匹配归档清单的旧运行目录返回空 commit，不能作为新制品验收。旧 `/api/health` 保持原存活合同。

### 主站自动发布与站外就绪探测

`main` 的推送须通过完整的 Linux CI 和严格 UI 截图比较。生产任务只读取同次检查上传的制品。GitHub `production` 环境仅允许 `main`，提供专用 SSH 密钥、主机公钥和独立制品签名密钥。服务器以固定命令接收签名头和精确字节数，用受信任的公钥校验。部署账号没有交互式 Shell、转发或任意 sudo 权限。受保护的服务器接收程序独立安装和更新，安装配置放在本机 runbook。

自动发布由 `ORBIT_CD_ENABLED` 控制。接收端验证文件与身份，按生产实测复算空间和 inode，使用合成数据暂存启动。停写后生成受保护的冷备，保留旧程序和运行时，将现有数据移入新目录并执行启动、静态资产和认证边界验收。切换失败时把有效数据带回旧版本。中断时依据事务日志核对现状和恢复。GitHub 继续从公网核对新发布身份。每次发布前保留容量余量与可验证的旧版本。需要释放空间时先核对保留的恢复点和运行时引用。带数据库架构变化的发布需要单独制定回滚方案。

签名接收端在上传预检前及成功发布后检查保留规则。保留当前版本与最近两套仍可用的回滚依赖。更早且有成功事务、冷备和校验收据的回滚只回收未被引用的 `node_modules`。老版本源码、依赖锁文件和数据备份继续保存，如需启动这些旧版本须重新安装依赖。受管接收目录中满 48 小时、没有其他文件和运行引用的残留上传包可以清理。清理共用部署锁，覆盖发布制品和旧依赖，应用附件、历史数据备份和日志均在范围之外。手动部署可在同一服务器用 `prune-release-files.py` 预览，核对后用 `--apply` 执行。

独立的 `Orbit P0 readiness` GitHub 工作流在 `ORBIT_P0_ENABLED` 启用后定时从站外请求 `ORBIT_HEALTH_URL` 配置的 HTTPS `/api/ready`。一次运行连续三次失败就标记失败，通过已有 GitHub Actions 通知设置投递。GitHub 可能延迟调度，收件方由 GitHub 通知设置决定。站内 P1/P2 和管理员性能面板可与站外探测独立使用。

## 数据、配置和版本记录

Daily Digest V2.5 增加 `sharp` 与 R2 S3 客户端，属于路径 B 的依赖变更。Windows 构建产物不能替代 Linux 上匹配架构的 sharp 可选二进制依赖；在兼容 Linux 环境按同一 lockfile 准备并验证解码/转换，再考虑生产切换。不得将本机 `node_modules` 直接覆盖 Linux 生产目录。

新版开关、许可文件和媒体保存方式见 [V2.5 合同](CHATGPT-WORK-CLOUD.md#daily-digest-v25隔离新版合同)。关闭新版时同时设置 `DIGEST_V2_ENABLED=false`、`DIGEST_PRODUCTION_CONTRACT=daily-digest.v1`，后续恢复旧工具/发布；不自动重发当天日报，历史 V2 仍可阅读。回滚不得删除新增表、媒体镜像或已发布 R2 对象。正式切换前要确认图片采用不受临时对象生命周期影响的持久路径并可从备份恢复；R2 模式还需验证正式媒体域名，测试 r2.dev 不是生产配置证明。共享引用下架与 CDN 清除属于后续专项验收，不作为本次中期版统一前置。

数据迁移、配置变化属于部署的附加专项步骤，不是第三种日常路径。它们必须明确：

- 迁移前备份和可恢复性；
- 新旧代码对数据的读取兼容性；
- 迁移失败时的应用级恢复方法；
- 生产配置是否变化、谁授权、哪些业务路径没有验证；
- `.deploy`、连续记录和本地 Git commit 的对应关系。

GitHub push、tag 和 Release 是版本发布记录，和服务器部署分开记录、分开授权、分开验收。

### WorkBuddy 密钥迁移的回滚顺序

从旧版首次升级到启用磁盘加密的版本前，先发布兼容读取的桥接版本，并确认公网就绪身份。桥接版本可读取旧格式和密文，更新已有密文时保留密文。正式版本将旧记录迁为密文，并增加 Home 和打卡表。启动前按发布事务停写并验证冷备；旧、新程序和本次冷备分开保留。

需回滚时把最新有效数据与配置一起带回桥接版本，避免用发布前的数据库覆盖上线后的写入。桥接版将未支持的模型偏好暂时交给原有模型选择入口。回退验证健康、登录和可用服务；需要恢复打卡或个人模型入口时，再发布修复后的正式版本。迁移及恢复步骤不得输出密钥。

### Phase 3 打卡和 Android 提醒回退

Phase 3 给日程提醒表增加默认值为关闭的 `strong` 列。旧服务可读取同一 SQLite 文件并更新旧提醒字段。Android 新 APK 的本地提醒同步需要新版服务接口，因此应在服务端稳定后单独推送安装包。

Phase 3 的自由与关联随手记都没有打卡规则修订 ID。Phase 2 `553dcc4` 保留这些行，但旧打卡页缺少渲染所需的规则，无项目随手记也会使旧版月统计报错。旧版账号备份校验会拒绝随手记、旧项目未定义的自由标签，以及未开放备注字段的项目跳过备注。凭据兼容回滚点 `0b89791` 没有打卡入口。生产切换前需准备经演练的打卡兼容回退版本，或明确接受紧急回退期间暂停打卡入口并保留最新数据库。回退时停写并保留最新冷备，待兼容版本恢复后验证随手记和备份恢复。迁移前的冷备作为独立恢复点保留。

## 受保护工具静态目录快传路径

Tools 默认纳入源码和整站发布包，随应用版本发布和回滚，不采用 Knowledge Library 的独立外挂模式。完整发布前执行 `npm run tools:check`，解包后从同一提交的构建检出执行 `npx --no-install tsx scripts/check-protected-tools.ts <解包目录>/protected-tools`，清单或任一启用工具缺失/哈希不一致时阻止发布。

静态工具快传仅为另行明确授权的例外；完整工具目录、标题、摘要及 CSP 必须先纳入源码且与输入完全一致，脚本拒绝仅存在于临时目录的文件版本。例外发布编号只用于审计，不代替应用版本和源码记录；线上主应用版本仍以原 `.deploy` 为准，工具更新单独记录来源 commit、源码版本和逐文件哈希。先在本地审阅并纳入源码，再运行：

```powershell
pwsh -NoProfile -File scripts/prepare-protected-tool-release.ps1 `
  -InputPath .\new-tool.html `
  -Slug new-tool `
  -Title "新工具" `
  -Summary "工具用途说明" `
  -CspProfile inline
```

`InputPath` 也接受含 `index.html` 的完整目录；工具存在附属资源时必须使用目录输入。脚本校验输入和源码的完整文件集合及哈希，拒绝链接/隐藏文件，生成清单、完整工具目录和 `release.json`，其中 `fileHashes` 覆盖全部发布文件。它不连接服务器、不修改生产目录。

获得明确上传授权后，把完整包上传到唯一暂存目录，核对文件集合与逐文件哈希；核对线上清单及主应用基线未变化，保留线上 Tools 备份。批量更新时在服务器从当前 Tools 复制一个独立候选目录，只替换授权工具，确认其他工具文件不变，再切换完整目录；失败恢复旧目录并保留现场。验收 `/api/tools`、两个入口、视频 Range/MIME、受保护资源和回滚材料，真实账号浏览器结果单独记录。服务器按请求读取清单和资源，因此静态工具快传不需要 PM2 重启。不得只传 HTML 而遗漏 `assets/`，也不得覆盖主应用版本元数据。

这条快速路径只适用于本人控制或已经审阅的静态工具；同域工具不是第三方插件沙箱。如果涉及 React、Express、API、认证、CSP 规则或运行时依赖，必须回到路径 A/B，重新走整站版本、预构建、备份和回滚流程。

## Daily Digest 独立 Shadow 服务

- 单独目录、系统用户、数据目录、端口、HTTPS 子域名及服务进程；禁止复用生产 `.env`、数据库、JWT 或邮件凭据。只配置专用测试 R2。
- 本地执行 `npx tsc -p tsconfig.shadow.json` 与客户端构建，打包编译后的 `server/`、关联 `src/`、`dist/`、`package.json`、`package-lock.json`。不打包本机依赖、配置、数据库或测试数据。
- 产品帮助索引由客户端构建生成于源码的 `server/.product-help.json`，另复制到 Shadow 发布包编译后的 `server/.product-help.json`；不得移入公共 `dist`。版本和原文 hash 与正式服务采用同一校验规则。
- 目标 Linux 独立目录按锁文件安装生产依赖，验证 sharp 解码与格式转换后，以 `node server/digest-shadow-server.js` 运行。安装与服务使用资源限制，不能在生产目录构建或安装。
- 独立 Nginx 站点只代理测试回环端口；单独证书，不替换原站点。语法检查后平滑 reload，前后检查原站点 health 与进程，测试账号验证登录及 OAuth/MCP。
- 回退只停用测试服务及其 Nginx 站点，保留数据与媒体恢复证据；不重启生产应用。配置、地址及部署快照只写被忽略的本机 runbook。
- HTTP、Linux sharp、R2、OAuth、Work 调用、逐条新闻配图与邮箱渲染分别验收；定向图片改进后在两个不同真实日期复核内容、图片和跨期运行。部署成功不代表 Cloud Shadow 完成。

## 固化的历史教训（通用）

- 远程脚本先使用 LF 换行，并在执行前做 shell 语法检查（例如 `bash -n`）；Windows 换行或 BOM 可能使远程入口在真正切换前失败。
- 静态文件的服务器磁盘路径与浏览器访问 URL 是两件事；必须检查实际映射，不要拿文件系统路径代替 URL 验收。
- 静态 JavaScript 的 MIME 检查允许合法的 `charset` 参数；应判断媒体类型，不要用过严的字符串相等误报失败。
- 归档包、上传文件和关键静态资源都要有哈希或内容核对；部署日志要能对应包、commit、`.deploy` 和回滚目录。
- `PM2 online`、HTTP `200`、`QUEUED` 或 SMTP accepted 只能证明各自那一层，不得写成登录成功、邮件进入收件箱或完整端到端成功。
- 旧入口若仍包含服务器安装、测试或构建步骤，只能作为历史/特殊路径参考，不能覆盖当前低内存默认流程。当前“一键部署”尚未固化为可自动化、可重复验证的统一入口。

## 验证状态与边界

| 状态 | 当前含义 |
| --- | --- |
| 已成功验证 | 本项目已有历史的本地预构建、上传核哈希、服务器备份、原子切换、进程/health/页面/静态资源验收证据；它证明该类流程曾成功，不代表当前 commit 已部署。 |
| 仅有方案 | 路径 B 的兼容 Linux 构建、依赖安装、环境重建和数据迁移原则已整理，但每次仍需按实际依赖和环境单独验证。 |
| 尚未自动化 | 一键选择路径、全自动依赖/环境变更发布，以及代码部署后自动完成登录、AI、Cloud、邮件和收件箱验收，均不视为已实现。 |

验收应分开记录：

1. 代码部署：包、哈希、备份、`.deploy`、进程、health、页面和静态资源。
2. 登录/AI：真实授权账号下的登录、核心日程/AI 对话和必要的浏览器回归。
3. Cloud 任务：运行中的 Work Prompt、服务端 contract、来源输入、媒体结果、dry-run 与正式发布状态。
4. 邮件发送：应用状态、队列状态和 SMTP accepted；这些不是收件箱到达。
5. 收件箱到达：通过 IMAP 读取实际 MIME，解析真实收件箱或对应归档文件夹；不能只查发送接口、队列、SMTP 或网页状态。

统一发布指令和效率原则见 [RELEASE](RELEASE.md)。旧 deploy.sh/deploy-continue.sh 默认拒绝安装路径，只有 --bootstrap / --server-install 的首次/明确资源例外且已获授权才运行。兼容新增表列不自动触发依赖重装，但须按下述附加迁移规则备份/验证。

本文件只说明路径和判据，不执行部署、不发送邮件、不创建或切换 Cloud 任务，也不保存任何凭据或生产数据。

## 受控运维记录与保留

`scripts/orbit-operations.py` 是运维 CLI，Python 标准库实现，不向 AI/HTTP 暴露执行入口；安装与服务修改仍需部署授权。示例配置、logrotate 和五分钟 systemd timer 位于 `scripts/operations/`，只含占位路径。实际文件名、当前路径、PM2 日志路径以及服务用户在被忽略的 DEPLOY.md 按盘点配置，不直接使用示例上线。

1. 将工具与配置放在 release 外，stateDir 同样必须在 releaseRoot 外。给应用设置 `ORBIT_OPERATIONS_DIR` 以读取 deployments/status/jobs JSON；stateDir 仅运维与应用身份可访问。主站负责共享 status/deployments，Shadow 使用自己的 job 状态目录，避免两个进程覆盖 jobs.json；不复制业务数据。启用后台任务的唯一写进程仍遵守原约束。
2. 部署前 `record --evidence <固定证据 JSON>` 写入 running，部署、保留操作共用非阻塞 operations.lock；存在 running 时跳过清理。中断的 running 必须核对实际进程/目录后人工记录 failed 或 rolled_back，不按时间猜测成功。record 输入只接受 main/shadow；配置不授予模型权限。
3. 验收完才 record success。checks 的 packageHash、backup、deploymentMetadata、process、health、homepage、today、staticAssets、rollbackMaterials、protectedTools 必须全部为 true，沿用本文件现有代码部署判据；登录/AI/Cloud/邮件验收独立。记录版本、commit、时间、恢复路径。旧目录搬移后以相同 attempt ID 更新 path 和恢复引用；未知历史仅记 unverified，不凭目录存在导入成功。
4. 成功 record 自动给出 retention dry-run。人工核对后可带 `--apply-retention` 执行；定时 `maintain --apply` 同样应用已审核配置。只执行 `maintain` 不删除任何文件。上线前保存 dry-run 清单，再启用 timer；首次导入旧目录逐个核验。

**成功旧版本：** main/shadow 各最多十个成功且可恢复旧版本，当前 resolve 后的运行路径始终排除。恢复资格包括完整 server/dist、版本匹配、依赖 hash 匹配的 Linux x64 runtime，以及仍存在的配置引用 configRef 和数据兼容恢复说明 dataRecoveryRef。配置和恢复说明只检查存在性，不读取凭据或业务数据库。失败、rolled_back、running、unverified 不占 slot；未核验目录留存，输出 RECOVERY_UNVERIFIED。清理只接受登记的 releaseRoot 直接子目录和固定前缀，拒绝符号链接、活动进程/打开文件、含数据库/数据/附件/媒体/配置的目录。进程可见性不足时保护目录。

共享 runtime 的 owning release 不可直接删除。`freeze-runtime --service main|shadow --source <已核验旧目录>` 仅打包 node_modules 到 stateDir/runtimes/<依赖 hash>.tar.gz，检查 Linux manifest 和内部链接边界，记录 archive SHA-256，并更新所有依赖该来源的恢复引用。恢复时先核 archive hash、依赖 hash 与 manifest，再在暂存目录恢复 node_modules 并跑既有运行探针；不要恢复到业务数据路径。档案不属于日志，也不被日志预算删除；无引用 runtime 暂不自动删，需以后只读核对。冷备、数据库、附件、媒体与用户文件均不在 release 清理范围。共享/活动/未核验保护可能暂时使目录总数超过十个，清单会明确原因，不能突破保护强凑数量。

**失败历史：** history API 按服务隐藏最近一次 success 之前的 failed，保留其他服务失败及后续失败。诊断层保留失败阶段与受控错误码七天，管理员 errors 查询仍可解释；过期维护只清失败诊断字段，保留最小审计元数据。人工删除且无剩余证据的旧事故不还原、不编造。

**受管日志：** application 保持现有 5 MiB × 四文件轮转。PM2、worker、部署和 diagnostics 只登记准确 active 文件名和已关闭 archive basename pattern，日志目录中的脚本/manifest/hash/recovery 证据不删除。Shadow 切换至专用 console 文件须在授权上线窗口配置 `StandardOutput=append:` / `StandardError=append:` 并受控重启；全机共享 journal 独立管理。PM2 原生 logrotate 配置参考 [官方说明](https://pm2.keymetrics.io/docs/usage/log-management/)，无需安装 PM2 插件。

五分钟维护调用固定 logrotate 配置（daily/maxsize/压缩/有限代数），再检查所有登记日志总量。超过 300 MiB 时先轮转正在写的 console 文件，按修改时间删除最老的已关闭日志至不超过 225 MiB；活跃/打开文件保留，降不到目标时记录 capacityWarning，不扩展删除范围。copytruncate 有短暂丢行窗口，关键部署结论/job 状态另有结构化记录，详见 [logrotate 文档](https://github.com/logrotate/logrotate/blob/main/logrotate.8.in)。application 仍由应用自管轮转，不同时被两个轮转器操作。运维调用同一 lock 和同一 logrotate state 文件，避免并发；不要把同一配置重复加入全机另一个 timer。

安装后验证：固定采集 status 能区分 main/shadow/worker；真实新部署 running→success 的记录与目录引用准确；dry-run 未列出活动目录/唯一依赖来源/业务文件；logrotate 继续写入且总量下降；诊断过期/容量告警可见。应用读取权限、Linux `/proc`、压缩与任务继续运行必须在生产另验，本地合成测试不能代替。


## 应用维护与数据目录锁

以现有管理员认证查询 `GET /api/admin/maintenance`。同一路径以 POST 发送 `{"action":"enter"}` 进入，或者发送 `{"action":"resume"}` 恢复。进入时观察 `ENTERING_MAINTENANCE`，完成为 `MAINTENANCE`，写入恢复完成为 `NORMAL`。状态包含在途写入数和安全失败原因。健康检查继续返回运行状态，readiness 在停写期间返回 503。

`MAINTENANCE_MODE=true` 用于维护启动。通过管理员入口建立的停写标记位于 `DATA_DIR/operations/maintenance-hold`，重启后仍生效。全站恢复使用已排空的维护态，成功后进程有序退出，由现有进程管理器重启。先核对恢复结果，再通过管理员入口恢复写入。生命周期等待实际 Promise 结算，超时进入安全态，不把超时当作排空成功。安全态不能执行备份、恢复或恢复写入。确认故障处置和数据状态后重启，再按状态处理。

发生 `ORBIT_DURABILITY_UNKNOWN` 时，从原响应取得操作 ID。恢复后先查询这笔 ID，再根据回执决定是否重试。无回执表示未知。若启动报告日志与磁盘内容不一致，保留整个目录和恢复记录，维持停写。回滚到旧二进制前须使用当前版本完成恢复并确认两份活跃日志均已清理，因为旧二进制无法解释新版代次。全站恢复旧副本只在恢复决定或回滚结果可安全查核后处理。

该协议依赖本地文件系统的文件同步、同卷原子替换和父目录同步。Linux 需在实际部署的文件系统与存储层复验；macOS 的 Node 文件同步测试覆盖进程崩溃，持久到设备缓存之外需另行验证。Windows 的 Node 路径保留文件同步和进程崩溃协议，当前不提供父目录同步保证。 [Linux fsync 手册](https://man7.org/linux/man-pages/man2/fsync.2.html) · [Apple fsync 手册](https://developer.apple.com/library/archive/documentation/System/Conceptual/ManPages_iPhoneOS/man2/fsync.2.html)

应用锁要求支持同卷硬链接的本地可写文件系统。正常关闭释放该代租约。Linux 与 macOS 在同主机身份空间内核对启动身份后才会自动接管。Linux 容器重建或跨 PID namespace 共享目录时，身份空间不同会阻止接管。Windows 支持正常取得和释放租约，异常退出后的未知持有者需要人工核对。异机未释放、旧格式、权限不足或损坏的记录也需要人工处理。先停止全部写入者，核对实际拥有者与目录归属，再保留并移出旧锁目录供取证。切换或回滚前先排空、停服并确认外部工具已停止写入。回滚后启用投递前核对没有本地回执的 `sending` 记录。
