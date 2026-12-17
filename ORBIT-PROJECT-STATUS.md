# Orbit 项目交接入口

2026-12-17 · STEP 5 · [Wave 2.3 交接与估算](docs/archive/post-wave-2.3/POST-WAVE-2.3-PROJECT-HANDOFF.md) · [当时的待决策清单](docs/archive/post-wave-2.3/OPEN-DECISIONS.md)

Orbit 集中管理日程、周期事务、提醒、AI 助手和日报。[架构](docs/ARCHITECTURE.md)以 React Web、Express、四个 sql.js 库为主，Android 增加原生提醒和系统组件。按领域查 [项目地图](PROJECT-MAP.md)。

- [当前任务](docs/TASKS.md)及[总体路线](route.md)维护动态状态。Wave 0 门禁、Wave 1 分批修复、2.1 精简、2.2 UI 与 2.3 制品分别有历史证据。整个 Wave 2 未关闭。
- [Wave 2.4 正式结项](docs/archive/wave-2.4/WAVE-2.4-CLOSEOUT.md) 已获所有者批准 CLOSED / PASS。验收源为 0.85.19-261216.1851 · 31f85870db1378949846e72c8b5977b281ef1fc5。Run 49801682494 的工作流提交仅用于私有验收，后续文档提交也不改变冻结源。保留[上阶段证据](docs/archive/post-wave-2.3/WAVE-2.3-EVIDENCE-MANIFEST.md)和首次失败记录。
- [Wave 2 收尾复评](docs/archive/wave-2/WAVE-2-TAIL.md) 仅为本地候选。自动部署已禁用。生产接收 HOLD，整合前待处理 Android 提醒清理风险与独立验收。
- [技术债务台账](docs/TASKS.md#技术债务台账)中 C35 已关闭 Mac Widget 与 Electron 专属退役部分，其余事项仍开放。Android 组件与共享接口保留。[Wave 2.5 结项报告](docs/archive/wave-2.5/WAVE-2.5-CLOSEOUT.md)记录所有者批准的 CLOSED / PASS 裁决。见[桌面退役与回退](docs/RELEASE.md#桌面端转用浏览器)。
- [剩余验收](docs/archive/wave-2.5/WAVE-2.5-CLOSEOUT.md#独立审查与待决事项)覆盖旧安装实迁、真机、真实服务及生产缺口。生产接收端 HOLD，[Wave 3 生产迁移](docs/archive/post-wave-2.3/DATABASE-READINESS.md) NO-GO。未合并 main，未发布或部署。
- 先读[平台矩阵](docs/archive/post-wave-2.3/PLATFORM-CAPABILITY-MATRIX.md)与[测试地图](docs/archive/post-wave-2.3/TEST-ARCHITECTURE-MAP.md)。[生产准备](docs/archive/post-wave-2.3/PRODUCTION-READINESS.md)仍缺接收端、实机、SMTP 到达和真实外部证据。切换对话先复核 Git 身份及新授权，不能从历史通过推断生产现状。
