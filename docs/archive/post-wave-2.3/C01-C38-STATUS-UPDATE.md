# STEP 5 技术债务状态增量

2026-12-16 +08 · [验证源码](WAVE-2.3-CLOSEOUT.md)。以 12 月 9 日 STEP 4 的 01-technical-debt-register.md 定义和 03-consolidation-plan.md 分工为准，结合 STEP5-REVIEW-AND-ACCEPTANCE-CONTRACT.md 修正发现口径。原件留在主检出本地 consolidation-step4 / step5 日期归档。原分类按原文保留；提交号可用 git show 核实。历史修复仅表示已有实现证据，未取得逐项裁决的不追加关闭。待办表示对应后续批次尚未在本谱系实施。当前仅 C35 在做决策准备。

|编号|原分类与优先级|问题 → 目标|Wave、依赖|已见证据及下一步|
|---|---|---|---|---|
|C01| STILL_PRESENT / P0 |备份漏 vault → 完整加密快照|1B.1 / D07|3fe3101 已补，核离机双密钥|
|C02| STILL_PRESENT / P0 |恢复前未排空 → 维护停写|1B.2 / C01|5c9f319、7114660 已加固，目标机复验|
|C03| STILL_PRESENT / P0 |发布和交换边界 → 原子提交|1B.1 / C01|3fe3101、2c9ea9c，待真实断电证据|
|C04| STILL_PRESENT / P0 |删户部分成功 → 一致回执与文件补偿|1C.1 / C02|53d4eb4、8aa97ef，保留双账号故障回归|
|C05| STILL_PRESENT / P0 |聊天外键与孤儿 → 归属安全|1C.1、3 / C04|8aa97ef 限归属，历史孤儿不得自动清理，单库前复核|
|C06| STILL_PRESENT / P0 |WAL 工具漏表 → 完整快照|1B.3 / 0.3|78c08aa，继续保护原件及未知格式|
|C07| NEEDS_EXPERIMENT / P0 |提交耐久未知 → 可查回执|1B.4、3 / C02|2c9ea9c，目标盘故障与逆迁待证|
|C08| STILL_PRESENT / P1 |重复写 todo → 幂等投影|1D.1 / 0.1|29eca75，保留缺件重建测试|
|C09| STILL_PRESENT / P1 |整库导出 → 单事务域|3 / C07、10|085ec6b 独立分支实验，未合入 e3b55df，生产 NO-GO|
|C10| NEEDS_EXPERIMENT / P0 |并发写者 → 所有权与释放|1B.2、3 / C02|5c9f319 已加锁，挂载语义待验|
|C11| STILL_PRESENT / P0 |解析先于认证 → 限额前置|1A.1 / C37|e8f9e97，反代与应用分别验|
|C12| STILL_PRESENT / P0 |媒体地址与连接分离 → 逐跳绑定|1A.2 / 0.1|1be89e0、85fb059，真实外部另验|
|C13| NEEDS_EXPERIMENT / P0 |同源工具及 SVG → 隔离|1A.3–4 / C12|c407304 加固 SVG，a404195 独立分支原型，未合入 e3b55df，工具切源待批|
|C14| STILL_PRESENT / P1 |vault 残锁 → 可证明回收|1B.3 / 0.3|78c08aa，继续拒绝未知持有者|
|C15| STILL_PRESENT / P0 |周期完成越界 → 权威周期写入|1C.2 / 0.1|d098676，保留普通入口反例|
|C16| STILL_PRESENT / P1 |静默重算 → 统一优先策略|1D.2 / 0.1|cecce80，真通知待验|
|C17| STILL_PRESENT / P1 |草稿编号漂移 → 首存归一|1D.3 / 0.1|66dfbb5，保留重载编辑回归|
|C18| STILL_PRESENT / P1 |重放目标不全 → 固定有效输入|1D.3 / 0.1|66dfbb5，保留跨夜及冲突回归|
|C19| PARTIALLY_FIXED / P1 |队列模拟 HTTP → 独立命令|4.1 / C15、18|server/orbit-queue.ts 部分事务已有，抽离待办|
|C20| STILL_PRESENT / P0→P1 |发送与记录间隙 → 分层回执|1D、4.3 / C07、16|746202f 减少注册写入，notification-service.ts 外部投递仍待证|
|C21| STILL_PRESENT / P1 |任务重入 → 单任务互斥|1C.2 / 0.1|bb3df6c，保留慢任务退出验证|
|C22| STILL_PRESENT / P1 |Provider 双轨 → 单权威兼容读|4.2、5.2 / C01、19|server/ai-provider-registry.ts，旧接口退出待批|
|C23| STILL_PRESENT / P2 |Draft 重复 → 保留契约去重|4.1 / C18|server/routes/ai.ts，先固定向量|
|C24| STILL_PRESENT / P2 |静态装配与环 → 按边界消环|4.5 / C28|server/application.ts，2.3 保留 SDK，装配治理待办|
|C25| STILL_PRESENT / P2 |认证错误与日期分裂 → 一致合同|4.4 / 0.1|src/hooks/useAuth.ts，先验 401、网络和 DST|
|C26| STILL_PRESENT / P1 |TDesign/Less → Orbit token|2.2 / 0.2|5a424b5、f8e9929，2.2-F1 已结项，守视觉|
|C27| STILL_PRESENT / P2 |主题持久化与私有路由 → 显式偏好和导航|4.6 / C26|useTheme.ts、useUnsavedContext.ts，复现后再改|
|C28| STILL_PRESENT / P1 |全依赖及隐式启动器 → 独立 Linux 运行树|2.3 / C29、0.2|454037e、5fdef3d，2.3 制品与离线范围完成，生产接收端待验|
|C29| NEEDS_EXPERIMENT / P1 |覆盖版本和可达性 → 按包核实影响|1A.5、2.3 / 0.3|13095e8 定向修复，2.3 依赖身份与装配完成，公告复评保留|
|C30| STILL_PRESENT / P0 |UI 清单遗漏 → 发现与执行一致|0.1 / C37|52f50d3、a08c065、e3b55df，按 app/gallery 分组，勿沿用原遗漏分类|
|C31| STILL_PRESENT / P1 |孤立测试 → 常规门禁覆盖|0.2、2.1 / C30|963783b、2e87ffd，保留特殊套件说明|
|C32| STILL_PRESENT / P1 |平台缺图 → 严格预检|0.2 / C30|09557ee，Linux 已验，其他平台不可外推|
|C33| CHANGED / P2 |版本与交付口径 → D05|5.1 / 0.2|AGENTS.md 已有分工，发布身份统一待办|
|C34| NEEDS_EXPERIMENT / P3 |疑似死代码 → 取证后精简|2.1 / 0.2|2e87ffd 批次通过，动态入口不能类推|
|C35| CHANGED / P1 |平台去留 → 保留共享合同|2.4、2.5、5.2 / C28、D03|预审完成，两个决定独立待批，保护 Android 与 410|
|C36| CHANGED / P3 |Markdown 职责不同 → 不强并|4.5 / C24|server/daily-report-markdown.ts，维持裁决，仅评估纯规则|
|C37| CHANGED / P0 |权限不能靠扫描 → 路由反例|0、1A / C11|e8f9e97、2b11fd4，保留跨账号与权限验证|
|C38| CHANGED / P2 |固定性能承诺失真 → 同条件实测|0–5 / C09|production/compare.log 仅制品对照，不推导延迟|

C28 与 C29 的 2.3 证据同为 [Run 49743201173](https://github.com/T1mothyS/Orbit-linux-acceptance/actions/runs/49743201173)。按原包 handoff/WAVE-2.3-SCOPE.md 和 WAVE-2.3-DEPENDENCY-AUDIT.md，1150 个锁位置保持解析身份，31 处 dev 标志移除，17 项待证直接依赖保留。C29 原定义还含 overrides、Node 22 与类型主版本 20 及逐包公告可达性。未做新扫描，不宣称全面清零。已关闭的批次和待决事项见[阶段关系](CROSS-WAVE-DEPENDENCY-MAP.md)。

## 历史状态冲突与裁决顺序

- 12 月 9 日 22:55 的 0.2 首审为 C31 PASS、C32 FAIL。09557ee 修复候选模式绕过与 Gallery 缺图检查，23:09 定向复验 C32 PASS，连同 0.1 正式关闭 Wave 0。依据本地验收流水及 AGY-WAVE0-1-ACCEPTANCE.md、AGY-WAVE0-2-ACCEPTANCE.md，不能只读首审。
- Wave 1 第一梯队已验收 1D.1a/b、1D.2、1A.1/2/5、1B.3、1C.2、1D.3。step7c/WAVE1-STATUS.md 仍列后续待审。12 月 12 日 10:15 最终复验确认 B01 附件归属、B02 历史无外键兼容通过，1C.1 和 Wave 1 核心安全可靠性关闭。与 C05 历史数据清理分开。
- 后续 2.1、2.2、2.3 各自裁决见[任务进度](../../TASKS.md)。按批次签署范围认定，不把阶段结项扩展为永久消除所有底层风险。
