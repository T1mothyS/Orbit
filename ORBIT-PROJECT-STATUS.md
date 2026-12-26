# Orbit 项目交接入口

当前进度看 [TASKS](docs/TASKS.md)，路线看 [route](route.md)，工程入口见[项目地图](PROJECT-MAP.md)，授权以[现行规则](AGENTS.md)和本机依据为准。

## 历史快照（Wave 2 至 Wave 3 交接）

以下内容仅代表各次交接时点，含当时的待办、审批要求和操作顺序，不能据此判断当前授权、候选或生产状态。

2026-12-17 · STEP 5 · [Wave 2.3 交接与估算](docs/archive/post-wave-2.3/POST-WAVE-2.3-PROJECT-HANDOFF.md) · [当时的待决策清单](docs/archive/post-wave-2.3/OPEN-DECISIONS.md)

Orbit 集中管理日程、周期事务、提醒、AI 助手和日报。[架构](docs/ARCHITECTURE.md)以 React Web、Express、四个 sql.js 库为主，Android 增加原生提醒和系统组件。按领域查 [项目地图](PROJECT-MAP.md)。

- [当前任务](docs/TASKS.md)及[总体路线](route.md)维护动态状态。Wave 0 门禁、Wave 1 分批修复、2.1 精简、2.2 UI 与 2.3 制品分别有历史证据。
- [Wave 2.4 正式结项](docs/archive/wave-2.4/WAVE-2.4-CLOSEOUT.md) 已获所有者批准 CLOSED / PASS。验收源为 0.85.19-261216.1851 · 31f85870db1378949846e72c8b5977b281ef1fc5。Run 49801682494 的工作流提交仅用于私有验收，后续文档提交也不改变冻结源。保留[上阶段证据](docs/archive/post-wave-2.3/WAVE-2.3-EVIDENCE-MANIFEST.md)和首次失败记录。
- [Wave 2 工程结项](docs/archive/wave-2/WAVE-2-INTEGRATION.md)已获所有者批准 **CLOSED / PASS**。产品主线已通过正式 CI。自动部署已禁用。既有引擎的生产迁移已完成，沿用单写，整机启动恢复和移动端实测待验。新版本仍需独立部署授权。日常协作见[分支与回收流程](docs/DEVELOPMENT.md#日常分支与回收)。
- [技术债务台账](docs/TASKS.md#技术债务台账)中 C35 已关闭 Mac Widget 与 Electron 专属退役部分，其余事项仍开放。Android 组件与共享接口保留。[Wave 2.5 结项报告](docs/archive/wave-2.5/WAVE-2.5-CLOSEOUT.md)记录所有者批准的 CLOSED / PASS 裁决。见[桌面退役与回退](docs/RELEASE.md#桌面端转用浏览器)。
- [剩余验收](docs/archive/wave-2.5/WAVE-2.5-CLOSEOUT.md#独立审查与待决事项)覆盖旧安装实迁、真机、真实服务及生产缺口。[Wave 3 生产迁移](docs/archive/post-wave-2.3/DATABASE-READINESS.md) NO-GO。本轮候选尚未部署。
- 先读[平台矩阵](docs/archive/post-wave-2.3/PLATFORM-CAPABILITY-MATRIX.md)与[测试地图](docs/archive/post-wave-2.3/TEST-ARCHITECTURE-MAP.md)。[生产准备](docs/archive/post-wave-2.3/PRODUCTION-READINESS.md)为历史快照，不能代替后续实机与收件验收。切换对话先复核 Git 身份及新授权，不能从历史通过推断生产现状。
