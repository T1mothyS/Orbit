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
| C07/C09 · `persistence.ts`、`persistence-files.ts` | 普通单库写从已提交镜像恢复。`withPersistenceTransaction` 为同步边界，嵌套以内存快照回撤。外层逐库校验原件，先写 prepared 撤回镜像，再逐库替换，最后同步 committed 决定和清理。每次替换含临时文件 fsync、rename 和父目录同步（Windows 目录同步例外）。重启匹配 prepared 还原，匹配 committed 保留，清理失败不否定已提交状态，但阻塞至重启。旧版无版本号的撤回日志没有 v2 代次摘要校验。摘要不符、双恢复日志或耐久性不明均停写复核。 | persistence、persistence-boundaries、persistence-crash |
| `operation-service.ts`、`routes/{ai,ai-imports}.ts` | 按账号、scope、操作 ID 和输入摘要查核。先持久化 uncommitted，再把业务结果和 committed 同批提交。不同输入 409，未查到或损坏不能据此重做。AI 计划与导入只有明确确认才写正式事项，按项保留部分成功。重启先查原 ID。 | ai-plan、orbit-plan-state、phase3-api、persistence-boundaries |
| `orbit-queue.ts`、`routes/ai.ts`、`ai-chat-state.ts` | 队列按账号串行。基线的历史消息事务返回后才调用模拟 `res.json` 更新队列，两次持久化之间存在中断窗口。重启 running → interrupted，queued 可恢复，不能把中断当成功或重发终态。4.1 须覆盖取消、部分结果、凭据换代与终态写失败。 | ai-chat-reliability、orbit、orbit-v2、ai-byok |
| `routes/{schedules,completions,reminders}.ts`、`schedule-completion-service.ts`、`reminder-calendar-sync.ts` | 日程完成、周期本体与投影、完成记录按入口进入同步事务。普通入口禁改周期投影，重启或恢复重建缺失投影。核对用户、实例、账号时区、日期与无日期。失败整批撤回，不将周期改作普通待办。 | schedule-actions、schedule-time、unscheduled-api、reminder-timing、phase5-migrations |
| `admin-account-service.ts`、`account-file-cleanup.ts` | 独占排空后先建安全快照，四库清除或删户与操作回执一同提交。文件清理在后。重试同一回执的 pending 清理，不重复删库。保留其他账号和无主数据。 | admin-account、account-security |
| `note-item-service.ts`、`note-image-service.ts`、`orbit-attachments.ts`、`orbit-profile.ts`、`checkin-photos.ts`、`experience-service.ts` | 附件字节、引用、元数据不在同一物理事务。写前核权，新增文件与引用按各入口检查，提交后复核未引用文件再清理。失败保留清单核对，不全局扫删。聊天引用来源记事不改变完成状态。 | note-item、note-images、orbit-attachments、checkin、experience |
| `ai-connection-store.ts`、`orbit-credential-vault.ts`、`account-security.ts` | 连接先写 vault 的 current/previous 再写 chat 版本。删除及补偿可能中断。WorkBuddy 和邮件密文保存在 chat，另核密钥依赖。旧槽惰性迁移、改密撤权、删除路由需保护既有引用。先核对当前密文与撤销状态再恢复，不能用旧凭据使已撤销请求重获执行。 | ai-connections、ai-byok、account-security、system-backup |
| `backup-service.ts`、`system-backup-manifest.ts`、`restore-journal.ts` | v2 加密快照在排空下导出四库和四类业务文件并校验清单。Android 绑定/投递按灾备规则剔除，迁移本身须保持最新状态，二者不可混用。恢复先检查密钥依赖、暂存、保存旧件和安全快照，写决定后重启。CalDAV 保持暂停。v1 缺件不能推定清空。OSS 上传结果独立。 | system-backup、persistence-boundaries、caldav-control、caldav-lock |
| `restoreUserBackup`、`connected-backup.ts` | 解密前先暂停对应 CalDAV 同步，再核验、按需跨账号重映射和生成安全副本。merge/replace 均删该用户 Android 绑定、偏好和投递，replace 另清该用户操作回执。周期只导出任务与周期，恢复会重建提醒，不直接复制投递账本。媒体先增量写，结构与附件元数据走事务，文件失败和旧附件清理可返回 PARTIAL。按失败项与安全副本查核，不用全站旧快照覆盖其他账号。 | persistence、connected-report、digest-v3-store、digest-research |

## C20 投递账本

- `reminder-service.ts` 跨 reminder 领取、activity 按周期实例和通道去重入队、reminder 标为 sent。三步分开，sent 在这里仅指处理入队。重启以同一去重键核对，不能衍生第二份任务。`notification-chat.ts` 的站内消息、去重映射与队列 sent 在同一持久化事务中。
- `notification-service.ts` 在 activity 持久领取和递增次数，然后调用邮件服务，最后写 sent。`android-push.ts` 对 chat 的设备代次、权限、触发时间和有效期复核后调用 FCM。服务端接受与本地写回之间可中断，原实现把中断领取标为 failed，剩余预算可能重试。按稳定 ID 和通道核查，不能据 sent 推定设备展示、用户查看或收件箱到达。
- `dot-submit.ts` 复用 `daily_reports` 与 `notification_deliveries`，无独立新表。候选、账号与刊期预留、提升及关联分别保存。`dot_daily` 自动邮件上限一次，领取前再次核对绑定和日期。中断时同时查候选、通知、去重键、关联及领取次数。未关联不表示未入队。通用自动发送避开已预留刊期。保留 Local 与 Cloud 媒体分工、OAuth 资源、scope 和撤销记录。
- `routes/notifications.ts` 允许账号所有者在明确确认后手动重试失败日报。自动发送次数上限独立于手动入口，不能用手动重试处理接收结果不明的批次。
- `digest-v2-service.ts` 与 Dot 共用 `daily-report-v2` 键，sourceId 分别为报告 ID 和日期。`daily-report-service.ts` 的普通自动邮件使用来源和正文摘要，手工另用 UUID。普通自动发送会先查 Dot 预留。反向若普通邮件已入队、尚未关联就中断，`dailyReportHasAutomaticDelivery` 的独立队列兜底仅查 v2 键，跨入口仍有缺口。回退前须联查所有键，不能只查报告关联。
- `dot-once.ts` 的旧单次占用和接受记录独立于 DATA_DIR。即使已有占用但没有接受回执也不得重发，数据库逆迁不得重建、覆盖或解除占用。账号恢复会把非 sent/suppressed 的通知抑制，跨账号还会改 ID 与去重键。全站恢复 activity 原库不执行这层转换，恢复前后须分别核对投递水位。
- 合成回归用 `notification-service`、`notification-scheduler`、`maintenance-defects`、`android-push`、`dot-submit`、`daily-report`、`daily-report-cloud-api`、`connected-report`。真实投递与设备验收另计，任何不明外部结果均先查证。

## 回切前的共同检查

停写并排空后保存**最新**数据库与同水位文件、凭据、CalDAV、操作及外部回执。四库反向生成必须落到全新暂存目录。逐表验证 SQL、rowid、值、存储类型、排序与归属，独立枚举实际文件并比对字节。只允许旧服务启动后 `activity.schema_meta` 的 `version`、`digest_v3`、`digest_research` 三个键重建物理 rowid，值不可改变。旧服务真实读写和已确认去重通过前保持原权威与维护态。出现未知对象、文件、状态差异或重启后无法核实的回执，保全全部恢复材料并停止。
