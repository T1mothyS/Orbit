# Wave 3 数据库复议条件

2026-12-16 +08 · [e3b55df](WAVE-2.3-CLOSEOUT.md) · 3.1 生产迁移 NO-GO，3.2 旧引擎退出未获批准。仅阅读代码及历史资料。

|四个服务主库|职责及来源|
|---|---|
|chat.db|server/database/connection.ts、database/schema.ts，账号、AI、记事、知识、设备和操作回执|
|schedule.db|server/schedule-store.ts，日程、待办和分类|
|reminder.db|server/reminder-store.ts，周期、提醒和时区|
|activity.db|server/activity-store.ts，日报、完成、通知和附件元数据|

按账号及对象标识关联，周期投影、完成和通知横跨文件，不能靠跨文件外键自动保证归属。server/runtime/maintenance.ts 控制停写；server/persistence.ts 的同步封装路径保留内存快照、prepared 旧像和摘要，逐库替换、committed 决策、启动恢复，状态不明阻写。未包装路径、附件和外部发送不天然属于同一事务。server/backup-service.ts:615–630,763 处理全站四库、文件清单及移动状态；账号恢复另按归属合并。回退不得倒退凭据。参见[架构合同](../../ARCHITECTURE.md)。

## 已完成的历史实验

本节数字引自历史本地归档，原件未附入 Git，本轮没有重做实验。

STEP 4 的 02-target-architecture.md 及 04-database-experiment-and-acceptance.md 目标为单库 SQLite、WAL + FULL、单写者与在线备份，比较 node:sqlite 和 better-sqlite3 13.2.0，尚未选型。原 88 表、旧路由实验 89 表及后续样本属不同基线，不是当前表数。

独立 codex/wave3-0-sqlite-experiment 的 6cb8af3 → 085ec6b0523a0138bf0de003cbf1491ef431bf45，experiments/wave3-0 下 migrate.py、native-adapter.ts、backup-compat.mjs。依据本机 Wave 1 step7c/WAVE1-STATUS.md 与 wave3-backup-fault-and-replay.log，Mac 旧 v1 升级验证暴露 vault 缺项。两驱动从 Wave 1 v2 恢复、新写、在线备份反迁并再恢复，比对 155 对象、90 表、54 行。保留 1 个合成历史孤儿，拒新增无效关联。模拟邮件恢复后重放 0 次，凭据切换中断后可恢复。

## 解除阻断需要的新证据

- 在最终业务基线上验证目标 Linux x64 ABI、glibc、锁和挂载。三档规模比较 p95/p99、busy、WAL 增长、RSS、真实磁盘满和掉电。2.3 仅验证现有引擎。
- 先解决 C05 存量外键冲突与归属政策，保留未知记录。逐表、文件、凭据、回执、历史版本备份与离机密钥无未解释差异。防止新外键级联造成静默丢失。
- 先约定 RTO、观察与回退期，证明停写排空、单写者、回切保全切后新增写入，目标 RPO=0。避免双写和外部重复投递。须 AGY 独审、所有者重新裁决，旧引擎退出另批。

STEP 5 合同 E4 十项仍完整适用。目标 Linux 上同级比较 sql.js 与两个候选。历史 22 张声明外键的聊天表、88 表/57 索引/7 触发器为原口径，重建最新清单并覆盖 BigInt、BLOB、NULL、Unicode。旧 API 造数 → 正迁 → 新服务真实业务 API 合成写入 → 反迁 → 旧制品重启读写。独立核对附件、日报媒体、CalDAV 与凭据目录。另验 better-sqlite3 自身在线备份、只读、IOERR、持锁崩溃、WAL checkpoint 与断连恢复。D06 只允许既定 activity.schema_meta 三键物理 rowid 差异，不能扩展为业务内容例外。
