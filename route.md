# Orbit 路线图

- Status: ROADMAP / LIVING
- 核对日期：2026-10-18，STEP 5 增量核对于 2026-12-17；版本来源为 [package.json](package.json)。
- 职责：阶段目标、顺序和范围。实际完成状态只维护在 [任务清单](docs/TASKS.md)，每次版本成果在 [更新日志](CHANGELOG.md)。
- 本文件不证明生产部署、真实 AI、Work 运行或邮件到达，也不授予后续执行权限。

## STEP 5 架构收敛路线（2026-12-17）

0 冻结合同和测试发现 → 1 安全、持久化与可靠性 → 2.1 机械减债、2.2 UI 收敛、2.3 Linux 运行制品。[2.4 Mac Widget 退役](docs/archive/wave-2.4/WAVE-2.4-CLOSEOUT.md) 已结项（CLOSED / PASS）。[2.5 退出 Electron](docs/archive/wave-2.5/WAVE-2.5-CLOSEOUT.md) 已结项（CLOSED / PASS），仅限 Electron 专属退役。保留 Web 和 Android。[Wave 2 工程范围](docs/archive/wave-2/WAVE-2-INTEGRATION.md)已由所有者批准 CLOSED / PASS。已完成同引擎迁移，生产数据库引擎切换 NO-GO。3.0 限隔离实验，3.1 单库切换须重新审议，3.2 需经过回退观察期。4 收敛命令、配置、通知、客户端与装配，5 统一版本政策、兼容退出和最终验收。实际进度见 [任务清单](docs/TASKS.md)，依赖见[阶段快照](docs/archive/post-wave-2.3/CROSS-WAVE-DEPENDENCY-MAP.md)。后文产品路线沿用各自时点。

目标为家庭 PVE 承载业务，阿里云仅转发。当前仅限家庭恢复与隔离验证。先验证可用性及内外网连通，再演练迁移和数据核对，验证切换、回退并通过观察期验收后才停云端业务。与数据库引擎更换分开审批。

## 当前阶段

2026-10-17 起优先推进 Orbit 前端统一重构：基线/地图 → Design System 与 Gallery（A）→ 账号安全和账户真实页面（B）→ Settings V3、移动及相关 Shell（C）→ 回归/文档/同 SHA 发布。之后按 Shell/Assistant → Reminder/今日 → Library/经历 → 日报/Research/统计 → Calendar → Admin/登录/Tools 外壳顺序继续统一，迁移一块即删除旧实现，不长期双轨。范围、状态及退出条件见 [任务清单](docs/TASKS.md#orbit-ui-统一重构进行中)和 [迁移台账](docs/FRONTEND-DEBT.md)。常规工程批次可连续推进，人工视觉集中在 A/B/C。

主站与日报共用认证、时间、持久化和备份，修改共享部分须共同回归。既有 P0–P7 功能和真实账号/设备待验项目继续按任务清单保留，不因视觉迁移改变 Provider、后台日报、数据和正式确认合同。

## 后续产品能力候选（本轮不实施）

| 顺序 | 目标 | 结束条件与范围 |
| --- | --- | --- |
| 1 | 查询、修改和提醒可靠性 | 用真实失败样本验证日期/时区、目标对象、确认后执行、主对话归属、一次触发、免打扰和改期保护；聊天入库与手机送达分开验收。 |
| 2 | Context Resolver 与统一动作 | 有界、可追溯的 ContextRef，当前数据库事实优先；跨实体 Proposal/ActionRun 仍显式确认，不能因统一入口绕过所有权。 |
| 3 | 可审核长期记忆与关系 | 偏好/事实候选可审阅、修改、撤回；旧对话不能自动覆盖当前安排。不先引入向量数据库。 |
| 4 | 个人每日复盘与知识草稿 | 决定和完成情况可回溯；知识草稿沿已有本地加工、校验和发布合同，不自动沉淀为权威知识。 |
| 5 | Universal Inbox | 统一文字、图片、文件、语音、URL 的输入与草稿；按实际场景逐步实现。 |
| 6 | 新实体 | 有使用需求后再增加 Person、Interaction、Project、Expense；不提前建复杂模型。 |

原升级计划的 Phase 0–8 完成对照见 [任务清单](docs/TASKS.md#主站能力)。2026-10-01 前详细计划保留在 [历史路线图](docs/archive/plans/ROADMAP-20261001.md)，不作为当前待办列表。

## 日报继续独立推进

| 顺序 | 任务卡 | 下一成果 |
| --- | --- | --- |
| 1 | D02 / D03 / D04 | 真实输入与来源召回、内容可用性、贴题配图及持久媒体；自然运行、投递去重、收件箱与恢复分别记证。中期上线不表示终极目标完成。 |
| 2 | D07 / D08 / D09 / D10 | 人工核验数据、保守双轴建议、精确引用、人工纠正/拆回/恢复和真实 Shadow；优先避免错误合并，D08 建议不得自动应用。 |
| 3 | D11 / D12 | 官方宏观/财报的 Exact/Window、时区/DST、延期/取消、实际/前值/修订/预期及检查流程。缺值不填零。 |
| 4 | D13 | 接通真实 Agent/Work 身份、领取及结果回传；Research → Proposal → 用户确认 → Thesis。 |
| 5 | D14 / D15 | Radar 先安静观察；Flash 满足订阅、核实、实质变化、冷却和上限后才按独立授权通知。 |

D01–D15 的逐卡状态及结束条件见 [任务清单](docs/TASKS.md#日报任务)。七类故障回归、七个真实日期和 tmp 七天到期是不同指标；不把凑满七天设为所有本地改进或中期发布的前置。

## 暂不实施

- CRDT、多人实时协作、本地正文与服务器双向同步、手机双向编辑。
- 无真实规模/质量证据时引入 Embedding、RAG、图数据库或第二个搜索服务/自动付费切换。
- NoteBoard/日报自动写入正式知识库、自动覆盖已有知识、自动应用事件匹配建议。
- 一次性重写后端、合并两套周期模型或清洗全部历史数据。

领域接口以 [架构](docs/ARCHITECTURE.md)、[Cloud 合同](docs/CHATGPT-WORK-CLOUD.md)、[V3 合同](docs/DAILY-DIGEST-V3-CORE-CONTRACT.md)为准；部署按 [发布流程](docs/RELEASE.md)与 [部署路径](docs/DEPLOYMENT-PATHS.md)。
