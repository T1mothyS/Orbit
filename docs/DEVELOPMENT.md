# Orbit 本地开发

本页维护本地启动和开发交接入口。产品介绍见[仓库首页](../README.md)，工程资料按[文档索引](README.md)和[项目地图](../PROJECT-MAP.md)导航。源码仓库为 [T1mothyS/Orbit](https://github.com/T1mothyS/Orbit)。仓库改名不改变本地目录、npm 包名或既有部署目录，版本以 [package.json](../package.json) 为准。

## 日常分支与回收

1. 日常确认当前分支、基线和工作区（含暂存）。沿用合适的检出，需要隔离或单独整合时从已核对的 main 建短期分支。已有修改先保护，避免并行写同一检出。需要不同环境同时运行、对照冻结版本或隔离其他改动时再建工作树，记录用途和回收条件。
2. 按[测试矩阵](TEST-MATRIX.md)选择 Quick、Full 或 Release，复用同输入与环境下仍有效的结果。按[协作分级](../AGENTS.md#62-agent-协作与测试治理)安排独审。通用功能不额外创建长期验收分支。专项合同要求冻结时，工作流提交与产品分离，只整合通过验证的产品身份。
3. 合并、推送或部署前完整核对远端、分支、目标提交、所有者授权、回退提交、历史差异、隐私与 CI 开关。整合后核对本地及远端 SHA、自动验证和工作区状态，再将主检出留在 main。自动验证不授予生产部署权限。生产接收、部署和真实外发遵循[发布合同](RELEASE.md)。
4. 仅在创建或回收工作树、清理分支时按下节区分仍在使用、已整合和独立归档的成果。将验收证据和本机流水保存在临时检出之外。回收前复核引用、活动进程、锁、独有提交、未跟踪及忽略文件。依赖只在可按原锁和工具链隔离复建后回收。确认成果已整合或有可恢复的归档分支、重要本机资料已独立保全并校验、检出干净且不再使用后，按授权逐一普通移除工作树。存在疑点即保留。禁止用强制删除或批量清空替代复核。

### 本地分支与工作树收尾

- 以下清单仅用于实际回收工作树或清理分支。归档分支无需常驻工作树。
- 先核对最新主线、所有工作树、活动会话、脚本引用及待交接任务。保护 main、在用分支、暂存区和未提交改动。并行任务新增或变动的对象先排除，操作前逐条复核名称、提交和占用情况。
- 比较共同祖先以来的实际改动。结合提交可达性、等价补丁、主线历史与当前实现，区分已合并、换提交或替代实现、部分整合和确有独立成果。合并列表、提交数量或时间都不能单独证明成果是否遗漏。部分整合时写明剩余差异及证据，原因不明时保留待核。
- 获得清理授权后，先在本机记录旧名、完整提交、恢复方法和归档理由，保护独有历史及本地资料。已合入 main 且无用途的本地分支用 `git branch -d` 逐条删除。已结束的独有成果、独立验收和需保留的历史用 `git branch -m` 归入 `archive/<类别>/<主题>`，复核提交不变。普通删除拒绝时停下核查，不强删。归档不代表获准合入或发布。
- 收尾复核工作树、分支、暂存内容、恢复引用和文档入口。跨任务清理、远端分支及标签分别按授权处理，不因本地回收修改远端。

## 本地存储与归档

仅在创建或回收独立环境、大型验收与专项存储维护时执行完整盘点，核实实际占用与可用空间，说明保留理由和复核条件。普通任务只处理自己创建且可安全再生的临时资源。

- 开工前确认复用范围。需要隔离时为运行分配独立临时目录，记录负责人、提交、用途、运行编号及退出条件。不要为每次试验复制整棵检出、依赖或历史输出。日常预览只留当前实例，需要比较时加一份对照。
- 交付后核实进程、其他任务和恢复引用。保留每轮结论、关键差异、首个可复现失败、修复依据、最终回执和摘要。相同制品按摘要复用，用索引关联各次运行。旧截图、视频、原始构建和解压目录先分清独立价值，再按上节回收。失败中断也要登记，不能覆盖旧证据。
- 本机 Linux 验收优先留最近成功和待排障失败。超过三轮完整输出或一个任务超过 1 GiB 时，在交接前逐项复核。每周及发布后复查本机和远端滞留，活跃任务、未结争议和发布回退材料单列。数量和时间只触发复核。
- 低频资料复制到受限加密归档，记录原相对路径、提交、快照号、文件数和校验结果。核对目标和容量、原始摘要及引用，隔离还原验证后再删原件。索引和关键结论留本机。共享盘不可用时保留本地待办，不影响开发和业务启动。不得在仓库中写入密钥、真实数据或私有路径。
- 业务恢复点、应用内历史、发布包和测试证据分开管理。仅对有明确来源、固定范围、完整性校验和独立副本的普通恢复点滚动处理。保护迁移、重要变更、人工标记、异常、唯一恢复点及所有依赖链。轮换前验证最新点和待回收副本，挂载、清单、身份或恢复检查失败立即保留并记录。机器专用任务与恢复方法查本机运维记录。
- 收尾按相同路径范围统计实际磁盘分配量，用同卷可用字节的前后差报告净释放。注明并发写入和共享块的影响，避免把目录标称容量当成收益。

## 本地启动

要求 Node.js >=22.13.0、npm 和仓库锁文件。

### Windows（PowerShell）

首次安装：

```powershell
npm ci
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

在被忽略的 .env 中填写随机 JWT/备份密钥、首次初始化的邀请码以及需要的邮箱配置；开发使用 APP_ENV=development、APP_URL=http://localhost:5173/assistant。生产邀请码规则与账号配置见用户指南。AI Key 登录后按账号保存，服务器级旧 CODEBUDDY_API_KEY/CODEBUDDY_BASE_URL 会阻止启动。

```powershell
$env:APP_ENV = 'development'
$env:BACKGROUND_JOBS_ENABLED = 'false'
npm run dev
```

### macOS / Linux

首次安装：

```sh
npm ci
[ -f .env ] || cp .env.example .env
```

配置同一个被 Git 忽略的 `.env`，以进程级设置启动：

```sh
APP_ENV=development BACKGROUND_JOBS_ENABLED=false npm run dev
```

前端 http://localhost:5173，后端 http://localhost:3000/api/health。只测试聊天主动提醒时另设置进程级 ORBIT_PROACTIVE_ENABLED=true；账号还需在侧栏开启。BACKGROUND_JOBS_ENABLED 会启动邮件等后台任务，不要为聊天测试开启。

## 开发验证

开发入口见 [任务路由](../PROJECT-MAP.md#按任务选择入口)，按风险选择：

```powershell
npm run verify:quick -- --base <任务开始SHA>
npm run verify:full
npm run verify:release
```

普通局部修改运行 Quick；共享核心、模块完成或未知范围升级 Full；Release 增加隔离业务及原生弹窗检查，不自动发布或发信。纯说明用 `npm run docs:check`，帮助输入变化需要重建和查询回归。命令含义、浏览器安装/批准基线、跨项目和平台验证只维护在 [测试矩阵](TEST-MATRIX.md)。

UI 基础组件从 src/ui 引用；按 [Agent Change Playbook](UI-GUIDELINES.md#orbit-ui-统一迁移与-agent-change-playbook)修改。`npm run dev:ui` 提供无业务 API 的开发 Gallery，迁移进度见[前端台账](FRONTEND-DEBT.md)。

## 数据与发布

沿用 React/TypeScript/Vite/Tailwind、Express/sql.js/npm；前端使用 Orbit UI 与自有主题变量，普通 CSS 通过 PostCSS、Tailwind 和 Autoprefixer 处理。四个运行数据库及附件/媒体属于 data/，不提交或从生产回填。密码、令牌和授权码只在安全配置/账号存储，不写文档或 Git。

[发布流程](RELEASE.md)与[部署路径](DEPLOYMENT-PATHS.md)维护具体操作与回滚判据。2 GB 服务器采用本地预构建、双端哈希、停写备份、原子切换、PM2/health/页面/静态资源验收与可恢复回滚。旧 deploy.sh 和 deploy-continue.sh 安装入口已停用；发布、代码部署、Work 和发信权限分别判断。

## 文档入口

| 要找什么 | 唯一主要入口 |
| --- | --- |
| 当前阶段与下一步 | [route.md](../route.md) |
| 各版本改了什么 | [CHANGELOG.md](../CHANGELOG.md) |
| 已完成/待修复/待验收任务 | [docs/TASKS.md](TASKS.md) |
| Agent 协作与安全规则 | [AGENTS.md](../AGENTS.md) |
| 发布指令与效率原则 | [docs/RELEASE.md](RELEASE.md) |
| 部署路径与回滚判据 | [docs/DEPLOYMENT-PATHS.md](DEPLOYMENT-PATHS.md)；本机执行细节在被忽略的 DEPLOY.md |
| 初次使用与常见任务 | [快速上手](QUICK-START.md)，站内头像菜单 → 使用指南 |
| 配置、使用与常见问题 | [docs/USER-GUIDE.md](USER-GUIDE.md) |
| Android 构建与 Firebase 配置 | [android/README.md](../android/README.md) |
| 模块与跨项目边界 | [PROJECT-MAP.md](../PROJECT-MAP.md)、[架构](ARCHITECTURE.md) |
| 领域合同和历史证据 | [docs/README.md](README.md)、[docs/archive/README.md](archive/README.md) |
