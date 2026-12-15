# Orbit 本地开发

本页维护本地启动和开发交接入口。产品介绍见[仓库首页](../README.md)，工程资料按[文档索引](README.md)和[项目地图](../PROJECT-MAP.md)导航。源码仓库为 [T1mothyS/Orbit](https://github.com/T1mothyS/Orbit)。仓库改名不改变本地目录、npm 包名或既有部署目录，版本以 [package.json](../package.json) 为准。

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

[发布流程](RELEASE.md)与[部署路径](DEPLOYMENT-PATHS.md)维护具体操作与回滚判据。2 GB 服务器采用本地预构建、双端哈希、停写备份、原子切换、PM2/health/页面/静态资源验收与可恢复回滚。日常升级不运行 deploy.sh 或 deploy-continue.sh 的首次安装流程；发布、代码部署、Work 和发信权限分别判断。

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
