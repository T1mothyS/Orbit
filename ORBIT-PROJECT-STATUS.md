# Orbit 项目交接入口

2026-12-16 · STEP 5 · [Wave 2.3 交接与估算](docs/archive/post-wave-2.3/POST-WAVE-2.3-PROJECT-HANDOFF.md) · [当时的待决策清单](docs/archive/post-wave-2.3/OPEN-DECISIONS.md)

Orbit 集中管理日程、周期事务、提醒、AI 助手和日报。[架构](docs/ARCHITECTURE.md)以 React Web、Express、四个 sql.js 库为主，Electron 加载 Web，Android 增加原生提醒和系统组件。按领域查 [项目地图](PROJECT-MAP.md)。

- [当前任务](docs/TASKS.md)及[总体路线](route.md)维护动态状态。Wave 0 门禁、Wave 1 分批修复、2.1 精简、2.2 UI 与 2.3 制品分别有历史证据。整个 Wave 2 未关闭。
- [Wave 2.4 正式结项](docs/archive/wave-2.4/WAVE-2.4-CLOSEOUT.md) 已获所有者批准 CLOSED / PASS。验收源为 0.85.19-261216.1851 · 31f85870db1378949846e72c8b5977b281ef1fc5。Run 49801682494 的工作流提交仅用于私有验收，后续文档提交也不改变冻结源。保留[上阶段证据](docs/archive/post-wave-2.3/WAVE-2.3-EVIDENCE-MANIFEST.md)和首次失败记录。
- [技术债务台账](docs/TASKS.md#技术债务台账)中 C35 仅关闭 Mac Widget 部分。Android 组件、共享接口和 Electron 保留。[Wave 2.5 启动前准备](docs/archive/wave-2.4/WAVE-2.4-CLOSEOUT.md#启动前准备)已整理，尚未启动。切换会话后先复核 Git 身份和授权。
- [后续验收清单](docs/archive/wave-2.4/WAVE-2.4-CLOSEOUT.md#后续验收清单)覆盖桌面、真机、真实服务及生产缺口。生产接收端 HOLD，[Wave 3 生产迁移](docs/archive/post-wave-2.3/DATABASE-READINESS.md) NO-GO。未合并 main，未发布或部署。
- 先读[平台矩阵](docs/archive/post-wave-2.3/PLATFORM-CAPABILITY-MATRIX.md)与[测试地图](docs/archive/post-wave-2.3/TEST-ARCHITECTURE-MAP.md)。[生产准备](docs/archive/post-wave-2.3/PRODUCTION-READINESS.md)仍缺接收端、实机、SMTP 到达和真实外部证据。切换对话先复核 Git 身份及新授权，不能从历史通过推断生产现状。
