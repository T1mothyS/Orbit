# Wave 3 存储边界与逆迁核对

2026-12-26 · 隔离研究。业务基线 `edd574a`，新旧数据均为合成。运行合同见[架构](../../docs/ARCHITECTURE.md#4-持久化)，进度和放行条件见[任务](../../docs/TASKS.md#wave-30-隔离实验)。本页记录需要保持的写入边界和故障反例。服务当前仍使用四库 sql.js，严禁在未排空的目录做文件级拷贝或把迁移前镜像当作新写后的回退点。

## 四个写入入口

在独立检出运行 `node --import tsx experiments/wave3/catalog.mjs`。它只用当前初始化器生成临时四库，按库输出 JSON，包含有序对象 SQL 的 SHA-256、表、显式索引、触发器及外键列。外键数组依次为约束编号、列顺序、子列、父表、父列、更新和删除动作。对照时同时核对表归属及定义，不只比较总数。历史额外对象、同名、无 rowid、虚表、生成列、序列或遗留 WAL 先停下盘点。

| 库与写者（相对 `server/`） | 表 / 显式索引 / 触发器 | 持久化和例外 |
| --- | --- | --- |
| `database/connection.ts` 及 `database/queries/` → chat | 58 / 37 / 1 | `run` 默认逐次保存。记事及知识库批量用 `runTransaction` 和 `executeWithoutSave`，在连接内提交后保存。快照重开恢复 `secure_delete`。连接负责历史迁移、凭据封装、拒绝非空 chat WAL 和恢复回执。 |
| `schedule-store.ts` → schedule | 3 / 2 / 0 | `run` 逐条保存。默认日历归属补全、初始化和账号恢复可直接多条 `db.run` 后保存。读取前的补全也可能写盘。 |
| `reminder-store.ts` → reminder | 5 / 3 / 0 | 周期、计划日、审计、提醒投递。初始化和恢复可直接写。默认值迁移有本地 SQL 事务。启动将中断的 sending 标为 failed，保留次数。 |
| `activity-store.ts` → activity | 22 / 15 / 6 | `run` 默认保存。仅指定的无触发器到期清理按变更量保存。V3 和 Research 共享连接，显式 BEGIN/COMMIT 后通知持久化。重开要重新启用外键。启动修复通知领取状态。 |

**C05 外键。** 对 `bf9cda6` 和当前初始化库实际执行 `PRAGMA foreign_key_list`。两者 chat 涉及 22 表，其中 19 张子表声明 25 条约束，另 3 张仅作父表。activity 有 11 张子表、23 条复合约束、48 个列对。另两库没有声明外键。旧合同中“22 张声明表”的计数要区分参与和声明。两个 chat 的 DDL 摘要不同，当前新增 `operation_results.state`、`input_digest` 与 `orbit_schedule_reminders.use_offsets`。不能把新建库结果外推到存量库。

| 子表 | 父表与兼容策略 |
| --- | --- |
| `messages` | `sessions`。按会话归属核对，不用会话 JOIN 过滤掉悬空行。 |
| `library_comments`、`library_entry_versions` | 同时引用 `library_entries` 与 `users`。父项存在还须同账号，不允许一方删户级联另一方的记录。 |
| `oauth_access_tokens`、`oauth_refresh_tokens`、`oauth_authorization_codes`、`oauth_authorization_requests` | `oauth_clients` 与 `users`。保留可空用户、资源、scope、撤销与令牌族关系。逆迁不复活旧授权。 |
| `daily_report_media_assets` | `daily_report_media_batches`。批次还需账号核验，恢复时同时比对媒体字节。 |
| `daily_report_media_batches`、`daily_report_cloud_activity`、`daily_report_cloud_contexts`、`daily_report_tokens`、`library_entries`、`library_preferences`、`library_publish_tokens`、`note_items`、`reminders`、`user_api_keys`、`user_mail_accounts` | `users`。逐表保留原账号键，凭据与密文归属另查。 |
| activity 的 `digest_v3_*` 八表、`digest_research_runs`、`digest_thesis_proposals`、`digest_thesis_versions` | 保持账号复合键、延迟检查、自引用、不可变触发器及循环引用。按完整事务验证，不能只对比单列 ID。 |

chat 旧路径未统一开启 FK，声明均含 ON DELETE CASCADE。先按库、表、rowid、父项与约束编号盘点，另核跨账号逻辑引用。已存在的孤儿保留原值和行身份，新增违规、孤儿消失或转属均阻断。兼容验证前禁止自动清理、关掉 activity 的 FK 或盲开全库级联。所有者批准处置前，演练中遇到未登记的异常只生成诊断并保留原件。

## 协调、提交与恢复

| 路径 | 写入边界、重启状态与回退 | 回归入口（`server/*.test.ts`） |
| --- | --- | --- |
| C10 · `runtime/{data-directory-lock,maintenance,http-writers,job-runner,stores}.ts` | `operations/data-writer` 按代次和进程身份取得目录所有权。已知安全读外的请求和后台写者纳入排空，断连后仍等处理器 Promise。快照和恢复由 `withExclusiveStorage` 串行，离线同步备份取独立租约。普通写检查准入状态和许可，启动、排空、恢复时另核租约。排空失败或检测到失锁时停止接单。显式维护才持久化 hold，临时独占与内存失败态不保证跨重启维持。重启核实旧进程与代次。 | maintenance、maintenance-defects、test-data-directory、phase4-runtime |
| C07/C09 · `persistence.ts`、`persistence-{files,journal}.ts` | 普通单库写复核暂存和正式镜像。`withPersistenceTransaction` 同步执行，嵌套按内存快照撤回，关闭作用域后拒绝延迟访问。外层先写 prepared 和独立摘要见证，逐库替换，核验整组后再持久化 committed。每次替换含文件同步、改名与父目录同步（Windows 目录同步例外）。重启根据决定、见证和全部目标撤回或保留。纯清理失败保留已提交语义并停止新写。旧格式不能证明清单完整。冲突、双恢复日志或耐久性不明均停写复核。 | persistence、persistence-journal、persistence-boundaries、persistence-crash、synchronous-transactions |
| C07 · `database/store-connection.ts`、`database/connection.ts` | `openCopy` 按输入视图的起点和长度开独立可写库。备份脱敏和写恢复回执后核对新镜像、调用方原字节和业务库。升级 sql.js 时重验首次写入的复制行为。回退前停写并保留原始归档和已核实的回执，旧版不得复用传给副本的缓冲区。 | store-image、store-connection、receipt-backup、system-backup |
| `operation-service.ts`、`routes/{ai,ai-imports}.ts` | 按账号、scope、操作 ID 和输入摘要查核。先持久化 uncommitted，再把业务结果和 committed 同批提交。不同输入 409，未查到或损坏不能据此重做。AI 计划与导入只有明确确认才写正式事项，按项保留部分成功。重启先查原 ID。 | ai-plan、orbit-plan-state、phase3-api、persistence-boundaries |
| `email-import-service.ts`、`database/email-import-claims.ts` | 每账号独立判重，草稿与判重记录同事务，已读操作在提交后。保留联合主键和原行。旧版可开库但错误地全局判重，降级须停用自动及手动轮询，详见[账号归属](../../docs/ARCHITECTURE.md#邮箱导入与账号归属)。 | email-import-identity、ai-manual-scope |
| `orbit-queue.ts`、`ai-chat-command.ts`、`ai-chat-state.ts` | 队列按账号串行。4.1 将唯一助手消息、草稿修订、引用与成功终态放进同一事务。模型调用与输入另计。重启 running → interrupted，queued 可恢复，有历史结果的旧请求不能直接重试。回退旧处理器前暂停接收并排空，核对中断项、历史回复和原确认回执，勿重发。 | orbit-command、ai-plan-durability、ai-chat-reliability、orbit、orbit-v2、ai-byok |
| `routes/{schedules,completions,reminders}.ts`、`schedule-completion-service.ts`、`reminder-calendar-sync.ts` | 日程完成、周期本体与投影、完成记录按入口进入同步事务。普通入口禁改周期投影，重启或恢复重建缺失投影。核对用户、实例、账号时区、日期与无日期。失败整批撤回，不将周期改作普通待办。 | schedule-actions、schedule-time、unscheduled-api、reminder-timing、phase5-migrations |
| `admin-account-service.ts`、`account-file-cleanup.ts` | 独占排空后先建安全快照，四库清除或删户与操作回执一同提交。文件清理在后。重试同一回执的 pending 清理，不重复删库。保留其他账号和无主数据。 | admin-account、account-security |
| `note-item-service.ts`、`note-image-service.ts`、`orbit-attachments.ts`、`orbit-profile.ts`、`checkin-photos.ts`、`experience-service.ts` | 附件字节、引用、元数据不在同一物理事务。写前核权，新增文件与引用按各入口检查，提交后复核未引用文件再清理。失败保留清单核对，不全局扫删。聊天引用来源记事不改变完成状态。 | note-item、note-images、orbit-attachments、checkin、experience |
| `ai-connection-store.ts`、`ai-connection-change.ts`、`orbit-credential-vault.ts`、`account-security.ts` | chat 持久化凭据变更阶段，按行与密文摘要核对暂存、安装和删除。旧槽只初始化缺行。系统备份拒绝依赖原文件身份的短暂存，先在原目录恢复。回退前核对[连接与密文](../../docs/ARCHITECTURE.md#ai-连接升级与回退)和撤销状态。WorkBuddy 和邮件密文保存在 chat，另核密钥依赖。 | ai-connection-lifecycle、ai-connections、ai-byok、account-security、system-backup |
| `backup-service.ts`、`system-backup-manifest.ts`、`restore-journal.ts` | v2 加密快照在排空下导出四库和四类业务文件并校验清单。Android 绑定/投递按灾备规则剔除，迁移本身须保持最新状态，二者不可混用。恢复先检查密钥依赖、暂存、保存旧件和安全快照，写决定后重启。CalDAV 保持暂停。v1 缺件不能推定清空。OSS 上传结果独立。 | system-backup、persistence-boundaries、caldav-control、caldav-lock |
| `restoreUserBackup`、`connected-backup.ts` | 解密前先暂停对应 CalDAV 同步，再核验、按需跨账号重映射和生成安全副本。merge/replace 均删该用户 Android 绑定、偏好和投递，replace 另清该用户操作回执。周期只导出任务与周期，恢复会重建提醒，不直接复制投递账本。媒体先增量写，结构与附件元数据走事务，文件失败和旧附件清理可返回 PARTIAL。按失败项与安全副本查核，不用全站旧快照覆盖其他账号。 | persistence、connected-report、digest-v3-store、digest-research |

## C20 投递账本

- 日报旧表仅在整列缺失时使用历史默认值，缺来源按 Local，缺状态按已接收。已有字段只承认精确的 `local` 或 `cloud` 和 `received`，未知值按候选处理。一次事务重建时保留已有媒体回执原文，暂存表同名或规范化后唯一键冲突即回滚并中止启动。先保留原库、核对冲突来源，禁止直接删除暂存表。账号恢复沿用有效媒体字段解析，缺键和未知值按同一原则区分。可空 `retry_requested_at` 只记录本账号明确确认的普通日报重试，导入不继承授权。降级前核对待投递的日报资格，旧程序不能执行这些检查。
- 普通通知原 ID、去重键和历史记录不改写。新增可空 `cycle_superseded_at`、`quiet_until`、`popup_due_at`。活动库打开后注册改期和静默偏好联动，正式写者须先完成全部库初始化。账号级恢复不导入改期复活资格或待发状态。只读旧版本能保留新增列，不能据此认定旧消费者会执行新的静默和弹窗检查。
- 降级前停所有写者和扫描，核对任务、账号偏好、待发与在途通知、外部回执及成套快照。若存在未核实的领取、静默延期或旧版不能表达的业务状态，保持停发，保留当前整套库并用同版或修正版继续核对。不得直接重启旧 worker、重置次数或用旧快照覆盖后续写入。
- `reminder-service.ts` 跨 reminder 领取、activity 按周期实例和通道去重入队、reminder 标为 sent。三步分开，sent 在这里仅指处理入队。重启以同一去重键核对，不能衍生第二份任务。`notification-chat.ts` 的站内消息、去重映射与队列 sent 在同一持久化事务中。
- `notification_deliveries` 增加可空的 `attempt_log`、`attempt_gate`、`attempt_deadline`、`lease_until` 及部分索引。共享队列每个边界以单行条件写保存父记录和最多 12 次历史。邮件提交前另存内容与信封指纹。重启时只对能证明未提交的领取沿用原退避与次数。已到提交边界却没有回执的记录按[未知结果规则](../../docs/ARCHITECTURE.md)处理，旧版在途邮件直接待核对。已知接受后本地写失败，当前进程先补记原结果，不重新发送。进程退出会失去未落盘的观察，仍需按未知处理。
- 新领取、提交中、退避、手动请求、结果不明、待核对及截止行在盘上均为 `suppressed`，旧程序无法直接重新领取。新程序按 `attempt_gate` 投影旧接口，已接受保持 `sent`。账号恢复不赋予任何领取资格。核对必须检查实际逐次记录与通道，不能从旧字段单独推断。不能据 sent 推定设备展示、用户查看或收件箱到达。
- Android 的 `android_push_deliveries` 在 chat 单独维护。增量为可空的 `attempt_log`、`lease_until`、`attempt_control`，以及仅覆盖有租约行的索引和 `(user_id,created_at,id)` 分页索引。发布前先保留[迁移前镜像](#chat-迁移前快照)。每次提交按账号、设备、绑定代次和尝试编号核对。普通领取仍是 `sending`。一次受限补试在库中为 `suppressed`，公开为发送中。超时或补试仍不明时停止自动发送，迟到的接受可补记原尝试。
- Android 的 `attempt_control` 绑定原目标、暂停时的次数、尝试日志与退避摘要。暂停与人工结案物理状态为 `suppressed`，恢复时沿用原 `pending` 或 `failed`。控制记录不参与重新定位。消息指纹纳入原设备目的地，旧未决尝试缺少匹配指纹时保守停发，留待核对。不能为回滚清除指纹、撤销决定或重置退避。
- 逆迁或降级前停所有写者和调度，封存各库、完整文件与回执，逐条核对在途、退避和结果不明的请求。旧版可读已接受和已抑制的行，但会把等待确认的 `failed` 或 `sending` 当作普通失败，可能突破一次补试上限。不能在旧版直接启用调度、重置次数或以旧归档覆盖后续写入。存在未决行时保留同版库，使用当前或修正版核对。
- `notification_deliveries` 可空的 `attempt_control` 保存本人操作及修订标识，`receipt_archive` 只存账号导入的展示历史。暂停和结束核对均保持物理 `suppressed`，移除暂停中的周期键不写可复活的 `cycle_superseded_at`。新导出文件不含工作器私有历史、领取权限或控制记录。已交付浏览器行导出为 `suppressed` 加 `archived_status`，新版按 `imported_browser` 投影为历史，旧版保守隐藏。回退不改写这些行，重新升级后先核对原记录。全站原库恢复仍须另查外部结果。
- 桌面弹窗的 `browser_held` 与工作器领取分开。未确认时物理 `suppressed`，新版仍按已投递、未读显示。`lease_until` 只限定下一次领取，`attempt_control.browserObservations` 最多两项，写入观察标识摘要并保留已有控制记录。兼容列 `archived_status` 仅带出原投递状态。上一版导出会剔除私有控制和租约，恢复时保留只读历史。回退期间旧程序会暂时隐藏未确认行，保留原库，重新升级后核对，不改状态、不补造已读或重放。
- 站内通知按账号同步读取 chat 的映射和原消息，观察写在 activity 的 `attempt_control.inApp`，不写聊天正文。单卡以原回执和已读值为条件更新，多卡合并到一次持久化事务，任一落盘失败整体恢复。个人备份不携带这些实时观察，仍可核对绑定后标为已读。回退保留原库和映射，旧版本沿用 `read_at`，不从旧已读推断展示或点击，不重投。故障入口见 `in-app-views.test.ts`。
- `manual-digest.ts` 把操作编号、领取与手动今日安排的次数上限 1 写入 activity，同时在 chat 的 `operation_results` 写入 `manual-digest-reservation`。后者用账号与操作编号的摘要作键，只表示已占用。两库同时提交或撤销。账号文件替换清理普通回执，保留本机这一作用域，账号清空和删除仍全部移除。若降级到未识别该标记的旧程序，暂停手动入口和账号替换，保留两库，核对操作与外部结果再继续。早于操作的全站快照无法证明之后的外部事实。
- `dot-submit.ts` 复用 `daily_reports` 与 `notification_deliveries`，无独立新表。候选、账号与刊期预留、提升及关联分别保存。`dot_daily` 自动邮件上限一次，领取前再次核对绑定和日期。中断时同时查候选、通知、去重键、关联及领取次数。未关联不表示未入队。通用自动发送避开已预留刊期。保留 Local 与 Cloud 媒体分工、OAuth 资源、scope 和撤销记录。
- `routes/notifications.ts` 允许账号所有者在明确确认后手动重试失败日报。自动发送次数上限独立于手动入口，不能用手动重试处理接收结果不明的批次。
- `digest-v2-service.ts` 与 Dot 共用 `daily-report-v2` 键，sourceId 分别为报告 ID 和日期。`daily-report-service.ts` 的普通自动邮件使用来源和正文摘要，手工另用 UUID。普通自动发送会先查 Dot 预留。反向若普通邮件已入队、尚未关联就中断，`dailyReportHasAutomaticDelivery` 的独立队列兜底仅查 v2 键，跨入口仍有缺口。回退前须联查所有键，不能只查报告关联。
- `dot-once.ts` 的旧单次占用和接受记录独立于 DATA_DIR。即使已有占用但没有接受回执也不得重发，数据库逆迁不得重建、覆盖或解除占用。账号恢复会把非 sent/suppressed 的通知抑制，跨账号还会改 ID 与去重键。全站恢复 activity 原库不执行这层转换，恢复前后须分别核对投递水位。
- 合成回归用 `notification-service`、`notification-scheduler`、`maintenance-defects`、`android-push`、`dot-submit`、`daily-report`、`daily-report-cloud-api`、`connected-report`。真实投递与设备验收另计，任何不明外部结果均先查证。

## 回切前的共同检查

停写并排空后保存**最新**数据库与同水位文件、凭据、CalDAV、操作及外部回执。四库反向生成必须落到全新暂存目录。逐表验证 SQL、rowid、值、存储类型、排序与归属，独立枚举实际文件并比对字节。只允许旧服务启动后 `activity.schema_meta` 的 `version`、`digest_v3`、`digest_research` 三个键重建物理 rowid，值不可改变。旧服务真实读写和已确认去重通过前保持原权威与维护态。出现未知对象、文件、状态差异或重启后无法核实的回执，保全全部恢复材料并停止。

## 服务实验复跑

这些入口独立于正式应用和 Full。使用 Node 22.23.2、项目锁定依赖、Python 3 的 SQLite 和单独安装且已核对来源及摘要的 `better-sqlite3@13.2.0`。在干净实验检出根目录执行，`driver_dir` 指向临时包目录，`evidence` 为本次新建的私有目录。不得传入已有数据。每次失败保留其独立日志和退出码，不把后续重跑混作首次通过。

```sh
set -eu
: "${driver_dir:?}" "${evidence:?}"
unset DATA_DIR ORBIT_BETTER_PATH ORBIT_W3_HISTORICAL ORBIT_W3_SMOKE ORBIT_W3_TIMELINE
export NODE_ENV=test
python3 -I -B experiments/wave3/check-images.py
for engine in builtin better; do
  if test "$engine" = better; then export ORBIT_BETTER_PATH="$driver_dir"; fi
  for entry in read-compatibility roundtrip service faults file-limit; do
    node --import tsx "experiments/wave3/$entry.mjs" > "$evidence/$engine-$entry.log"
  done
  ORBIT_W3_HISTORICAL=true node --import tsx experiments/wave3/service.mjs > "$evidence/$engine-history.log"
done
ORBIT_W3_SMOKE=true node --import tsx experiments/wave3/load.mjs > "$evidence/smoke.jsonl"
python3 -I -B experiments/wave3/check-load.py < "$evidence/smoke.jsonl"
python3 -I -B experiments/wave3/evaluate.py --smoke < "$evidence/smoke.jsonl" > "$evidence/smoke.json"
node --import tsx experiments/wave3/load.mjs > "$evidence/load.jsonl"
python3 -I -B experiments/wave3/evaluate.py < "$evidence/load.jsonl" > "$evidence/load.json"
```

服务子进程仅用合成账号、回环 HTTP、随机临时密钥和模拟发送。仅在该子进程用 Node 模块钩子把四个逻辑连接映射到同一原生数据库。启动后核验 WAL、FULL、外键、secure_delete、50 ms 忙等待和每 1,000 页自动检查点配置。内置驱动用自身的 `backup`，对照用 `db.backup()`。在线备份期间持有独占写入许可。实验拒绝逐库导出，没有给正式应用增加驱动选择开关。

| 入口 | 实际覆盖 | 解读限制 |
| --- | --- | --- |
| `service.mjs` | 现行合成四库，或从 Git 祖先 `87ffaf1` 生成的加密 v1 归档，经当前服务升级。两账号调用真实路由和领域服务，回读草稿确认、回执、归属和时区。核对在线副本、拆回四库后的新增写入、v2 恢复、中断撤销、安全快照另目录重开 | 业务链覆盖有数据的 48 张表。其余 40 张由另一组结构夹具填充。旧端是本检出的 sql.js 实现，完整历史制品仍要另验 |
| `move.mjs` 与 `inspect.py` | 独占源目录，生成新目录后复核并改名。独立 Python 扫描真实目录树、表结构、列存储类型、每行及文件内容。复制行完成后才安装触发器。无主媒体随其完整旧行保留 | 仅接受已列出的合成文件及历史格式。正式数据未知文件、外键及旧孤儿未盘点。临时保护触发器拒绝未经评审的级联，不等同于全部删除业务可用 |
| `read-compatibility.mjs` | 各驱动正向五次和逆向四次阻断，核对源文件不变且目标未发布。安全整数两端、Unicode 与含零字节的 BLOB 往返。伪装成精度夹具的同形异值记录另验 | 针对值的存储类型和可表示范围。无法证明业务约束、所有历史 SQLite 编码或线上制品兼容 |
| `faults.mjs` 与 `file-limit.mjs` | 故障前后强杀、迁移半成品、重复写者、清理和重开、锁竞争、限制页数、子进程 512 KiB 文件限制触发 IOERR_WRITE | 不填满主机磁盘。目标卷 ENOSPC、真实故障断电和运行中的服务切换仍待验 |
| `load.mjs` | 三档 1 千、1 万、10 万条记事，三个引擎按位置轮换，每档三轮独立进程。每轮 8 组预热、80 组串行、80 组混合，每组各含一次更新、短读和搜索。混合阶段每次两组共 6 个请求。另有 8 次预定拒绝 | 单独 HTTP 客户端计时。持读快照覆盖混合阶段，随后测检查点、在线副本、只拷主文件的负控、释放和截断。热身、拒绝、备份和核查不计入业务分位数 |

每次成功的 sql.js 更新记录两次决定、独立见证和库文件各自的写、同步、改名、父目录同步，以及两次清理和目录同步，共 20 步。原生记录提交窗口，另有两次越权删除对应的空提交。`observedBeginBusy` 只统计事务开始时显式拒绝，不能据此推断无驱动内部等待。自动检查点没有逐次观测。

`evaluate.py` 校验输入身份、顺序、时段、回执、WAL 与往返摘要。父进程、服务与独立客户端使用同一台机器的单调时钟。客户端记录六路请求发起和收齐的边界，只证明同批在途。串行与混合各自的 5 ms 事件循环监测独立于全时段 10 ms 监测。短测没有采样则留空。Linux 另存进程和系统 I/O 时间序列，只能用于同窗比对。

报告逐轮最近秩 P50/P95、三轮中位数和合并样本 P99。轮间同项高低相差超过 2 倍则列为不确定。保留达到 500 ms 或超过 100 ms 且达到同组中位数 10 倍的请求和相关观测。辅助事件组不足三条时额外保留所有超过 100 ms 的样本。同次秒级阻塞有多个观察者时合并时间段，跨阶段的心跳只计实际重叠时长。分别检查各档及跨档的候选业务停顿，热身、负控和维护动作单列。短测、单次尖峰消失或统计器通过均不构成选型批准。

### 发布实验目录前的读值检查

内嵌 NUL 的 TEXT 在 sql.js 和内置驱动中截断，对照驱动能保留。超出 JavaScript 安全整数范围的值可以按原始类型落盘，实验原生连接拒绝作为普通数值返回。离线往返保真无法保证应用读值兼容。

`inspect.py` 另对右侧目标库逐列计数。INTEGER 含物理 rowid，主键与 rowid 为别名时只计命名列一次。显式遮蔽物理标识的表不接受。先检查完整目标行，再应用旧服务启动后的三项 rowid 比对例外。TEXT 分别检查 NUL 和非法 UTF-8，BLOB 继续按字节比较。非有限 REAL 也会阻断。计数仅含表、列、原因和次数。

在正向合库和逆向拆库中，`move.mjs` 对比两侧原始值后，在同步并改名发布前拒绝以上任一风险，报 `UNSAFE_APPLICATION_READ`。保持原目录，保留暂存现场，核实原因前不重写问题值、不把暂存目录当成可用目标。只有 `service.mjs` 的精度实验显式使用 `precisionFixture: true`，还须精确匹配唯一合成样本的标识、归属、列、类型、字节、值与计数。它用于复现读值差异，不能放行真实数据。

### chat 迁移前快照

旧归档经当前 chat 初始化器升级时，`migration-backups` 可能新增 `ai-authorization-`、`ai-vault-transition-` 或 `android-delivery-` 目录。Android 投递表已存在且缺任一新增列时，先在独立副本封装遗留明文，再原子发布快照，最后升级表。没有需要封装的内容时按原字节保存。失败后只尝试移除本次创建的空目录，保留已发布的文件。只识别这三个前缀加六位 ASCII 字母或数字，目录内必须恰有一个非空、无其他硬链接的普通 `chat.db`。原样复制并核对目录树和文件摘要，不把快照当作当前业务库打开。空文件、链接、额外文件、旁路日志和未知目录都中止复制。上游布局变更后，应先核对生成器再调整此清单。

`faults.mjs` 每个驱动另跑 3 个保留和 32 个拒绝用例（原 AI 布局 23 项加 Android 12 项），与原有 15 个整库反例独立计数。历史 v1 链路应核对正迁、在线副本、逆迁、重开、恢复、恢复重开及全表双向演练共八个阶段的授权与 Android 快照。撤销阶段的两个检查点属于另一套原始安全快照，不能要求它携带被撤销的数据。完整性依据是逐个文件的相对路径、大小与摘要，不能仅比较文件总数。

## Mac 有界卷空间耗尽

单独运行。要求非 root、本机私有临时目录、至少 4 GiB 宿主余量、支持 `diskutil image` 的 macOS，沿用上述隔离对照驱动及 Node 环境。该实验会创建、挂载并弹出自己的临时镜像，不接受现有卷或数据目录。先做七字节探测，核对输出中有 `released` 再运行全程。

```sh
unset DATA_DIR
python3 -I -B experiments/wave3/bounded-volume.py --probe
ORBIT_BETTER_PATH="$driver_dir" python3 -I -B experiments/wave3/bounded-volume.py --exercise
```

三组分别创建新的 160 MiB RAW 镜像。核对挂载路径、设备、APFS、卷名、容量和非系统盘属性，写入仅限新卷上的私有匿名文件，累计写入有硬上限。APFS 报告可用空间仍约 3.8 MB 时可能已经无法分配空间。必须同时观察到写 4 KiB 和 1 字节均被拒绝、剩余报告值低于待写负载、业务操作实际报 ENOSPC 或 SQLITE_FULL。匿名文件先关闭保留块，再关闭填充文件，确认空间回收后才允许冷启。每个引擎都要核对 `checked` 和 `released`。异常保留时按本轮 `workspace` 的私有目录及随机卷名，复核镜像、设备和卷身份。身份不符或忙时不要强制卸载或递归删除。保留日志，确认只有本实验持有的资源已结束后才处理。

合成业务先预留操作号。日程标题更新成功后写入 4 MiB 事件正文与操作回执。旧库报告 ENOSPC，内置和对照报告 SQLITE_FULL。内置在事件写入调用中断，旧库和对照在该调用返回后、中间结果或事务决定阶段失败，不能由此定位到 COMMIT。对照在结果不明时封锁读写，冷启才恢复。三组均保留原日程、邻居数据和未提交回执。重试仅一次进入写回调，重放零次。每组在初始、冷启、重试后复制或逆迁及旧入口重开四个阶段均核对 88 表、外键和资产。该验证只覆盖 Mac 合成镜像，不能替代目标卷、真实制品、断电或生产演练。

## Linux 负载复核

`5ed3089` 使用 Node 22.23.2、WSL2 Linux x64。两次独立采集各含 27 组、13,824 次 HTTP 请求、4,536 次写入。全部回读一致。内置和对照的 SQLite 版本分别为 3.51.3、3.54.1，分别使用单库 WAL 和 FULL。下表为 10 万条合成记事的 P95，单位毫秒。每次采集单独取三轮各 80 条样本的 P95 中位数。

| 请求 | sql.js 四库 | 内置单库 | 对照单库 |
| --- | ---: | ---: | ---: |
| 第一次串写 | 896.850 | 8.559 | 9.421 |
| 第二次串写 | 1132.485 | 8.745 | 8.858 |
| 第一次混写 | 1720.442 | 38.118 | 40.372 |
| 第二次混写 | 1582.856 | 38.776 | 42.107 |

两次均有 1 万条档位的分轮 P95 高低相差超过两倍。首批内置串写三轮为 8.916、23.153、9.120 ms，第二轮最长请求 46.092 ms，其中 42.431 ms 与实际 COMMIT 重叠。次批内置串写未重现相同波动，但对照混写三轮为 18.815、49.714、19.373 ms，第二轮最慢五条来自五批，与提交交叠时长合占 78.17%。同批旧库混合短读及搜索的 P95 也有波动。每轮 80 条短读分别有 3、3、8 条与文件写入相交，搜索为 3、3、10 条。仅少量排队变化就可能改变第 76 顺位的结果。

两个候选均未复现早期的秒级业务尖峰。时间重叠不能区分驱动、调度、文件同步与自动检查点。两次结果均保留为不确定。服务端时序诊断已在 Mac 验证，Linux 尚待同条件复测。离线往返、备份恢复、性能观测各有独立边界，均不能代替目标卷、真实历史制品及生产切换前的独立验收。

### 可选请求时序诊断

在上述隔离负载命令上增加 `ORBIT_W3_TIMELINE=true`，用 `python3 -I -B experiments/wave3/evaluate.py --timeline` 从标准输入复算。短测还需 `ORBIT_W3_SMOKE=true` 和 `--smoke`，并将相同原始流交给 `python3 -I -B experiments/wave3/check-timing.py` 做反例校验。诊断与普通流不能混读。诊断增加采样成本，结论只允许 `timeline-only` 和 `review-required`。

同机单调时钟记录客户端开始、发送请求头前、服务端接收、写响应头、客户端拿到响应头和读完 JSON。服务端 finish 另列，可能晚于客户端拿到响应头。异步上下文将每次存储调用关联到触发写入的请求。逐组列出分段分位、端到端 P95 对应的原请求和最慢五条。不同分段的 P95 不能相加。其他写调用仅按与本请求窗口相交的部分统计，不推断因果。

Mac arm64、Node 22.23.2 的两批诊断各 27 组、13,824 个请求、4,536 次业务写入。首批 1 万条时四项 P95 波动超两倍。旧库混合短读首轮按耗时升序排列的第 76 条为 68.569 ms，其中 67.931 ms 在发头到服务接收之间，32.596 ms 与其他写相交。内置混写首轮相同顺位为 12.928 ms，自身提交占 0.089 ms。次批变为 10 万条档。旧库混写第三轮 P95 为 1,659.845 ms，发头至接收为 870.103 ms，处理为 787.728 ms，自身同步写占 458.355 ms。内置串写第三轮 P95 为 5.008 ms，自身提交占 3.306 ms。两批离散位置不同，未能归因，也未消除 Linux 疑点。
