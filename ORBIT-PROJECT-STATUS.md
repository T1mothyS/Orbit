# Orbit 项目交接入口

2026-12-16 · STEP 5 · [最终交接与估算](docs/archive/post-wave-2.3/POST-WAVE-2.3-PROJECT-HANDOFF.md) · [待决策清单](docs/archive/post-wave-2.3/OPEN-DECISIONS.md)

Orbit 集中管理日程、周期事务、提醒、AI 助手和日报。[架构](docs/ARCHITECTURE.md)以 React Web、Express、四个 sql.js 库为主，Electron 加载 Web，Android 增加原生提醒和系统组件。按领域查 [项目地图](PROJECT-MAP.md)。

- [当前任务](docs/TASKS.md)及[总体路线](route.md)维护动态状态。Wave 0 门禁、Wave 1 分批修复、2.1 精简、2.2 UI 与 2.3 制品分别有历史证据。整个 Wave 2 未关闭。
- [Wave 2.3 正式结项](docs/archive/post-wave-2.3/WAVE-2.3-CLOSEOUT.md) · [证据清单](docs/archive/post-wave-2.3/WAVE-2.3-EVIDENCE-MANIFEST.md)。唯一验证源为 0.85.18-261216.1126 / e3b55df15fba2d1bf3da06b6951e6409c3d7257c，含 Linux 运行树、移动退出身份及执行重试隔离。[main 和各工作树](docs/archive/post-wave-2.3/GIT-BASELINE-AND-WORKTREE-INVENTORY.md)未自动对齐。
- [C01–C38](docs/archive/post-wave-2.3/C01-C38-STATUS-UPDATE.md) · [跨阶段关系](docs/archive/post-wave-2.3/CROSS-WAVE-DEPENDENCY-MAP.md)。2.4 [Mac Widget](docs/archive/post-wave-2.3/WAVE-2.4-MACOS-WIDGET-PREFLIGHT.md) 和 2.5 [Electron](docs/archive/post-wave-2.3/WAVE-2.5-ELECTRON-ASSESSMENT.md)的预审为历史快照。STEP 5.1 更新 C35，已授权并实施 [Mac 组件退役](docs/archive/wave-2.4/WAVE-2.4-RETIREMENT-MANIFEST.md)，待验收及正式 CI。Electron 保留，C29 仍开放，见[后续决策](docs/archive/wave-2.4/POST-WAVE-2.4-NEXT-DECISIONS.md)。其余债务沿用原判。[Wave 3](docs/archive/post-wave-2.3/DATABASE-READINESS.md) 生产迁移 NO-GO。
- 先读[平台矩阵](docs/archive/post-wave-2.3/PLATFORM-CAPABILITY-MATRIX.md)与[测试地图](docs/archive/post-wave-2.3/TEST-ARCHITECTURE-MAP.md)。[生产准备](docs/archive/post-wave-2.3/PRODUCTION-READINESS.md)仍缺接收端、实机、SMTP 到达和真实外部证据。切换对话先复核 Git 身份及新授权，不能从历史通过推断生产现状。
