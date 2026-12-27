# Orbit 架构

- Status: LIVING
- Scope: 本文列明的源码结构、合同或验证方法；历史证据按时点使用。
- Source review: 2026-10-19 补充独立 /import、联合游标历史和周报聊天显示；2026-10-18 核对 Settings V3、共享状态、Shell/搜索与帮助；其他领域按对应日期记录解释。版本源为 package.json，验证结果见 TEST-MATRIX；不据本地源码推断真实服务、设备或生产。
- Authority: 当前源码与自动化验证优先；文档职责见文档索引。
- Update trigger: 本领域 API、数据归属、媒体策略或验收入口变化。
- Supersedes: 原文中已纠正的漂移描述；保留历史快照时间边界。
- Do not use for: 推断当前生产部署、Work 配置或邮件收件箱状态。

本文档记录当前源码和测试能够证明的结构，不记录密钥、真实生产数据、用户邮件或服务器凭据。发生行为变化时，先以源码和测试为准，再更新本文档。

## Orbit UI 基础层（迁移中）

`src/design` 定义唯一 token 值，`src/ui` 暴露 Orbit API，Base UI 只作为内部交互基础。旧变量映射与使用方退出条件见 [迁移台账](FRONTEND-DEBT.md)。A/B 已批准；Settings V3 分类与共享状态已实现，C 视觉及最终发布验收仍独立，不能用 Gallery 推定生产完成。

main 用编译期 DEV 条件加载 `/dev/ui`，不渲染 App/认证 hooks。`dev:ui` 使用独立 ui-gallery mode 并关闭 envDir，不读 `.env`、不启动 Express/业务数据库；示例只操作组件内存。Gallery 与 Portal 使用同一 token。修改方法见 [UI Playbook](UI-GUIDELINES.md#orbit-ui-统一迁移与-agent-change-playbook)。

Calendar 使用的 date-fns 现显式声明，避免依赖开发工具间接安装；已有日期函数边界有专项回归。无数据库/API 迁移。

## 首页、今日行动中心与推荐

Web 和 Android 共用 Home 概览作为普通启动默认入口。概览的「今日」进入原 `/today` 行动中心，通知、组件的旧路由和对象深链继续直达。首次在首页发送时创建一个当前账号的普通子对话。第一次创建前先初始化独立的 Orbit 主对话。首页子对话复用请求队列、工具步骤和计划确认接口。首页只保留本次视图，清空、离开或刷新时恢复问候与关注卡。已提交对话由队列和会话历史持久化，可从对话页「最近」按会话 ID 续聊。标题使用用户原始意图文本，省略斜杠前缀，空参数的今日梳理与每日回顾使用友好标题。

- `GET /api/home` 是当前账号的私有只读视图。聚合可插入来源，当前从日程、待办、已存周期和已开放的计划打卡提取候选，即时返回最多 3 条规则提醒。提醒的来源对象与路线保持兼容，可展示日程、待办和周期事务的不同图标。读取周期使用纯读投影，按账号时区把有偏移和本地时刻转换为实际时刻后排序。需要继续使用原对应模块办理的事项保留已有深链接。
- `POST /api/home/recommendations` 使用已保存且独立启用的模型，只接收有限候选事实。模型可对已知条目排序并解释，不提供工具，也无业务写接口。来源编号、标题和链接由服务端核验。主动请求和手动刷新共享 60 秒冷却，成功结果最多 20 分钟，规则、模型、凭据或上下文改变后不复用旧内容。保存不同的首页推荐配置会立即清除旧缓存。同账号同输入并发只发一次，超时或失败保留规则结果。
- `GET/PUT /api/home/preferences` 按账号保存独立配置，默认关闭。个人背景和偏好另有开关，只发送有界的职业背景、偏好和近期兴趣摘录，未授权时不读取该资料。跨账号恢复不从导入文件开启首页 AI。
- 首页推荐调用进入[AI 用量与成本账本](#ai-用量与成本账本)，按账号时区归入月份并标注来源。
- Check-in 是独立业务来源。首页只汇集当前开放且未填写的计划打卡，记录面板与打卡页面共用。卡片说明由系统按账号时区的计划时间 `startsAt` 和项目配置生成。推荐模型可排序打卡候选，展示仍使用系统说明。

首页和 AI 对话共用指令表与键盘操作。首页选择快捷项时写入文本前缀，按 Enter 后在流中显示原命令和对应卡片。日程、周期提醒、速记、开放计划打卡和搜索可原地操作，其他模块可通过卡片中的可选链接继续。纯本地操作不建立 AI 会话。带参数的日程命令与今日、回顾复用 AI 队列；所有 AI 计划仍由独立的显式确认接口执行。AI 对话页保留原引用胶囊、草稿和附件。

发送后队列校验并固定所选引用，重试沿用同一范围。同一请求编号不得改绑引用。知识库和日程沿用现有检索和归属判断；周期提醒、记事、已发布日报和最近七日打卡仅读取当前账号的有界资料。打卡引用不包含照片或备注。资料作为数据提供给模型，参考范围不会授予业务写权限。

## 打卡与账号数据

`/checkin` 是 Web 与共享移动界面的独立模块。按请求计算计划时段；`checkin_projects` 保存项目身份，`checkin_revisions` 保存带生效时刻和 IANA 时区的规则快照，`checkin_records` 保存实际记录。对计划记录按账号与实例编号唯一约束，记录编号独立。修改规则或暂停或归档影响尚未开始的时段，已开始的时段、历史字段和计划归属日沿用原版本。修改通知设置里的账号时区时，同一事务追加时区快照并重新计算尚未开始的计划。已归档项目通过 PATCH 提交原规则、当前 revision ID 和 active 状态恢复，新增生效快照并校验 80 个未归档项目上限。归档期间不排计划，规则改动须在恢复后另行提交。

`GET /api/checkin/{day,projects}` 只读。项目和记录写入校验账号身份与归属。项目页编辑或切换状态成功后，已有行立即采用响应中的配置和修订号，再刷新列表。保留服务端版本冲突检查。计划目标时刻 T 按项目时区计算，窗口固定为 [T−12h, T+12h)，跨午夜时仍归属计划日。仅窗口内可写入、编辑或撤销计划记录；已有历史记录保留只读。项目和旧备份中的 windowMinutes 字段仍可接收，统一按固定窗口计算。Home 使用同一计划查询。结构化记录仍支持自由标签、记住标签和跳过时仅写备注。随手记可无项目，SQLite 用空串兼容既有非空列，API 返回 null。关联项目须属于当前账号，随手记随账号备份导出及恢复。

`GET /api/checkin/month?month=YYYY-MM&projectId=…` 按账号和可选项目读取当月数据。完成率分母为已开始的计划，分子为实际完成，累计记录为已完成计划加随手记录。自由随手记仅计入账号总览，关联随手记另计入所属项目，两者均不改变计划完成率。全勤要求自然日内全部计划已完成。连击按完整计划日跨月计算，无计划日不计数，尚开放的尾部日期未完成时暂不延长；漏打、未完成或未达标会中断。计划归入计划开始日，随手记归入实际发生日。走势按日保留最后一次同单位已完成数值；选项占比按含选项的完成记录计算，包含自定义与曾用标签。聚合只读，无模型调用。

打卡图片通过账号附件存储收口，最多三张 JPEG、PNG 或 WebP，每张最多 5 MB；服务端校验、重编码并检查图片归属。可读 JSON 导出含打卡内容，加密账号备份包含所引用图片，全站快照包含三个新增表的数据库。旧备份兼容合并，缺少打卡数据的旧备份不能覆盖已有项目。清空与删除账号沿用数据和附件清理，旧数据库首次增加表前保存迁移备份。

## 日历日期与时区

[日期规则](CALENDAR-DATA-GUIDE.md#日历怎样确定日期和时间)由 `src/utils/date-key.ts` 和 `src/utils/schedule-time.ts` 实现。服务器经 `server/date-key.ts` 和 `server/schedule-time.ts` 复用，正常写入仍走严格校验。旧记录中可读的高精度值只允许原样保留，编辑器在本地显示到分钟。日期键按公历整数日移动，墙钟按原文选日。需要具体触发时刻时继续使用既有三轮时区偏移校正，保留跳时和回拨的原有选择。冲突按实际区间判断，投影后为空或倒序的区间不产生冲突。

`GET /api/schedules` 附带账号有效时区 `timezone`。两种按日入口和首尾都是日期键的闭区间，先在账号内扩展候选日期各两天，再按实际归属日筛选。无效日返回 400。带时间的范围保留原有字符串范围合同。Cloud 日历读取与每日邮件共用按日选择，Cloud 仍返回原始时间，邮件渲染时按账号时区展示。日历页只在当前会话、权限和浏览器偏好允许时安排本地计时，不变更持久化通知协议。

## 今日待办小组件

`GET /api/action-center/widget` 复用行动中心的账号时区、待办和周期投影，返回今日未完成数量、今日已完成数量、最多 12 条任务的标题/时间/状态/站内定位、同步时间及次日本地零点。无日期积压、普通日程和完成证明不进入快照。响应禁止缓存。保留旧客户端的 Bearer 访问。Android 用当前网页登录调用 `POST /api/action-center/widget/access`，获得最长 24 小时且不晚于网页登录到期的专用只读凭据。凭据仅能读取本接口，账号禁用或登录版本变化后失效。

Wave 2.4 移除 Mac 扩展、专属协议、IPC 和网页同步，Wave 2.5 移除桌面主进程、预加载桥和打包入口。[旧安装注意事项](RELEASE.md#macos-今日待办小组件)。

Android 使用 AppWidgetProvider 与 RemoteViews。正式站点的专用凭据经 Android Keystore 加密后存于应用私有区。退出、换号和移除最后一个组件时清理凭据与快照。手动刷新、系统周期更新和应用前台同步共用有界 HTTPS 读取。网络失败保留当日有效快照并显示更新时间，服务端拒绝凭据时清除快照。使用方法见 [Android 构建](../android/README.md#桌面今日待办)。

## Android 客户端与 Push

常规 Android 构建在通知设置提供本地与 FCM 测试、系统权限及两类通知状态、Google Play 服务、设备绑定和可复制的脱敏实测记录。断网从 App 连接失败页打开原生本地面板。可信主框架的版本 1 桥接通过可选 `notificationDiagnostics` 声明新能力；旧开发者包的测试入口继续工作。WebView 调试和顶部调试快捷入口仍只用于显式开发者构建。原包与个人包可并存，账号隔离和 FCM 服务端接口共用。签名、安装和设备验证方法见 [Android 构建](../android/README.md)。

`android/` 是 Kotlin + WebView 在线壳，复用 Web 登录、聊天、路由与账号数据。安装包固定连接构建时配置的正式 HTTPS 站点，沿用 Default Profile 和既有正式环境的原生安装身份、绑定及待补偿解绑。WebMessageListener 只允许固定来源的主框架和协议版本 1。未知方法拒绝，外部链接打开系统应用，TLS 验证保持开启，同时禁止明文、混合内容、文件 URL 和第三方 Cookie。返回、键盘/系统栏安全区、文件选择及通知点击由原生负责。旧测试环境的设置、登录和补偿凭据与正式站点隔离。使用方法见 [Android 构建](../android/README.md)。

客户端缺少 `google-services.json` 时不初始化 Firebase；本地测试仍可用。FCM 注册使用 `register/onRegistered` 的 FID，退出使用 `unregister` 与 Installations `delete`。原生不保存登录 JWT，账号与设备绑定由当前登录网页提交。Android 通知权限共用；拒绝不会阻断 Web 页面。本地 AlarmManager 一分钟试验与 FCM 独立：精确测试检查 `SCHEDULE_EXACT_ALARM`，另提供明确标注可能延迟的非精确测试，每台设备仅保留一个，取消/退出/换账号清理，重启不恢复，不创建服务器 Reminder。

设备端 `NotificationEvidence` 与投递策略分离。当前账号、设备与绑定代次共同隔离观测，退出或换绑清除。仅在本机私有区保存最多 64 个事件，按回调时刻排序，访问时剔除满七天的记录。每条仅含不透明标识、来源、时间、权限与类别样本，不含标题、正文、路由或注册身份。原有本地预约表和版本不变，旧包忽略新增字段。观测失败不授予重试或改变投递预算。

有效本地闹钟和 FCM 到达分开记录，即使二者争用同一通知槽也不共享实际观测。闹钟排队间绑定变化时跳过旧诊断，仍按当前业务条件决定投递。提交后和应用恢复时由独立有界线程采样本应用活动通知。每次提交使用不同的 [PendingIntent 身份](https://developer.android.com/reference/android/app/PendingIntent)，通知标记和点击凭据分开。打开反馈按原账号、绑定、来源和对应提交只记首次。未见列表项与点击回调不能证明没有展示，任何一层也不表示用户已阅读。

`server/android-push.ts` 在 chat.db 的三个新增表维护独立默认关闭的账号偏好、私有设备/FID 和每设备持久投递。已存在安装 ID 更新要求安装密钥证明；同一物理设备用该证明换账号时轮换 generation 并阻止旧队列。读取接口不返回 FID、安装密钥或密钥 hash；解绑补偿能力仅能撤销匹配 device/generation，不能登录或发送，旧补偿不能解绑新账号。账号禁用、认证版本变化、设备权限关闭或撤销均阻止发送。

| 接口 | 边界 |
| --- | --- |
| `GET /api/android-push` | 当前账号开关、发送端配置状态、扫描开关、脱敏设备列表 |
| `PUT /api/android-push/preferences` | 当前账号手机通知开关，控制 FCM 与本地同步 |
| `POST /api/android-push/reminder-sync-access` | 网页 Bearer 换取当前设备的同步凭据 |
| `GET /api/android-push/reminders-sync` | 受限 Bearer + `X-Orbit-Device`，返回未来 14 天快照、近期仍有效事项和需保留的已发项 |
| `GET /api/android-push/reminders-check` | 同一受限身份下核对单条 occurrenceKey 与 revision |
| `POST /api/android-push/devices` | 认证 + 安装密钥证明，注册/更新/切换绑定 |
| `DELETE /api/android-push/devices/:id` | 认证 + 当前账号所有权，撤销指定设备 |
| `POST /api/android-push/revoke` | 仅解绑能力；匹配设备、generation 与安装密钥，供离线退出补偿 |
| `POST /api/android-push/devices/:id/test` | 认证 + 所有权，30 秒频率限制，只处理该次当前设备测试 |
| `GET /api/android-push/notifications/:id` | 按登录账号核对通知归属。保留原结果和对象路由，补充稳定投递 ID、截止、尝试时间、服务接受及待核对状态。通知和设备查询禁止缓存 |

设备状态变化立即更新 `updated_at`。状态不变时，距上次记录满五分钟后的首次有效注册刷新持久活跃时间；前台轮询仍执行身份校验和原有提醒对账。

唯一 worker 的 `ANDROID_PUSH_ENABLED=true` 每 15 秒运行独立扫描，不依赖 SMTP、站内开关或 AI 增强。复用 `proactiveCandidates` 与周期投影、逐事项规则和 snooze；待完成、未删除、时间/fingerprint/账号开关/设备状态/免打扰均在发送前复核，最多保留五分钟有效窗口。普通事项的提前提醒到开始时失效，周期、零分钟和延后提醒仍有各自的本地宽限。远端到期时间取上述期限与触发后五分钟中更早者，恰好到期不再发送。免打扰期间不推送，超过窗口不追发。消息只包含标题与时间，以及用于当前账号点击定位的通知 ID 和 generation，不带备注、位置或 AI 提示。

每设备独立去重。发送前重新读取仍到期的同一账号、设备与绑定代次，逐条用当前时刻核对剩余有效期。同一触发点的事实变化须等扫描刷新，旧客户端外层通知也使用复核后的时区和内容。FID 轮换仅重新定位未发且仍允许投递的记录。换代或修改标题不重置次数和退避时间。确认未提交或收到明确的可重试拒绝后依次等待 15、30、60 秒，含首次最多四次。过时的失效回执不能注销新绑定。关闭推送立即停止后续尝试，不能撤回已经在途的请求。已接受的回执仍归原代次，同一事项和触发点不再发送。`sent` 仅证明 Admin SDK 接受发送，不证明手机展示。0.77 及以上客户端的事项推送走 FCM data，和本地闹钟同由原生接收器提交系统展示。旧包与 FCM 测试仍使用兼容的 `notification + data`。事项标识是来源类型、来源 ID、周期实例 ID 与 ISO 触发时刻的 SHA-256，revision 由日程指纹与分级生成摘要。两条链路统一用 `orbit:rem:<occurrenceKey>` 与 ID 3000，先展示的一方记录 SQLite 状态，后到的一方静默。推送先到时取消本地预约；改期、删除或完成后对账撤回失效项。点击校验设备账号与绑定代次，再从本机记录取站内目标。旧包已提交给系统的通知仍受系统展示限制。

`android-push-journal.ts` 在 chat 的同一行保存逐次尝试和租约。领取与提交前分别持久化，租约最长两分钟且不超过本次截止。领取后尚未提交即可证实中断的，按未提交处理。已跨提交边界而无回执时，保留结果不明的尝试。重启保留原有退避下限，网络结果不明时在原退避上另加不超过一秒的随机延迟。只有同一设备代次、相同消息和展示方式可以再试一次，次数计入原上限。旧提醒缺少原发送内容指纹时直接停发核对，旧版固定测试消息仅可有限补试。服务端等待超过租约时释放队列，仍在途的请求停止补发。

已接受但写回失败时，当前进程保留结果并优先补记。超时和迟到接受同时待写时，先存结果不明，再补接受事实。系统诊断、设备列表与详情共用公开状态，不返回内部标记、代次、指纹或尝试密钥。损坏的历史保留原文、停发并标明需核对。进程退出会丢失未落盘的结果，冷启动仍可能有限重发。人工核对须以外部事实为准。旧程序不理解新重试上限，降级必须先停发，见[存储与回切清单](../experiments/wave3/STORAGE.md#c20-投递账本)。

在「投递记录」切到「手机推送」时，`GET /api/android-push/notifications` 按当前账号、创建时刻及 ID 倒序返回至多 10 项。传入 `before` 时须能定位本人的锚点，否则返回 409。只在原设备仍绑定同账号及代次时显示设备名。列表不返回推送正文、跳转地址、绑定凭据或厂家响应原文。单条详情接口仍按原格式读取。受限提醒同步凭据没有列表或控制权限。

`attention=1` 查看有效暂停、需本人核对或证据异常的条目。每次至多检查 200 条并多读一个游标候选。用与详情相同的规则校验尝试和本人决定，跳过的条目不解析实时日程。稀疏记录可能出现空页，仍须按 `nextBefore` 判断是否还有下一页。跨请求不冻结快照。

`POST /api/android-push/notifications/:id/control` 只接受本人的单条决定。请求须带当前 `revision`、`confirm: true` 以及 `action`。暂停 `pause` 和恢复 `resume` 保留原截止、次数和退避下限，结果不明的恢复另需 `acceptDuplicate: true`。只允许原设备代次、原目标和消息内容，领取前仍重验。换绑或撤销权限使原暂停失效，不影响本机闹钟。核对 `review` 的 `result` 仅为 `observed` 或 `stop`，结束后不能补投。迟到的真实接受和人工决定分别保留。服务端等待补记结果时不授权新投递。证据矛盾、请求失联或版本不符时刷新核对。

同步凭据使用独立 HMAC 派生密钥和 `orbit:android-reminders` scope，签入账号、设备、绑定代次与 authVersion，七天有效。改密、禁用、解绑或换号立即阻断服务端读取；退出时先清理本机并尝试同步解绑，离线补偿沿用原解绑能力。Android Keystore AES-GCM 只存同步凭据。对账只读当前账号普通日程、活跃周期、延后快照和免打扰规则。Android 通过前台、网页数据变更和两小时 WorkManager 联网任务对账，系统重启、升级、改时间/时区或开启精确闹钟权限时从 SQLite 恢复。定时事项的默认强提醒仅在用户创建或确认时写入已有规则表，旧记录不回填。客户端只记录本次开机广播是否收到，厂商自启动策略需要手动核实。强提醒用 `setAlarmClock`，普通定时用 `setExactAndAllowWhileIdle`，低优先级或缺少精确权限时用 10 分钟系统窗口。触发时最多等两秒核验，网络不可用时按本地快照回退。已发历史保留七天用于去重。SQLite 清理按当前账号执行，只有提醒过期时间和已发时间中的较晚者早于保留阈值才删除记录。

原生提醒的有效窗口不含截止时刻。恢复与诊断过滤空窗和倒挂行，闹钟唤醒、核验后和通知构建完毕均复核截止。短时 FCM 复用同版本本地槽，提交失败不覆盖长预约。单独的 FCM 槽在提交返回前不能恢复为本地闹钟。账号、绑定和退出清理与最后复核、系统提交、写回同锁串行，联网核验在锁外。系统接受调用和 SQLite 落盘之间仍可能中断，权限也可能在检查之后变化。

异版 FCM 要求核验成功，原槽在核验期间不能变化。401/403 只清除仍匹配的授权。清理时按账号、设备、代次、事项和版本摘要保留本次及并发核验的拒绝截止，迟到的旧拒绝不能再次清库。已提交事项另留不含版本的同绑定去重摘要七天。摘要不含正文，到期不再生效，更新同步授权时清理，退出或换账号时移除。写入失败会记录异常，跨重启防重依赖本机存储成功。

Push 使用独立表和消费者；旧通知消费者明确排除 `push`，不会替手机渠道提前标 `sent`。新版正式事项同时保留 FCM 与本地调度能力。设备/投递不进入账号备份，chat.db 启用 secure_delete 以清除已删除身份的空闲页残留；sql.js 导出会重置连接 PRAGMA，因此每次导出及内存恢复后都重新开启。全站备份在副本中安全清理并压缩，旧全站快照恢复也清理手机状态；恢复后重新授权开关并绑定。新增 schema 前保留数据库迁移快照，维护恢复拒绝开启 Push 扫描。构建配置/凭据方式见 [Android 构建](../android/README.md)，真机结论仅见 [验收矩阵](archive/engineering/TEST-MATRIX-20261018.md#android-一期)。

事项的通俗分类、字段解释及历史占位时间边界见 [日历数据人话版](CALENDAR-DATA-GUIDE.md)；该说明不改变现有数据模型。

2026-09-19 本地 0.27.2 增量：活动库 `daily_reports.media_receipt_json` 是可空的媒体诊断扩展列，初始化幂等添加；旧记录保持空值，无正文重写。该字段随原子数据库写回及导出/恢复保存，旧程序可忽略额外列。字段合同见 [Cloud 日报](CHATGPT-WORK-CLOUD.md#markdown-合同与解析诊断)。

## 1. 运行时边界

### 产品助手与受控运行诊断

`server/product-help.ts` 查询构建产物 `server/.product-help.json`。`scripts/build-product-help.mjs` 从构建脚本声明的七个既有文档（含 QUICK-START）生成词法索引；来源列表是构建声明，不是另一套人工知识库。记录章节来源、source/content SHA-256 与 package 版本，发布检查同时核对原文 hash。索引位于公共静态目录之外，CI 明确复制到发布包的 server 目录；HTTP 只能经认证检索接口读取。章节默认仅管理员可见；快速上手和用户指南中经审阅的操作说明用 `<!-- product-help: user -->` 显式开放，子标题继承、同级标题恢复父权限；标记只能紧跟标题，未知/位置错误会阻止构建。架构、Cloud、发布和部署技术合同禁止标记为普通用户内容。代码块、权限标记及机器路径行不进入正文。常见日程、密码、通知、知识库、日报操作由用户指南提供，测试同时验证标记、生成片段和实际查询，不能仅检查有结果。私人 runbook、运行数据和凭据不入索引。个人文章继续由既有 knowledge 工具按账号与检索偏好查询。

`server/system-query.ts` 是 HTTP 和 AI 共用的只读服务，身份与权限在服务层复核，不依赖 Prompt。查询入口均要求登录：

| 接口 | 权限与内容 |
| --- | --- |
| `GET /api/orbit/product-help?q=` | 产品说明/规则/FAQ，至多五段，查询最长 300 字符 |
| `GET /api/system/status` | 版本、部署 commit 与有观测时间的脱敏健康；管理员另见容量告警 |
| `GET /api/system/deployments` | 同服务成功之前失败项不返回；失败阶段/码仅管理员 |
| `GET /api/system/errors` | 管理员的有界错误码/受控原因摘要，无原始日志或 stack |
| `GET /api/system/tasks` | 自己的聊天任务；管理员另见最近后台 job 与固定 worker 快照 |
| `GET /api/system/daily-report-status?date=&source=` | 自己的 Run、输入/校验/媒体/保存阶段、artifact、已发布日报及通知 |
| `GET /api/system/reminder-status?id=` | 自己的事项/周期归属检查、渠道偏好、入队/重试、Android 开关/注册计数及发送结果 |

`limit` 为 1–100（默认 20），`date` 必须是真实日期，`source` 为 local/cloud/shadow；未知或复合参数拒绝，不接收文件、命令或用户 ID。响应带 runtime/product 来源域与观测时间，不返回邮箱正文、输入快照、设备 FID/安装证明、配置路径或原始错误文本。主站与 Shadow 业务数据由各自服务认证；共享快照只反映运维摘要，不连接另一服务数据库。

产品/诊断意图先于“打开今天日报”捷径。服务端为产品问题预读真实资料，即使 Provider 未调工具也有引用依据；此类回复不生成业务写入计划。Provider 沿用六次调用/四轮的工具预算，新增只读 product_help、system_status、deployment_status、task_status、daily_report_status、reminder_status，recent_errors 仅管理员。未观测的外部 Work 调度/模型和本地加工原因不能推断；默认不把产品配置问题送入个人文章检索，显式知识范围/文章续问保留。

设置返回 `{type:'navigate',target,settingId,label}`，由共享 `src/utils/navigation-actions.ts` 的设置注册表与 module 路由映射生成并校验。语义 target 为 settings.dailyReport/knowledge/notifications/profile/general。模型不能提供执行 URL；前端再次检查 ID、target 与管理员权限，未知 action 不执行。action 保存 orbit_meta；旧 settingRefs 经同一映射兼容。Android 在线壳直接复用 Web 入口，不新增原生路由体系。

后台 runner 通过 AsyncLocalStorage 记录最近开始/结束/成功/跳过/失败时点；已在内部捕获并记录的错误不能被外层记成成功，跳过原因和队列失败单独表达。持久位置为 `ORBIT_OPERATIONS_DIR`，本地默认 DATA_DIR/operations。生产须指向 release 外受控目录；运维快照最多读取 2 MB、拒绝符号链接，固定采集器只运行白名单服务/loopback health 检查。采样周期五分钟，超过七分钟显示 stale。AI 不调用该 CLI，不获得 Shell 或变更能力。运维安装及恢复保留的权威说明见 [部署路径](DEPLOYMENT-PATHS.md#受控运维记录与保留)。

浏览器或 Android WebView 进入 React/Vite 前端。前端通过同源的 /api 请求访问 Express 服务；开发环境由 Vite 代理到 Node 服务，生产环境由 HTTPS/Nginx 转发到 Node 服务。

网页提醒由浏览器权限控制，Android 原生桥独立保留。

## 2. 前端

### 主题偏好

`src/hooks/useTheme.ts` 通过 `useSyncExternalStore` 为同一页面的所有消费者提供当前主题，在布局阶段同步根节点的 `.dark`。第一个订阅者开始监听系统配色和同源存储变化，最后一个退出时解除监听。没有有效偏好时实时跟随系统，挂载和系统变化均不写入存储。

保留浏览器现有的 `theme=light` 或 `theme=dark`。旧版本自动写入的值与手动选择没有来源标记，无法安全区分。仅手动切换时保存选择，其他同源标签页在存储事件后重新读取。存储被禁用或写入失败时允许本页临时选择，刷新时按可读偏好或系统配色重新判断。

### Settings V3 路由与状态

`/settings/*` 只挂一个 SettingsWorkspace，按账号 ID 创建 SettingsState，不能按 pathname 加 key。九类 canonical 地址为 `/settings/account`、`notifications`、`ai`、`reports`、`library`、`integrations`、`data`、`advanced`、`statistics`；个人资料为 `/settings/account/profile`，属于账户分类。`/settings/profile`、`/reports/settings`、`/library/settings` 与 `/library/preferences` 保留重定向；后者无 ID 时仍进入日报，有 ID 时按同一注册表分流。旧 `?settings=`、搜索、AI action/settingRefs 和 `orbit:open-settings` 共用 module-settings/settings-registry；未知和无权限分别提示，不任意执行 URL。桌面首页默认账户，重定向保留查询 ID；手机首页为分类列表。

SettingsFrame 只管布局、分类和标题/目标焦点；feature 提供内容、搜索与共用 AccountMenu。设置子页的左上箭头返回 `/settings`，设置首页返回主应用来源页，缺少来源时返回 `/`。知识/日报正文和内部编辑继续返回各自列表。已访问的普通分区及日报页签保留挂载，隐藏内容不可操作；首次按访问挂载，不为浏览一页启动所有领域请求。账户分“账号管理”和“个人资料”；日报分“个性化”和“接收与邮件”（`/settings/reports/delivery`）；使用统计分默认筛选和历史（`/settings/statistics/history`）。父子导航共用注册表，正文 tab 与左侧子项由 URL 同步，移动端保留分类及二级切换。已迁移的旧 SettingsDialog/Layout/Row/Section/Search/ModuleSettingsPage 及 LibraryPreferencesPage 已删除，旧全局设置/账户菜单/搜索规则退出。

`ContextStore` 唯一持有完整 Cloud Context 快照、version、草稿与冲突状态。资料保存只合并 profile；日报保存合并非 profile 领域；以最新共同 version 提交，保留未知字段、旧格式和引用。确认结果更新快照并重基另一领域的草稿；取消仅影响当前领域。409 保留两个领域的草稿并停止覆盖；只有明确重新加载才丢弃两处草稿，不自动覆盖冲突。图形字段和研究框架规则继续由 daily-report-context 工具维护，不另建 JSON 编辑器或业务副本。

`NotificationStore` 唯一持有通知偏好与日报邮件的 saved/draft，串行执行 PUT → GET，核对本次字段后才显示已保存。邮箱、提醒时间、渠道/免打扰、地点及即时开关分别提交目标字段；回读重基保留其他 dirty 输入及请求期间的新输入。日报邮件使用同一快照和已保存邮箱，不另发一次独立加载覆盖通知草稿。邮箱提交失败时保留可重试草稿。即时操作失败时只回滚本次仍有效的修改，保持其他字段的草稿与之后排队的写入。回读不一致时显示实际回读值和错误反馈。重新读取也不抹掉 dirty 字段。

SettingsGuard 统一注册 dirty 离开与 beforeunload/POP 保护；设置内部切换保留普通草稿，离开后清空。密码、API Key、授权码、备份密码/文件与一次性令牌仅在局部内存，离开对应分类/页签即清空；分类请求有取消生命周期，父作用域固定捕获账号认证并覆盖请求中的 Authorization，换账号/退出终止旧作用域。危险操作复用 Orbit ConfirmDialog，浏览器刷新和历史离开仍保留必要的原生保护。普通失败不报告保存成功；不取消或重构已开始的服务端事务。

`useUnsavedContext` 在 BrowserRouter 接收 POP 前询问是否放弃未保存的设置。现代浏览器保留原历史条目引用，跳转时重读位置，避免栈满淘汰后用旧序号回跳。无 Navigation API 的浏览器仅对同一路径和查询串下、状态为空的原生片段补序号与条目标识。等长片段可能共用序号，按同页顺序判断方向，取消后逐步回到原条目。既有路由和其他应用状态不改写，历史条目不含表单。旧浏览器无法可靠判断外部脚本产生的无索引非空状态的移动方向。跨文档关闭、刷新仍由浏览器决定是否弹出原生确认框。

`/settings/notifications/diagnostics` 属于通知与提醒分类，返回父页，与父页复用 Android 桥接和状态刷新。挂起的父页停止轮询。账号备份的创建与恢复分别持有密码，恢复上传的文件与密码通过同一套既有接口先检查，再按用户选择提交合并或替换。

首页和对话页的自然语言与带内容的 `/schedule` 共用排期队列。日期分析先识别数字或中文时刻，再解析年月日，严格校验无效日期。确认写入通过与手动创建相同的字段校验与日程存储。显式提前分钟写入既有提醒配置，明确关闭提醒通过事项规则保存。用户明确请求提醒、定时创建单条日程且模型漏填开关时，确认路径使用既有默认提前量生成可在日历详情查看的提醒。提醒候选、渠道投递与实际到达分别核对。

日历的显式浏览器 timer 随页面和日程列表更新，离开页面、切账号或修改时清理。账号关闭浏览器渠道后不注册新 timer。AppShell 的浏览器队列轮询仍可独立显示已就绪项目。原生 Android 使用原生通知，个人菜单提示只引导设置。

浏览器通知经审计确定采用方案 B，保留为桌面页面在线时的可选补充，手机提醒沿用 Android 本地与 FCM 双轨，前台定时器与队列的跨路径去重另列任务。

AI 分类激活时读取 WorkBuddy 连接和解析模型，打开密钥编辑后才读取已保存的地址。已取消的读取静默结束，超时和服务失败继续显示可操作的提示。模型能力在选择服务后读取目录，实际测试由用户发起并照常计量。

AppShell 的底部导航、个人抽屉、主题和 GlobalSearch 复用 src/ui，布局由 [UI 规范](UI-GUIDELINES.md#首页阶段的共享柔面样式)维护。Search 使用统一 Dialog/手机 Sheet，继续提供 Ctrl/Cmd K、异步取消、分组结果、Tools 门禁和焦点返回。`/help` 与 [快速上手](QUICK-START.md)说明常用任务；询问 AI 只接受固定问题 ID，把问题追加到原会话文字草稿，保留图片并消费导航状态，不自动请求模型。产品帮助索引在构建时包含快速上手，仍使用版本/hash 与权限边界。

SettingsFrame 的分类高亮由路由决定；桌面左分类/右当前页，手机分类首页进入独立子页，保留标题、返回和焦点。知识库手机阅读页以专用样式覆盖通用页面顶部留白，箭头返回及章节控制条铺满阅读区域并覆盖后方正文。

项目成长 `/project` 从头像菜单打开，页面及样式按路由懒加载。只读 `GET /api/project-evolution` 使用现有 Bearer 认证，读取服务端校验后的 `project-evolution/generated.json`；有效账号共享项目事实，不读取业务数据库，不在运行时调用 Git 或 AI。合同见 [项目成长维护说明](../project-evolution/README.md)。

入口和主要页面：

| 入口 | 职责 |
| --- | --- |
| src/main.tsx | 创建 React 根节点、应用 AuthProvider 和全局样式；Gallery 不挂认证 |
| src/hooks/useAuth.ts | 唯一认证状态、跨标签页同步、过期检查与登出清理 |
| src/features/settings/account/ | 账户、头像与仅存内存的改密表单 |
| src/layouts/SettingsFrame.tsx | 设置布局、主题、分类、页面焦点与安全返回 |
| src/App.tsx | 登录态、顶层路由和登录后页面组合 |
| src/pages/LoginPage.tsx | 登录、注册和验证码 |
| src/components/AppShell.tsx | 登录后产品壳、导航、主题、设置和退出 |
| src/components/ActionCenterPage.tsx | 今日行动中心 |
| src/pages/SchedulePage.tsx、src/components/CalendarView.tsx、ScheduleSidebar.tsx | 日历、日程和分类 |
| src/components/ReminderPage.tsx | 周期事务、完成和提醒历史 |
| src/components/AiSchedulePanel.tsx、AiImportPage.tsx | 普通 AI、天气和待确认导入 |
| src/components/NoteBoard.tsx | AI 记事的 CRUD、颜色、完成、原位提示词优化/撤回、事务合并和导出 |
| src/components/DailyReportsPage.tsx | 日报列表、独立阅读页和显式重发 |
| src/components/ResearchPage.tsx | 研究历史、观点提案与用户确认界面；不启动真实 Agent |
| src/components/LibraryPage.tsx、library/LibraryDetailPage.tsx | 知识库列表与异步阅读、评论、版本 |
| src/pages/ToolsPage.tsx | 登录后的挂载应用菜单；不加入产品顶部导航 |
| src/features/settings/ | SettingsWorkspace、账户级 SettingsState、领域分区与统一设置搜索；旧 components/settings 已删除 |

当前登录后页面路由包括 /today、/schedule、/assistant、/reminders、/reports、/reports/:date、/research、/library、/library/:id、/tools 和 /project；/import 为独立页面，/assistant?tool=email-import 兼容跳转到 /import；未登录时使用 /login。头像菜单的设置进入独立 /settings，账户进入 /settings/account；旧账户 ID 经 moduleSettingsPath 定位新页，改密 ID 自动展开表单。其他分类均使用 /settings 下的 canonical 路由；旧模块入口仅重定向，不再保留旧容器。Tools 仍从头像菜单或设置进入，不加入产品顶部导航。

设置 Frame 的返回地址仅接受同源站内路径；从业务页打开后经过设置首页/账户仍保留来源，显式返回恢复头像入口焦点；同一次设置访问中的跨分类链接继续保留来源。AuthProvider 统一管理身份。退出、已确认的会话失效或跨标签页换号清理当前账号草稿并卸载页面。版本标识、凭据快照与取消信号共同阻止迟到响应恢复旧账号。临时网络失败保留 token。改密输入不入 local/session storage、URL、日志或共享草稿，离开/取消即卸载。

### 前端加载边界（Phase 2，0.21.1-260915.1408）

App 保留登录、产品壳和 Today；SchedulePage、AiAssistantPage、ReminderPage、日报页面、LibraryPage、SettingsWorkspace、HelpPage、AdminModal 通过 React.lazy 加载，FeatureBoundary 提供等待、失败与刷新入口。仍使用弹窗的业务保留等待取消、Escape 和焦点返回；设置本身为独立路由。

- CalendarView 与 Today 共用 calendar/ScheduleFormModal、ScheduleDetailModal、schedule-types、schedule-presentation；共享层不得反向引用 CalendarView 或 lunar。
- LibraryPage 负责列表；library/LibraryDetailPage 负责阅读、评论和版本。仅出现公式节点才导入 katex-renderer（含 KaTeX CSS）；Mermaid 仍按内容动态导入，保留源码和异步取消保护。
- Library/Admin 专属 CSS 跟随功能加载；Settings 沿用自己的样式。Phase 5 将其余样式按原顺序拆到 src/styles/，index.css 仅负责导入；这些公共及混合规则继续全局加载。
- 路由、API、数据库和业务确认合同保持原有语义。证据与边界见 [Phase 2 验收](archive/engineering/PHASE2-FRONTEND-LOADING.md)。

## 3. 后端

Phase 4（`0.21.3-260915.1936`）后，server/index.ts 保留 CLI 与测试兼容入口；直接执行时先加载配置，再交给 runtime 启动。server/app.ts 的 createApp(deps) 是无配置/数据/定时器/监听副作用的独立工厂，负责 HTTP 中间件顺序。server/runtime/ 拥有配置、四库初始化、监听端口与六组后台任务的 start/stop（原五组加 CalDAV）。

同名定时任务运行期间丢弃重叠触发，其余任务仍可并行。停机先撤销调度再等待已接收的工作结束。跨重启的投递去重仍由各队列的持久领取状态负责。

大请求按入口设置预算。记事、附件和 AI 导入在登录及资源归属校验后解析，JSON 上传共用四个处理名额，每账号一个，收取正文限两分钟。备份恢复先校验权限，二进制上传限 600 MiB、单并发和十分钟，使用独立临时目录并在完成或断开后清理。预登录 OAuth 仍接受 JSON 与表单，两者限 32 KiB。MCP 先验 Bearer，再读取最多 1,000,000 字节，工具调用继续按 scope 授权。

Phase 5 后，server/routes/ 拥有全部领域 HTTP 处理器，包括日程、周期事务、完成、AI、settings/admin 和备份。server/application.ts 仅组合中间件、路由、健康检查及运行时依赖。四 store 仍是进程级单例；多数据目录测试使用独立进程。

### 后端模块依赖

`server/database/connection.ts` 与凭据查询共用 `database/workbuddy-key.ts` 的封装逻辑，建库时不装入账号查询。统计、日程上下文和主动建议直接使用 `schedule-time.ts`，不经通知调度器。知识库只经 `experience-read.ts` 检查经历归属和读取导出，写入仍由经历服务负责。原服务的公开导出保留。

`html-escape.ts` 只转义 HTML 特殊字符。库文、日报、摘要各自保留解析规则、可信内容边界和布局。独立渲染器不反向导入 Markdown 分发入口。

### 可选能力的首次加载

`server/runtime/optional-module.ts` 共享模块的装入结果。多个调用可等待同一轮加载，单个调用取消只结束自己的等待。每轮默认限时 10 秒，失败后可由新请求再次尝试。超时不会停止原生 import，迟到结果不能触发业务或覆盖下一轮。只返回能力级错误，模块装入成功不代表账号授权或外部服务可用。生产依赖仍按锁文件完整打包。

- WorkBuddy 在实际生成或目录缓存未命中时装入 SDK。等待前后核对当前账号、凭据版本和授权代次，取消后不新建请求。目录会话在成功、失败或超时后关闭。
- 个人邮箱和导入共用 IMAP 与 MIME 模块，按各自设置创建连接。个人邮箱在模块加载后、连接、锁箱、检索和取信之间、登出返回后复核账号、启用状态和凭据。换绑或撤权后只允许释放锁和退出连接，本轮摘要不返回旧内容。导入模块或构造失败同样释放轮询标记。SMTP 配置仍从启动环境读取，首次发送先准备传输，再执行队列提交前的同步复核，之后直接交给传输。后台任务显式启用时仍须配置 SMTP，发件人、授权和回执规则不变。
- 图片处理在有图且通过各入口的前置检查后按需加载 `sharp`，共享工厂，每张图仍单独检查大小、像素和允许格式。头像、记事、经历、打卡、附件、能力探测及日报媒体和渲染各自保留处理规则。
- 日报 R2 在首次读写或移除对象时装入 `digest-r2-client.ts`。只共享模块，每批独立创建客户端并绑定该批配置。同批初始化失败沿用失败结果，新批可重试。无对象操作时不装入 S3 SDK。对象命令按[图片存储和回退](CHATGPT-WORK-CLOUD.md#照片许可存储与回退)计时，截止后忽略迟到结果，回收未读或中断的流。本地媒体和云端获取仍按各自的完整性规则处理。
- Android 推送只在服务已配置、允许写入且有可处理的到期项时加载 Firebase Admin。先装入 SDK 代码，再逐条复核设备、归属、有效期和静默设置。加载本身不领取任务或读取服务账号文件。加载失败仍按配置异常处理，未交给推送服务。注入的合成发送器不需要 SDK。

认证中间件先解析登录身份；业务接口使用当前用户 ID 查询或写入数据。管理员接口额外检查管理员角色。外部日报接口使用独立的按账号绑定令牌，权限与登录会话分开。

挂载工具保留现有 API 的 Bearer JWT 认证，同时为原始 HTML 页面和资源使用同一 JWT 派生的 `HttpOnly`、`SameSite=Lax` 页面 Cookie。登录/注册写入该 Cookie，`/api/auth/me` 为已有 Bearer 会话补写，退出接口清理；Cookie 校验仍检查账号禁用状态和 `auth_version`，不会替代 API 鉴权。

### 账号密码与登录失效

`src/services/json-client.ts` 只接受本站 `/api/` 下的小型 JSON 请求，禁用自动跳转和缓存，不自动重试或注销。保留 HTTP 状态、可选错误码和旧版 error 文字，区分 401、403、冲突、限流、服务不可用、网络中断、格式错误与主动取消。上传、备份、下载、流式响应及退出时的 keepalive 仍有各自的请求和消费方式。

`session.ts` 校验登录与注册返回的身份和凭据，改密要同时收到成功和重新登录标志。只有当前会话的身份检查或改密收到带有可识别错误的 401/403，或改密收到 409 与 `ACCOUNT_CHANGED`，才按会话失效处理。凭据没换但完整身份 ID 改变时也中止原会话。普通功能拒绝、登录失败、非 JSON 网关页面及暂时故障均不清空存量凭据。缺失身份时不开放受保护页面。

设置绑定原账号并在发起、接收、解析正文及写回资料或通知快照前核对身份。分类离开取消本页请求，跨页共享的资料和通知草稿随账号卸载。通知 PUT 成功后再次 GET，回读不能丢掉已经见过的已知字段。旧 PUT 可只回显有效偏好。Cloud 资料仅接受预期版本加一的保存结果，冲突保留两个区域的草稿。取消不能撤销已提交的服务端操作。

`POST /api/auth/change-password` 仅接受 Bearer；目标来自认证身份，忽略请求中的账号 ID。body 为 currentPassword/newPassword，成功返回 success/reauthRequired，不签发新 JWT，并清除当前 Tools Cookie。`utils/password-policy.ts` 为注册、发送注册验证码、改密及对应客户端共用的新密码校验：至少 8 位、不超过 72 个 UTF-8 字节，不 trim/截断；已有账号登录及历史较长的当前密码保持兼容。错误当前密码、无变化或输入不合法返回 400，不退出当前账号；并发凭据/禁用变化返回 409，认证无效仍是 401。进程内限流为每账号 5 次/15 分钟、每 IP 20 次/15 分钟，超限 429 携带 Retry-After。

`account-security.ts` 在异步验证/哈希之后，用用户 ID、旧 hash、auth_version 和 enabled 条件做一次 CAS；password_hash 与 auth_version 同步更新，沿用 `withPersistenceTransaction` 的写盘恢复记录。写盘异常返回通用 503，不回显密码、hash 或内部磁盘错误；事务提交点之前失败/进程中断恢复旧凭据，回滚无法完成时保留恢复记录并阻断数据访问。提交点之后中断则重启读取新凭据。浏览器若没有收到明确结果，提示重新登录核对，不能将网络失败视为密码一定未改。登录在异步 bcrypt 后再次核对凭据版本，避免用旧比较结果签发新权限。

成功后所有旧 Orbit Bearer 和 Tools Cookie 在下次鉴权时失效；包括当前浏览器/WebView 登录。普通退出只退出当前浏览器。独立 Cloud OAuth access/refresh、日报只读令牌、知识库发布令牌和 ChatGPT 凭据不被改密撤销；没有新增 session/refresh 体系或 schema migration，也不承诺强行取消已开始的普通业务请求。既有 Android 认证版本防护自然生效，重新登录及既有设备绑定流程沿用，FCM/AlarmManager 核心未改。

应用代码回滚必须保留最新 data、密码 hash 和账号版本，不得恢复旧数据库来撤销改密。账号业务备份恢复与维护模式的完整系统快照恢复沿用原合同；完整历史快照会恢复当时的账号凭据，不属于普通代码回滚。本次失效保证针对保留当前安全数据的运行/代码回滚，不承诺跨历史数据库快照维持撤销。安全结果日志只记录账号 ID、事件与结果码；日志写入失败不改变已经提交的密码结果。

领域路由保持已有认证、所有权及 Phase 3 可靠写入协议；固定路径先于参数路由，SPA fallback 最后安装。关闭 runtime 会停止新调度并等待在途 HTTP 与后台 Promise；外部服务超时和强制终止的边界见 [Phase 4 验证记录](archive/engineering/PHASE4-APP-RUNTIME-ROUTERS.md)。

Phase 5 的所有权、等价性和迁移验收见 [Phase 5 验证记录](archive/engineering/PHASE5-DOMAIN-BOUNDARIES.md)。

### 挂载工具边界

`protected-tools/manifest.json` 是工具菜单的清单来源；`GET /api/tools` 只在 Bearer 认证后返回当前启用工具的 `slug`、标题、说明、路径和 `kind=mounted`。原始 HTML 放在 `protected-tools/<slug>/index.html`，由 `/tools/<slug>/` 的专用门禁在主站静态资源和 SPA fallback 之前交付。未知 slug、路径遍历、资源目录和 fallback 均不能绕过门禁；工具响应使用 `private, no-store`。

工具路径使用独立 CSP profile：默认挂载工具允许其受审阅 HTML 所需的内联脚本；支付宝规划器仅额外允许 `https://render.alipay.com` iframe。图表随受保护工具分发，使用 npm `plotly.js-basic-dist-min@2.35.2` 的原始脚本与 MIT 许可，第三方声明来自同版 `plotly.js/dist`。更新时核对两包脚本哈希一致并同步许可。图表加载或绘制失败时保留策略、明细及自检结果。主站的 CSP 不放宽。三个初始应用继续使用浏览器 `localStorage`，扑克牌档案和支付宝参数不会按账号同步。

这条路径只适合本人控制或已经审阅的 HTML。由于它们仍处于同域，受信任的应用脚本可以看到浏览器本地存储；它不是第三方插件沙箱。未来若要挂载不受信任的代码，必须改用独立 origin 或更严格的沙箱边界。

### 系统告警首批站内反馈

在唯一主站同时启用 `ORBIT_SYSTEM_ALERTS_ENABLED` 和站内调度后，关键 API 以请求 ID、固定路由和完成耗时作轻量采样。两段 5 分钟窗口各满 30 个样本且 P95 超过 1500 ms 或 5xx 达 5% 会触发统计型 P1。同一关键操作最近 10 分钟内三个独立的至少 2 秒慢样本可触发操作型 P1。同一已有操作 ID 避免重复计数，两个规则共享同一路由事故状态。观察到三次独立健康操作且异常窗退出后记录恢复，默认静默 30 分钟。P2 记录事件循环长时间等待。事件文件在运维状态目录有界保存，仅含受控字段。

`GET /api/system/events?id=<事件 ID>` 只向有效管理员公开。P1 和恢复通过现有站内投递，收件方由 `ORBIT_SYSTEM_ALERT_ADMINS` 明确配置且开启站内通知。对话按事件 ID 或选中的通知取得当前有权查看的结构化事实。投递先持久化事件，与 AI 是否生成解释无关。外部 P0、四层监控面板和完整性能归因按专项计划后续交付。

## 4. 持久化

Daily Digest V2.5 使用原活动库中的 `digest_v2_runs`（账号/日期/输入快照/版本与诊断）和 `digest_v2_artifacts`（账号/日期/模式/内容哈希唯一的冻结产物）。`daily_reports`、通知、认证与备份入口复用；Shadow 不写正式表。快照七天过期，长期诊断不保留邮箱正文。媒体采用内容寻址字节：独立隔离服务的 Shadow 经测试 R2 并留本地镜像；正式服务可显式让 Shadow 与 production 使用原媒体目录的持久公开路径，另有 R2 选项。文章来源/许可保留在账号产物引用中。账号恢复重映射运行与产物 ID，跨账号恢复不允许沿用旧输入运行。具体发布状态、失败恢复、媒体生命周期及限制见 [V2.5 合同](CHATGPT-WORK-CLOUD.md#daily-digest-v25隔离新版合同)。

Daily Digest V3 Core 的四类事件记忆实体、三个引用表和 D09 本地冻结引用表已增量加入同一个 `activity.db`，由 `activity-store.ts` 接入 `digest-v3-store.ts`；D07 登录态路由提供受控提交、按截点分页历史和精确预览，D09 增加按本地日报具体版本的冻结和读取，没有 Work/MCP 写入、自动分类或正式发布接入。D13 研究详情可按登录账号读取其绑定的精确修订和来源。账号引用使用复合外键，封存版本和冻结记录禁止原位更新。全站数据库快照包含 V3 表；账号级备份当前保存八组行，恢复时校验引用，同账号合并或替换，跨账号重映射 V3 ID、引用与日报版本键。旧七组备份可合并，但不能替换已有冻结记录；完全不含 V3 的旧备份不能替换已有 V3 数据。字段、迁移与验收边界见 [V3 Core 合同](DAILY-DIGEST-V3-CORE-CONTRACT.md#d09-第一步人工核验引用冻结2026-09-28)。

D13 Research/Thesis 在同一 `activity.db` 增量保存运行、草稿及用户确认版本，由 `digest-research-store.ts` 接入现有可靠写回和账号备份。`routes/research.ts` 仅提供登录态当前账号接口，`/research` 只读历史并提交明确观点决定；未对 Work OAuth 或日报只读令牌开放写权限。触发 Workspace Agent 目前只有合成协议测试，不在运行路径。合同与受限项见 [研究与观点](DAILY-DIGEST-RESEARCH-THESIS.md)。

`server/db.ts` 保留兼容导出。`server/database/store-connection.ts` 统一四库的 sql.js 连接、语句释放、写入计数与快照重开设置，持久化决定仍由 `server/persistence.ts` 负责。`server/database/connection.ts` 负责 chat 初始化、历史兼容与备份副本，`schema.ts` 和 `migrations.ts` 按原顺序建表和升级，`queries/` 按领域组织查询。其余三个 store 保留领域边界。服务启动和发布没有原生引擎开关。

`openCopy` 借用调用方的完整镜像或指定字节区间。交给 sql.js 前先用普通 `Uint8Array` 视图限定范围，使库内的 `slice()` 复制页内容。直接传 Node `Buffer` 会让 `slice()` 共享原内存。打开后，两份副本与原始输入可以分别修改。迁移前封装、备份去除移动推送信息及恢复写回执都只能改变各自的输出。

替换已初始化的非空库前，候选库须能读页头、完成连接设置并通过 SQLite 的 quick_check。候选失败保留原句柄，首次启动仍走原有恢复与迁移流程。sql.js 导出会重开连接。已启用的连接若在导出或恢复连接设置时失败，服务会停止访问数据库，避免关闭外键或安全删除后继续写入。保留原件、核对日志和提交回执，排除故障后按恢复流程重启。

数据层使用 sql.js。服务启动时把 SQLite 文件加载到内存，业务修改后导出并写回 data/。提醒任务每分钟检查 AI 草稿和日报快照。两条过期清理语句分别在实际修改记录时才写回 activity.db，空扫描不导出数据库。若新增触发器或其他间接写入，须重新核对这一条件。当前主要文件为：

- chat.db：用户、会话、消息、AI 配置、记事、账号私有知识库、偏好与令牌哈希，以及 OAuth、Cloud Context/活动输入和媒体批次元数据；经历复盘使用独立的 `library_experience_sessions/images`，知识版本可保存元数据快照。知识正文以 Markdown 为 source，HTML 按读取时安全渲染。日报正文不在此库。
- schedule.db：日历、分类和日程。
- reminder.db：周期事务和提醒配置。
- activity.db：`daily_reports` 日报正文和来源/投递状态、通知队列、完成记录、AI 导入草稿、附件元数据及 V3 事件记忆表，由 `activity-store.ts` 管理。

数据库文件、附件、日报媒体、备份和日志都是运行时资产，不能提交 Git。备份服务在导出和恢复时处理四个数据库及允许的附件/媒体内容；恢复前必须检查版本、冲突和快照路径。

启动发现非空 `chat.db-wal` 时暂停。停写后用 `scripts/reconcile_chat_wal.py --output` 将完整 WAL 视图导出为源目录之外的新快照，保留原 DB、WAL、SHM。完整性检查、全部提交帧和快照对照都通过后才发布候选。工具拒绝 `--apply`，源库替换需另行批准。

全站 v2 快照保存四库、`attachments/`、`daily-report-media/`、CalDAV 账本和控制文件及 `.orbit-secrets/` 凭据密文。认证加密的归档包含逐文件路径、大小、SHA-256、两把密钥的非秘密标识及版本和恢复依赖。独立扫描数据目录发现未归类文件、符号链接或清单不一致时停止发布。日志、运维记录、旧快照、探测产物及已退出的恢复暂存件由各自流程保管。设备和投递状态沿用 Android Push 的恢复排除规则。部署配置仍由独立部署备份负责。密钥交付及旧快照的恢复边界见 [全站恢复说明](USER-GUIDE.md#11-备份与恢复)。

全站恢复校验文件、数据库完整性和归档声明的 Orbit 凭据密钥后，暂存新数据、保存目标的恢复前快照，再使用同一份启动恢复日志切换四库与各文件目录。成功切换后 CalDAV 停用待复核。用户备份保持账号范围，包含该账号的记录、附件和所引用的新版日报媒体字节。Phase 3 为四库提供原子替换，并为完成、AI 确认和用户恢复提供同步跨库提交及启动 undo 恢复。chat.db 的 operation_results 保存按账号隔离的确认结果。未包装的多步业务以及多个进程或容器中的写入者仍需要停写协调。协议、故障证据、平台限制与降级步骤见 [Phase 3 验收](archive/engineering/PHASE3-PERSISTENCE-RECOVERY.md)。

### 提交点与结果查核

业务事务回调必须同步返回。记事合并与资料库批量变更使用和跨库写入相同的内存保存点与延迟保存，避免普通写入触发 sql.js 在事务中导出重开。可识别的异步函数、生成器不能进入事务。普通函数若返回 Promise 或 thenable，则撤回同步部分。事务返回或抛错后，继承该作用域的异步任务不能重新读写正式库、申请写入许可或落盘监控文件。准备语句同时校验创建和调用作用域，保留释放接口。

此约束覆盖应用的存储入口。绑定函数或代理可能在返回 Promise 前执行，外部事件监听器也可能在另一调用者的上下文中运行。网络、任意文件等副作用无法靠内存保存点撤回。事务内只做同步数据库操作，异步任务须在提交后由外层显式发起。

全站快照的归档内容仍为 v2。本地新文件名含 12 位发布代次、UTC 时间、快照 ID 和密文 SHA-256。生成时先校验已同步的暂存文件，改名后再核对正式文件。列表按文件标识和变更时间复用校验结果，下载与 OSS 上传另验实际读取的字节。旧文件名仍可读，历史文件名没有密文摘要。未核验、零字节或链接文件不得下载、上传或挤占有效轮换名额。

单写者在当前备份目录内按代次保留最新七份系统快照，新格式排在旧时间戳文件之前。配置 OSS 后尚未标记上传成功的快照额外保留。恢复只在提交并清理决定后轮换，在提交前和清理旧副本前分别核对安全快照。已提交后遇到轮换或复核失败，发出警告并保留该代全部恢复前副本。

全站恢复日志 `.system-restore.json` 使用 v3，归档仍为 v1、v2。v3 校验和覆盖操作 ID、本次独立代次、归档版本、阶段及全部目标的路径、原始状态和前后摘要。幂等重试保留操作 ID，生成新的暂存和撤回路径。v2 归档必须具有四库、附件、日报图片、CalDAV、凭据共八项目标。v1 保留四库及附件，按归档决定是否替换媒体和 CalDAV，不替换凭据目录。

暂存前从解码后的预期字节计算目录摘要，包括设备信息剔除、恢复回执和暂停后的 CalDAV 控制文件。先比对暂存内容，再保留恢复前快照。发布决定时回读日志，激活后先核对新旧镜像再提交。启动撤回时先核对暂存副本，移除决定前复核所有目标。校验和用于发现内容损坏，不能证明记录来源可信。旧数组和旧 v2 日志缺少归档版本。目标范围不明、代次混杂或副本相互矛盾时停写并保留现场，旧数组中缺乏摘要的被替换文件另留副本。

跨库事务用 `.persistence-undo.json` v3 记录一次写入涉及的所有库，校验范围包括有序目标、代次、操作 ID、阶段和前后摘要。先发布带旧镜像的 `prepared`，再把该文件的 SHA-256 单独写入 `.persistence-undo.active`。两者分别同步后才能替换数据库。两份文件使用独立存储，原位覆盖任一份不会同时改变另一份。每次替换均校验暂存文件、同步文件与父目录并回读目标。直接单库写也验证暂存和替换结果，但没有跨库撤回日志。

核对全部新镜像后，用同代 `committed` 原子替换主日志并同步父目录。它保留准备阶段的摘要。清理时先复查决定与数据库，再移除见证，复核整组后移除主日志。重启时，见证匹配的 prepared 可从旧新混合状态撤回，committed 只接受全部新镜像。缺少见证时，prepared 必须全旧，committed 必须全新。只有见证、两者冲突、目标不符或与全站恢复同时在途均停写。无版本映射与合法 v2 日志仍按原格式恢复，旧格式无法追溯证明当时的完整清单。

这些检查依赖单写者和文件系统的原子替换语义。校验和不保证来源可信，也无法发现主日志和见证同时丢失或整个目录被回放。不能把旧程序直接指向带未决记录的目录。

清理 undo 日志失败时，已确认的提交事实仍成立。较新的代次需要等旧日志清理完成。原子替换后同步失败返回 `durability_unknown`，由同一个维护状态进入停写，重启后按磁盘代次判断。全站恢复先同步暂存树、保存旧目录名并同步，再激活新文件及提交恢复决定。恢复标记删除后的目录同步失败也返回 `durability_unknown`。重启看到已提交的标记或已经清理的标记都保持新视图。平台边界见[运行维护](DEPLOYMENT-PATHS.md#应用维护与数据目录锁)。

AI 计划与导入确认分别使用原计划 ID 与导入 ID，通过 `GET /api/operations/ai-plan/:id` 和 `GET /api/operations/ai-import/:id` 按账号查核。新操作在既有 `operation_results` 中持久保存输入摘要及预备回执，最终回执同业务文件一起提交。相同 ID 的不同输入返回 409。旧回执缺摘要仍可查询。回执缺失表示结果未知，明确的 `uncommitted` 需要已记录的预备回执与完成日志查核的存储。全站恢复接受 UUID 格式 `Idempotency-Key`，响应头为 `X-Orbit-Operation-Id`。管理员通过 `GET /api/admin/backups/restore/:id` 查询同一恢复；切换后使用恢复数据中有权限的账号。后续恢复到更旧归档可能不含原有回执。

#### OSS 系统快照上传

四项 OSS 配置均为空时只做本地备份。缺少部分配置时，要求离机的快照回执为 `degraded`，本地仍保留待传副本。上传按发布代次处理，旧格式排在带代次的文件之前。沿用普通 `Stats.mtime` 的 UTC 日期作每日键，每月首日另写月键。单个 PUT 最多等待 120 秒，清理 DELETE 15 秒，一批 290 秒。等待完整成功响应，只有 DELETE 接受 404。管理员断开后取消该请求的在途同步。每一步复核本地快照、配置、写入许可和标记。定时重试沿用同一进程的断点，不把调度位置当成成功证明。

只在全部操作确认后原子写入 `.oss-uploaded`，沿用无换行的 24 字节 UTC 时间。改名后目录同步失败标记为结果未知，需核对。异常标记和已被同日新代次超越的旧文件保留待查。轮换为未结的同日旧文件另保留最新已确认的快照和标记，损坏标记不能替代该证据。仅单写者可用。本进程拦截对同日较新已交接副本的倒退覆盖，重启后内存记录不在。远端没有条件写保证，未见本地标记也不能推断远端未收到。跨保留期补传可能留下到期对象，回退或人工隔离前需核对远端与本地同日及月初各代次。

### 管理员账户删除与数据清空

删除账户会移除身份、账号邮件验证码、日报读取令牌和所属业务。清空账户数据保留身份、密码、认证版本、角色、禁用状态、正常的默认解析模型、管理员 API 共享资格和原有日报读取令牌。两者均移除目标账号的应用密钥、连接、授权、邮箱接入和业务数据。两者在同一事务内显式删除 `orbit_profiles` 的目标行并解除头像引用。该表只存头像附件 ID，历史无外键数据库采用相同合同。头像文件按附件引用规则清理。全局邀请码、系统凭据和其他账号的数据沿用原有归属。

管理员操作在 1B.2 独占停写内重新校验操作者、目标和确认邮箱，创建 1B.1 全站安全快照，再用 1B.4 统一提交 `schedule.db`、`reminder.db`、`activity.db`、`chat.db`。现有 `operation_results` 将操作者、操作 ID、输入摘要和清理清单与业务数据一起落盘。接口接受 UUID `Idempotency-Key` 并返回 `X-Orbit-Operation-Id`。相同 ID 的目标、动作或确认邮箱发生变化时返回 409。操作仍未知时先查询 `GET /api/admin/account-operations/:id`。该入口要求原操作者仍有管理员权限。缺少回执表示结果未知。

提交后在同一写入许可下清理文件。专属附件须直接存放在保存时使用的规范化用户目录内，计划记录目录与文件身份，续跑前再次核对。其他账号目录、归属冲突及缺少目录身份的旧待清理回执进入人工复核，保留文件原位。存活的业务引用覆盖聊天消息、记事、经历、头像、打卡和日报媒体用途。目标目录内被其他账号引用的共享文件继续保留。文件类型异常、符号链接或路径越界保留并登记。清理错误保持数据库提交语义，回执显示待处理和统计。原请求可安全重放，也可使用 `POST /api/admin/account-operations/:id/cleanup` 只续跑文件阶段。历史孤儿保留。

### 维护模式与单写者

主服务在导入写入型应用模块和初始化四库前取得真实 `DATA_DIR` 的唯一写入租约。进程使用同卷硬链接原子发布不可变租约代次。下一代来自已明确释放的持有者，或经同机、同进程身份空间与启动身份核实已退出的持有者。Linux 校验 PID namespace、系统 boot ID 与进程启动 ticks，macOS 校验系统与进程的启动时间。同一 PID 的进程 token 可区分本进程已持有租约与上次进程的遗留租约。仍活跃、身份无法确认、异机未释放、旧格式或损坏记录会阻止启动。租约记录放在 `DATA_DIR/operations/data-writer`，在运维目录中保留历史代次。

维护进入时先关闭新 HTTP 写入和后台任务领取，停止周期任务，再等待已接纳的请求、Worker 及外部调用到达结算边界。HTTP 客户端断开后，服务端处理器的 Promise 仍参与排空。普通业务返回 503 `ORBIT_MAINTENANCE`，健康检查及已登记的只读管理查询仍可用。排空超时或关键检查失败进入 `FAILED_SAFE`。备份和恢复只在排空及核实租约后运行。成功恢复进入 `RECOVERING` 并正常停止服务，重启后仍遵守维护标记。人工恢复写入时先验证存储，再恢复调度与队列。摘要与 Research 等低层事务在首次内存修改前取得写入许可，事务及存盘一起参与排空。SMTP 或 FCM 已接受但本地回执失败时，本进程保留领取态，避免立即重投。异常退出后，启动阶段把邮件、Android Push 与周期提醒遗留的领取态标记为 `failed` / `process_interrupted`，按原投递身份、重试次数、退避和适用的过期规则恢复。D04 接受跨进程极少量重复以减少漏发。

1B.2 的停写门禁覆盖本服务进程及所有遵守租约的启动入口。独立运维迁移、跨主机文件移动和不遵守租约的外部写入应先另行停写。管理员操作、平台与故障处理见 [运行维护](DEPLOYMENT-PATHS.md#应用维护与数据目录锁)。

## 5. 领域边界

### 记事图片与草稿合同

`chat.db` 的 `note_images` 登记账号图片，`note_item_images(user_id,note_id,image_id,position)` 保存有序关联；元数据和字节复用 `activity.db` 附件与现有内容寻址存储，不加入聊天的 `orbit_attachments`。增量建表前快照既有数据库。`POST /api/note-items/images` 接受 JPEG/PNG/WebP base64，检查签名、10MB/40Mpx上限，sharp 旋转/压缩至最长边2048并移除元数据；认证 GET/DELETE 检查账号。DELETE 只接受无人引用的图片。上传前独立清理超过24小时的未绑定图片，不使用聊天清理规则。

记事 POST 默认将纯文字按行保存，`contents: [text]` 保留内部换行并保存为一条。图文或仅图片为一条。单条新建、编辑及合并最多 1,000,000 个 Unicode 码点，批量仍最多 100 条、合计 20,000 字符。仅新建及编辑的 JSON 请求体上限为 12 MiB，覆盖旧正文校验与 JSON 转义开销。

POST/PATCH 兼容 `imageIds`，一条最多 3 张、合计 20MB，沿用账号配额。编辑可提交 `imagePlacements: [{ id, textOffset? }]`。可选位置是去掉首尾空白后正文的 UTF-16 下标，不能落在代理对中间。无位置的旧图片仍显示在文末。图片编辑必须提供 `expectedRevision`；正文及关联在事务内提交，慢优化或编辑不能覆盖新图文。废纸篓保留图片，合并按目标、来源顺序拼接正文和位置并去重，超限整笔拒绝。永久删除只清理没有任何记事引用的文件。

阅读态拖到卡片继续立即追加文末图片。编辑态在落点暂存图片，确认后与正文一起保存，取消时清理未绑定图片。版本冲突和上传失败保留当前编辑内容。含正文插图的卡片暂停 AI 优化，现有纯文本优化保持独立限额。

格式1加密用户备份的 `noteImages` 保留图片顺序和可选 `text_offset`，跨账号重映射记事和文件 ID，恢复缺图返回 `PARTIAL/missingNoteImages`，仅图片记事可恢复。长文完整恢复，备份超限或位置无效时明确拒绝。合并保持已有卡片的图文编辑，旧备份缺少关联字段时禁止替换已有图文，只允许合并。新增位置列前保留数据库快照，用户恢复前保留安全副本。普通 TXT/CSV 导出正文和换行，复制图文按正文位置输出图片。

前端 `composer-draft.ts` 同步内存及按账号/会话的 `sessionStorage`，兼容旧文字缓存。提交捕获来源和修订，成功消费对应版本；较新的文字保留，已提交图片从新草稿移除。切走后的成功响应仍消费原草稿，列表刷新不决定保存成功。退出清理账号缓存。`note-clipboard.ts` 单个ClipboardItem提供经转义的HTML（图片内嵌字节）和纯文本，独立PNG复制另用image/png；不保证目标应用保留图片，失败使用原生模态预览复制。

ClipboardItem 的多种 MIME 是同一条内容的可选表示，目标应用决定读取哪种；设计参考 [W3C Clipboard 工作草案](https://www.w3.org/TR/clipboard-apis/) 和 [WebKit Async Clipboard 说明](https://webkit.org/blog/10855/async-clipboard-api/)。点击时立即调用 write，图片准备以 Promise 数据交付，避免先异步读取丢失用户激活；真实 Safari 兼容性仍需设备验收。

| 领域 | 前端入口 | 后端入口/服务 | 关键规则 |
| --- | --- | --- | --- |
| 认证与账号 | LoginPage、useAuth | auth 路由、db | JWT 与账号状态；所有数据按用户隔离 |
| 日程与分类 | SchedulePage、CalendarView | schedule-store、日历 API | 日期、时区、冲突和分类逻辑可测试 |
| 周期事务与通知 | ReminderPage、ActionCenterPage | reminder-store、notification-service、scheduler | 月末兜底、逾期完成、免打扰和失败重试 |
| AI | AiSchedulePanel、AiImportPage | AI 服务、ai-plan、ai-import-service | 生成计划不等于写入；必须用户确认 |
| AI 记事 | NoteBoard、NoteImages | note-item-service、note-image-service | 图文独立于聊天；有序图片关联和文字事务保存；废纸篓保留引用，合并超限原子拒绝；TXT/CSV 是文字导出 |
| 知识库 | LibraryPage | library-service、library-markdown、library publish API | 普通文章由 V2 本地加工、服务器只读呈现、评论、版本、关系原样保存和安全 Markdown |
| 经历记忆 | library/ExperiencePage、ExperienceDetails | experience-service、experience-ai、routes/experience | 独立复盘与按需联网、可编辑草稿、确认后存正式经历；普通 Chat 不召回，合同见 [知识库](LIBRARY.md#经历记忆) |
| 日报 | DailyReportsPage | daily-report API、模板、media service、delivery policy | Local/Cloud 按来源和内容哈希保存；媒体先校验/托管；来源设置决定 `RECEIVED` 或 `CANDIDATE` 及邮件入队 |
| 完成和附件 | ActionCenterPage | completion、attachment service | 所有权、大小、MIME 和恢复边界 |
| 备份与管理 | Settings、AdminModal | backup-service、admin API | 高风险操作确认、快照和回滚 |

## 6. 日报 V2 跨项目流程

新新闻信息图由 `digest-v2-visuals.ts` 使用现有 sharp 和随包中文字体绘制；`digest-v2-service.ts` 在账号/运行输入校验后保存原持久媒体与 run manifest 绑定。`daily_report.prepare_visuals_v2` 不发布或发信；后续发布仍检查正文/证据哈希、媒体文件哈希和逐条图门禁。外站照片审核不变，详见 [原创信息图合同](CHATGPT-WORK-CLOUD.md#每日新新闻的原创信息图准备)。

外部日报 V2 负责本地链路的采集、上下文、结构化生成、Validator、确定性渲染、本地媒体下载/校验和上传；Work Cloud 通过生产 MCP 读取输入并在服务端托管媒体。Orbit 负责令牌/OAuth 鉴权、根据调用身份固定 `local` 或 `cloud` 来源、媒体按内容哈希保存、日报按账号/日期/来源/内容版本幂等保存，以及按账号来源设置决定 `RECEIVED` 或 `CANDIDATE` 和邮件队列。Cloud `dry_run=true` 不写日报或邮件队列，`dry_run=false` 必须返回 `PUBLISHED` 才表示生产数据库已保存。

本地 NoSend、发布接口返回、QUEUED、SMTP accepted 和收件箱到达属于不同证据层级，不能相互替代。Local 发布阶段不抓取外站新闻图；Cloud 服务端可受控获取显式媒体，无批次时逐图 Best Effort，有批次时检查 READY、归属与完整性，正文完整性保持硬闸门。`dry_run=true` 不保存日报或队列，但可能托管媒体文件。不得把外部项目凭据或运行数据带入仓库。完整合同见 [Cloud 文档](CHATGPT-WORK-CLOUD.md)。

## CalDAV 全量单向边界（2026-09-19）

应用进程内纯读当前账号日历、已排期待办与权威当前周期，经共享服务手动/每5分钟投影到独立 CalDAV 集合；自动化默认暂停，需要范围确认与手机核心验证声明。原五组后台任务之外增加 caldav，复用唯一 worker 与关闭等待。账本v2分离目标身份/范围，保留既有资源键并备份迁移；只删除映射内对象。系统加密快照包含账本与控制状态，恢复事务包含桥接目录且恢复后暂停；Radicale 数据仍独立备份。完整配置、协议、恢复及未验证边界见 [CalDAV 合同](CALDAV-BRIDGE.md)。

## 7. 构建产物

Vite Web 构建写入 dist/。部署包还必须保留受保护工具的 `protected-tools/` 目录，它不属于 `dist/`，不能只上传前端构建产物。

## Tools 与提示词优化（2026-09-20）

Tools 的正式来源是 `protected-tools/manifest.json` 及各 slug 的完整静态目录（`index.html` 和附属资源），默认纳入源码、完整发布包及整站版本和回滚生命周期；不采用 Knowledge Library 的独立内容发布模式。`tools:check` 校验全部启用目录的文件集合、入口及逐文件 SHA-256，拒绝隐藏文件和链接。发布检查见 [部署路径](DEPLOYMENT-PATHS.md#受保护工具静态目录快传路径)。

`POST /api/ai/prompt-optimize` 仍保留为兼容性的纯优化接口：使用当前账号认证、凭据及首选模型，接收 `{ text }`，返回 `{ optimizedText }`；正文为 1–2000 字符，输出同上限，90 秒超时。该独立调用禁用工具、配置加载和会话持久化，不读取日程/知识库，不写业务或聊天历史。

记事板使用 `POST /api/note-items/:id/optimize` 和 `POST /api/note-items/:id/revert-optimization` 完成原位覆盖与单步撤回。`note_items` 的 `is_optimized`、`optimization_count`、`optimization_previous_content` 和 `content_revision` 分别记录当前撤回状态、成功优化累计次数、服务端私有的上一版正文和正文版本；对外 `NoteItem` 只返回前三者中的公开状态字段 `isOptimized`、`optimizationCount`、`contentRevision`，不暴露上一版正文。优化/撤回接口要求客户端提交 `expectedContent + expectedRevision`，并以单条条件 UPDATE 防止账号隔离、重复优化、重复撤回和异步慢响应覆盖新正文；每次优化尝试另有内部 `runId` 仅用于请求日志关联，不写入提示词或正文。`PATCH /api/note-items/:id` 的正文修改会清除当前优化状态、保留累计次数并递增版本；只改颜色或完成状态不会清除撤回。旧数据库和旧备份缺少这些字段时按未优化、次数 0、版本 0 迁移。

## Orbit 对话与操作合同

主对话按意图区分普通回答、先讨论和待确认草稿。`server/ai-chat-instructions.ts` 只拼接调用方已按账号、会话和上下文范围筛选的资料，没有读取权限或执行入口。前两种使用自然语言回复。只有草稿分支包含操作格式、目标日期、对象引用和联动规则，并保留一份结构示例。服务端继续校验模型输出和明确确认，提示词不能授予写入权限。

活动描述首次先澄清用途；同账号、同会话最近 30 分钟最多六轮未形成计划的成功聊天请求可承接排期意图。日期/时间补充、“单独建一条”“好的”及生成待确认事项等自然回复进入严格草稿协议；遇到已有计划、已执行、失败请求、取消或无关话题就停止承接，普通问答、附件和通知引用不授予操作意图。后续补充使用最近一次明确日期；未来排期的裸星期取今天或下次该星期，显式上/下/本周及只读查询保留原语义。所有正式写入仍须确认计划，不由聊天中的肯定词直接执行。

Orbit 使用现有 chat.db 和同步持久化事务，未增加数据库服务或框架。`orbit_conversations` 保存账号归属和会话标题；`ai_schedule_messages.conversation_id` 关联历史；旧记录首次访问时迁入默认会话。会话历史长期保留。普通请求使用当前轮最近 20 条、最多 12000 字符的历史，及本轮对象编号、附件和知识来源；当前账号事实、明确关联的附件或通知仍可用。本轮活跃草稿优先于普通历史；历史和知识资料不是系统指令，不能把历史计划视为已执行。模型查询关闭内置工具、继承配置、外部 MCP 和 SDK 会话持久化，仅注册 Orbit 进程内受控工具；只有本站认证服务可以在确认后写入事务。

`orbit_requests` 保存请求 ID、归属、输入、状态和结果。每账号一次执行一个 AI 请求；不同账号及短同步写操作可以并行。请求号在账号内唯一，重复提交返回原请求，号相同而内容不同拒绝。状态为 queued/running/completed/failed/cancelled/interrupted/partial；页面关闭不取消后台任务，显式取消会中止 SDK 并禁止迟到历史/计划落库。启动时 running 转 interrupted，queued 继续执行；失败或中断需要手动重试。该队列不保证外部模型的计费撤销，也不重放备份中的外部请求。

应用装配将 `ai-chat-command.ts` 注册为队列的业务处理器。HTTP、旧版等待接口和 SSE 只负责提交或观察。队列入队和重试共用每账号 20 条待处理上限，也都核验账号、会话、请求代次及凭据版本。旧请求被清除后，即使复用编号，原观察者也不能看到后来的结果。请求已受理但维护停写或执行器暂停时，旧接口返回 503、`accepted:true` 和原编号，客户端先按此编号回查。

输入记录与外部生成独立于最终提交。处理器返回同步收尾函数，队列在一个持久化事务中重新核对执行权及草稿版本、应用本轮计划交互、保存唯一对应的助手回复和引用、写请求结果及完成状态。不能确认终态时停止推进该账号队列，重新检查无工作进程的遗留记录。历史里已有对应回复的旧请求不能直接重试。

首个请求保存有效日期及目标日历，重试沿用已保存值。旧记录缺日期时按首次提交时间和所保存的时区恢复默认日期，缺日历时沿用个人日历。请求号冲突返回原有 HTTP 400 及 `REQUEST_ID_CONFLICT`。部分成功后的新草稿只包含失败项，第一次返回的操作键与刷新后相同。损坏的计划只让对应历史消息失去可执行草稿。

同一会话距最后一条用户发送或 AI 回复中较晚的一条满 30 分钟时，下一次发送冻结新的轮次起点。通知和主动提醒不续期。请求执行元数据保留起点，首条用户消息保存分隔时间，回复消息记录服务端开始处理到回复形成的耗时（不含排队）。重试和继续沿用原请求的轮次，旧消息照常分页读取。没有计时元数据的历史回复不显示推算时间。

活动描述触发服务端用途澄清时，回复元数据标记两条快捷回答。提交携带原回复 ID 和固定选项；服务端校验账号、会话、所属轮次及是否已发送过，同一请求号保留幂等。过期时请用户重新描述事项。草稿选项以原问题和原日期为锚，只走待确认协议；讨论选项只走普通回复。快捷回答不消耗编辑器里已有文字、附件或通知引用。

前端 useOrbitChat 用同步创建标记阻止新对话创建期间发送/重复创建，select 先更新当前目标引用，旧会话回调不能提交。页面对应显示创建进度；没有被接受的提交不会清空输入。正常模型请求运行不等于创建/切换，仍沿持久队列接收后续消息。

清空当前对话、清理主对话历史与删除子对话均走共享确认，确认后才请求接口。清理期间同步锁阻止重复提交与新发送，并使清理前的刷新响应失效；成功后更新本地空历史，后续刷新失败明确报告已清理、状态正在重连。取消请求保留持久状态并显示轻量“已停止”；失败和中断显示一次安全说明及重试，成功请求由关联的正式回复接替状态卡。

清空和删除在同一同步持久化事务内清理账号/会话所属的聊天附件元数据、消息、请求及处理步骤、活跃计划指针，queued/running 时拒绝。提交成功后只清除该会话的计划/请求缓存，失败不动缓存。清空保留会话、正式事务、记事及浏览器文字/记事图片草稿；聊天附件列表同步重置，未确认发送的重试编号失效。文件在事务成功后按共享引用清理，写入失败保留原记录和字节；若提交后文件删除失败，兼容响应增加 `attachmentCleanupPending: true` 并显示存储清理提示，不能把已接受的历史清空误报为整体失败。计划确认继续从所属账号的持久消息解析，清空后的缓存不能恢复已删除计划。

`DELETE /api/ai-chat/plans/:planId/operations/:key` 只移除 pending 状态的 create/create_recurring 草稿操作，必须携带正整数 expectedRevision；归属不匹配或编号不存在返回404，旧版本或非活跃/过期状态返回409。事务内保存新快照、正文说明和活跃计划指针，成功后更新缓存；剩余操作重新编号并递增版本，最后一项移除后保存空的cancelled终态，刷新/重启不复活。前端保存、移除、取消及确认共用同步锁。纯创建草稿不展示日程参考上下文；其他草稿只展示update/delete目标，历史读取及后续编号引用使用同一过滤规则，查询和正式执行结果保留原卡片合同。

| 接口 | 合同 |
| --- | --- |
| GET/POST `/api/orbit/conversations` | 当前账号会话列表/创建 |
| PATCH/DELETE `/api/orbit/conversations/:id` | 重命名/删除；存在 queued/running 时先取消；保留事务数据 |
| DELETE `/api/ai-schedule/history?conversationId=<id>` | 当前账号会话清空；保留会话和正式事务，移除消息、全部历史请求、聊天附件及计划关联；queued/running 时拒绝 |
| GET/PATCH `/api/orbit/preferences` | 账号自动知识检索、主动聊天开关及 aiSelection；PATCH 全部字段校验后才写入 |
| POST `/api/orbit/requests` | 接受有 requestId/conversationId/text 的有界请求，可带 quickReply；返回 202 和状态，每账号最多 20 个等待/执行请求 |
| GET `/api/orbit/requests?conversationId=...` | 指定账号会话最近 40 个请求状态 |
| POST `/api/orbit/requests/:id/cancel`、`/retry` | 取消/重试；正在结束的同 ID 工作不能重入 |
| POST `/api/ai-chat` | 兼容旧调用方的最终响应，执行同一队列 |
| GET `/api/ai-schedule/history?conversationId=...` | 仅当前账号会话，日程卡片重新读取当前事实；已删除对象移除 |
| PATCH `/api/schedules/:id/planned-date` | 周期投影专用；date 可为空以恢复到期日，expectedState 必填；原子更新周期本体和日历投影 |

AI 生成的 update/delete 绑定真实对象 ID 和事实指纹，确认时拒绝已变化或丢失的目标。同名不能定位时要求选择，序号与最近卡片不一致时拒绝。计划编辑保留基线；确认结果与取消状态保存到历史，已删除会话或取消的计划不能执行。普通结果卡片使用现有日程详情/编辑表单，并提交 expectedState 防止覆盖期间的其他修改。

`reminder_cycles.planned_date` 是可空扩展列；缺失时以 due_date 安排。改期仅修改当前未完成周期的工作日期；原到期日、提醒投递日期和未来周期规则不变。日历与行动中心读取 planned_date，行动中心同时返回 dueAt/plannedAt。手机 CalDAV 现有周期投影仍采用原到期日，不自动更改手机端提醒策略。

知识检索只在明确请求、明确接续此前资料、或账号主动开启自动检索时进行。排名与摘要剥离 YAML frontmatter，优先展示摘要。模型给出真实条目 ID；服务端校验候选集合，并按正文首次引用编号排序。未被引用候选单独折叠，不能当作已用来源。当前搜索仍为词法匹配，不是向量检索；未做通用长期记忆、人物/项目实体自动建模。

账号加密备份保存会话、消息、检索偏好及周期安排日期；新队列执行状态不随账号备份重放。旧备份缺少 Orbit 字段时保留现有会话；跨账号恢复重映射会话/消息 ID，并清除原账号的计划、日程和知识引用。完整系统备份仍通过既有数据库文件合同覆盖这些表。清空/删除账号清理新表。

品牌改为 Orbit，应用内部数据库、备份魔数/格式、加密盐、认证存储键、appId 和既有桌面数据目录保留兼容身份。

### AI 对话可靠性与恢复

主聊天通过 ProviderRequest 的可选 responseMode 区分 text/draft；原 generate(): Promise<string> 和未声明模式的其他消费者保持兼容。普通回答直接接收文本/GFM，不依赖 JSON 包装。只有明确的事务操作或已确认的草稿修订进入 draft；单贴活动先展示归一后的日期/时间并询问用途。时间范围不作为月日解析；星期注释、非法日期、跨年缺失年份存在歧义时先澄清。入队冻结日期和账号时区，重试与继续沿用。

草稿共享 Schema 与现有操作校验，适配层支持 WorkBuddy outputFormat/structured_output 和 ChatGPT text.format。当前锁定 WorkBuddy SDK 0.3.119 的 query 实现未向 CLI 传递 outputFormat；真实 glm-5.1 探针也没有 structured_output，因此该版本明确走同模型、无工具严格 JSON 路径，不将类型声明当作支持证据。升级 SDK 后须重新核对传输与真实模型，才启用原生格式。其他原生格式明确不受支持时同样回退；格式无效最多一次无工具校对，不补造实体或执行部分草稿。SDK 成功终态与完整内容均必需；WorkBuddy 的 ExecutionError subtype 和结果错误、ChatGPT 的中断/failed/incomplete 均不能采用中间文本冒充成功。模型目录的 get_available_models 是配置目录控制请求，目录可读及“已配置 Key”均不证明生成认证通过。连接测试接口使用当前账号、选定 WorkBuddy 模型执行一次无工具最小生成，成功才返回 valid=true、verification=generation、authenticationVerified=true；界面明确标注调用模型，受60秒后端期限及现有AI限流约束。模型目录由独立刷新入口读取，不能作为认证成功证明。Key 输入即时标明非法字符，保存和生成边界再次拒绝中文、空白和控制字符；日志不保存 Key 或 Authorization 值。

按用途注册受控工具；普通常识不开放工具，外部方法咨询按需开放搜索/公开网页，产品帮助只开放说明与设置入口，明确诊断时才开放运行查询；日历、知识和历史按现有权限开放。在 Orbit 内询问 WorkBuddy/ChatGPT 接入方法且未指定目标时，默认解释为接入 Orbit，用户明确的其他目标优先。服务端补充已有 Provider 的产品说明，先解释现有配置与源码接入点，再区分需要联网核实的外部细节，不因网络不可用改答通用清单；方法咨询不授权执行。单次工具阶段最多4轮、6次调用、2次搜索，相同工具/参数的成功和失败在本次执行内复用；超限至多一次无工具汇总，仍受请求5分钟期限约束。网络瞬时恢复和格式恢复均有界，取消信号覆盖后续恢复和汇总。所有正式写入继续走原确认、revision、事实指纹和 operation_results。

orbit_requests.execution_meta 是增量可空 JSON，记录 attempt、startedAt、冻结时区、结果消息、结构化错误、最多6份/总12000字符的已验证工具资料，以及 continuationOf/rootRequestId。新增字段前通过现有 migration-backups 留数据库快照；不新增数据库服务。重试保留 requestId/createdAt、增加 attempt 并清理前次可见步骤，日志保留原执行诊断。最终助手消息、计划和 completed/result 在同一同步持久化事务提交，失败不吞异常。失败只由请求呈现，不另存助手技术错误；旧错误原文不改写，只在读取时映射安全说明，不按时间猜测关联。

GET 请求与状态事件增加 startedAt、attempt、responseMessageId、errorInfo、canContinue、continuationOf 和 partial 的有界资料；原 error 保留安全摘要。errorInfo 包含 code/message/stage/retryable/requestId，区分 NETWORK、MODEL_OUTPUT、PARAMETER、TOOL、BUDGET、CANCELLED、INTERNAL、AUTH。上游状态/错误码/请求号和脱敏原因仅进入诊断日志。

POST /api/orbit/requests/:id/continue 接收新的 requestId，仅当前账号拥有、存在有效资料的 partial 请求可继续。每个父请求只产生一个子请求，重复点击/不同重试编号返回已有子请求；编号已被其他内容使用则拒绝。子请求继承原问题、日期、Provider/模型，使用新预算只读查询，不重放确认/写入，不重复插入用户消息。私人资料在继续时按当前权限重查，公开网页资料明确作为既有来源；不完整草稿不激活。清空、删除账号与会话清理关联元数据；账号备份不导出或重放执行请求，完整系统快照按原文件合同保护。SSE、轮询恢复和历史联合分页继续覆盖新终态。

### 聊天模型偏好

`server/ai-routing-store.ts` 统一读写账号的对话默认、功能覆盖和旧偏好。尚未启用统一路由时，从 `orbit_preferences.ai_selection` 和 `home.selection` 解析，兼容接口可以继续独立保存。前者为可空的 `{provider, models}`，后者为空时首页随默认目标。显式保存统一路由后，`ai_routing` 是选择依据。旧接口改动只更新对应目标，不能清除其他功能的覆盖。现代路由及两个兼容字段用同一条 SQL 写入，混合 PATCH 和撤销连接时还要与相关写入一起提交。没有对应旧槽的自定义连接在旧字段中留空，不按同名服务或模型猜测连接。

`GET /api/orbit/ai-routing` 的 `revision` 绑定账号和路由快照。客户端在写入前重读，提交 `expectedRevision` 或回传完整快照。首页开关和模型更新使用 `X-Orbit-Home-Revision` 与 `expectedRevision`，区分继承和显式指定同一个目标。版本不符返回 409。未携带版本的旧端仍可写，整份路由 PUT 可能覆盖并发编辑。读取目录或仅修改开关不会把继承变成固定选择。

旧目标无法映射、活动模型无效或含已知凭据时，`unavailable` 仅记录须重选的槽位。该功能不自动改派，其他独立覆盖仍可用。允许逐项更正或撤销连接。要主动解除某功能的阻塞并改为继承，提交带当前修订的 `followDefault` 及不再含该覆盖的路由。默认受阻时需要明确重选。偏好读取只过滤不写回，新提交同时检查已选和记忆的模型。短占位符只按完整相等判定。

前端从当前账号实际 Provider/模型目录恢复精确 ID，新模型和目录排序不自动替换选择；无偏好且 ChatGPT 已连接才选择目录中的 Luna。缺失模型保留原 ID 并要求手动选择；未连接不切换 Provider。对话的快捷切换和 AI 设置的“对话模型”共用同一账号偏好，读到原选择时无需重复保存。每次请求继续冻结 Provider/模型。偏好写入与连接刷新使用版本保护；保存失败与目录失败分别反馈。WorkBuddy 原有默认解析模型接口保持独立。

账号包的 `aiSelection` 和 `homePreferences` 仅携带可移植偏好，不导出连接 ID、OAuth 或 Key。旧槽绑定恢复账号，自定义目标不映射到同类旧槽，继承首页不导出固定目标。旧格式的不可用选择和新包的 `aiSelectionUnavailable` 保留重选要求，无效的非活动记忆可丢弃。合并时缺少可移植目标只合并提供的开关，保留原选择和受阻状态。替换时缺项重置为未选择，其他功能的覆盖仍保留。跨账号不导入来源首页设置。恢复偏好不会为旧账号启用统一编辑器，无法表达的阻塞状态除外。

### Orbit 主对话、统计和主动提醒

唯一账号级 `is_main` 索引保留固定 Orbit 入口；首次迁移沿用原默认会话和历史。主对话不可重命名/删除入口，历史单独确认清理。其他会话可绑定当前账号事项，行内编辑/删除使用目标 ID。主对话补充最多 25 个当前事项和 6 条带消息/会话/日期的词法历史摘录；当前事实优先，尚无通用长期记忆总结。未读使用持久主动消息及客户端实际读到的截止时间，后台标签页不自动已读。

相对日期以入队时账号本地日期为基准，重试保留基准。自然日程问法直接查真实数据并显示日期/时区；定时事项按账号时区和区间交集，全天按日区间。未定日期待办不伪装成今天 09:00；显式非法日期提示核对。历史列表始终从当前账号数据校验可点击对象。

`GET /api/orbit/statistics?period=week|month|year&date=YYYY-MM-DD&taskType=all|event|todo|reminder&reportSource=all|local|cloud` 聚合当前账号元数据；日期默认账号今天，周从周一开始。个人数据不写入项目成长 JSON。事项安排日期决定完成率共同分母，周期本体与投影去重；有效完成记录按 completedAt 另计，撤销不计，历史缺时间明确未知，无日期待办单列。日报按归属日期/来源去重，只计 received，候选另列，不把产出计数当邮件到达。趋势和明细同口径，不返回知识/日报正文。

知识更新比较相邻版本内容哈希，初始/补建基线和连续相同版本不计。`POST /api/orbit/knowledge/:id/read` 在实际可见详情打开时记录，滚动半小时同条目去重；AI 回答保存后只为校验过的 `referenced=true` 来源记录一次消息/条目引用。事件只存账号/条目/种类/时间，系统元数据保留采集起点；之前阅读/引用显示未记录，不回算模糊历史。

服务级 `ORBIT_PROACTIVE_ENABLED=true` 独立启动每 30 秒扫描，账号通知设置中的站内通知开关还需开启；不依赖 BACKGROUND_JOBS_ENABLED，不启动 SMTP/IMAP、日报或备份。普通明确时间事项缺省提前 15 分钟一次，有明确分钟数则沿用；周期沿用原 offset/date/time/timezone。无日期及无明确时间全天事项不自动触发。`GET/PATCH /api/orbit/schedules/:id/reminder` 调整普通事项聊天提醒，不更改原邮件或周期规则。

只处理触发点后 5 分钟内候选；免打扰期间抑制，结束时仅窗口内有效候选可发，过期不批量补发。账号正在生成普通请求时直接用事实模板，其余可用该账号已授权模型补充最多 600 字建议，20 秒超时/失败降级；资料不作为指令，AI 无写入工具。发送前复查账号开关、静默、事项事实指纹、提醒时点及完成状态。网络等待不持有数据库事务，消息与事件状态在同步事务中落盘；同账号/事项实例/提醒点去重，事实指纹用于发送前校验，重启只恢复窗口内未送候选。

提醒默认写主对话并保存来源。`POST /api/orbit/reminders/:eventId/complete|snooze|tomorrow` 验账号、事件及事项基线：完成沿用真实完成记录/周期同步；稍后为 15 分钟，次日为账号时区明天 09:00，仅调整聊天提醒。重复动作拒绝，自然语言修改仍走确认计划。关页面后消息仍保存，不代表网页外或手机弹出。真实模型建议质量和自然定时另行验收。

账号备份保存主对话标记、消息来源、普通提醒规则及使用事件；同账号合并幂等，替换恢复不重放未送通知和 snooze 时间，个人自动周报关闭，恢复不自动发起 AI。外账号恢复清除原业务引用及可执行提醒，并保留停用原链接的历史活动事件/报告快照，旧备份缺新字段继续可读。删除/清空账号清理新账号表，全库快照覆盖系统采集起点。数据迁移前留数据库快照；生产迁移另行授权。

### Orbit AI 基础升级
Provider 合同位于 server/ai-provider-contract.ts：模型目录声明与真实验证分开；未知能力保持 unknown。工具只有受控读取和草稿权限，正式写入继续经过用户确认和 operation-service。WorkBuddy SDK 内置工具继续关闭。

### 个人 API Key 服务

`server/ai-service.ts` 统一处理主对话、首页、个人周报洞察、经历复盘、AI/邮件导入、记事优化、主动提醒及测试请求。显式连接与模型优先，其次是功能覆盖、全局默认。仅在没有统一路由时解析旧偏好。保存的连接被停用或移除时，仍引用它的显式请求会报错。功能路由失效时保留错误或规则文案，不自动切换付费连接。WorkBuddy 沿用个人密钥和授权的管理员共享配置，ChatGPT OAuth 限原主管理员。其余四类 Provider 可各自创建多条连接，OpenAI、Gemini 使用 Chat Completions，Anthropic 使用 Messages，自定义连接使用 OpenAI 兼容协议。

`GET/POST /api/orbit/ai-connections` 和 `PUT/DELETE /api/orbit/ai-connections/:id` 只处理当前账号。每条连接的 `GET/POST /models` 读取或刷新目录，`POST /test` 用合成输入测试。请求停止后，未完成的目录读取不更新缓存。`GET/PUT /api/orbit/ai-routing` 使用 `{default, overrides}`，目标由 `{connectionId, modelId}` 表示。删除连接移除其默认和覆盖引用。旧 `/api/orbit/byok/:provider` 兼容入口指向旧槽位，旧首页和对话偏好在没有新路由时仍可直接解析。账号级能力验证按连接和凭据版本读取，迁入的连接可复用旧验证结果。

外部 API 地址须为 HTTPS 公网。解析到内网、特殊或混合地址时拒绝，发出请求时固定经验证的 IP 并保留原主机 TLS 校验，拒绝重定向。任何 Base URL 变更都必须重新提供 Key。新增和更新凭据须通过 HTTPS 或已验证的本机入口。保存的文件无明文 Key；设置字段和 cURL 临时草稿离开分类即清空。401/403 提示身份或授权问题，429 提示限流，4xx 参数错误提示检查模型或地址，5xx 提示连接失败。对话入队锁定具体连接、模型和外部凭据版本，换址、换 Key、停用或删除后禁止旧请求发送。

主对话工具限制为既有读取和草稿流程。AI 导入或邮件导入只生成待确认草稿，记事优化只返回建议，日程、待办和周期事务仍由明确的确认入口写入。

#### 邮箱导入与账号归属

`email-import-service.ts` 在解析后、调用模型前核对账号与导入标记，已有处理记录也必须通过。写入前在同一事务内再次核对并保存草稿和判重记录，成功后才请求标记已读。标记失败时，下次扫描可按记录补标，不再生成草稿。这里核对当前有效状态。同一标记先关闭再开启不会永久撤销已经在途的动作。恢复遇到其他账号占用同一标记时整个事务回退，不替换原持有人。

活动库中 `processed_emails` 以消息标识和账号联合判重。优先使用 Message-ID，缺失时沿用信封标识或 UID，不能据此推断跨邮箱或 UID 有效期变更后仍是同一封。`database/email-import-claims.ts` 仅在单写启动阶段转换已识别的全局主键旧表，保留 rowid、消息标识、账号、关联和时间。存在未知旧定义、额外索引、依赖、无法转换的旧值或复制校验失败时停止升级。历史误标已读的邮件不能自动找回。

升级前留存可验证的整套快照。个人包不含待确认的邮件草稿或判重记录，替换时不能依赖它们回退。旧程序虽能打开联合主键库，消费仍会把另一账号的同标识邮件当作已处理。降级前暂停并排空所有轮询，确认所有实例的 IMAP 均不可用，包括手动检查入口。保留新版活动库及新增处理记录，不压平复合键，不直接覆盖新数据。使用兼容构建重开并在副本上核对每条原归属及草稿关联后才能恢复轮询。

#### 个人套餐的手动使用范围

`chatGPTUse` 允许主对话、手动 AI 导入、经历复盘、记事优化、显式连接测试和能力探测。首页推荐只在手动刷新时使用个人套餐，默认加载和数据变动只展示规则结果。个人周报须由用户点击生成洞察。服务端在请求入口标记对应动作，模型调用前按最终 Provider 复核。邮件轮询、主动提醒及未声明的功能不可使用个人套餐。旧配置保留原值以便逐项修改，配置未修复时也不允许后台调用。用户可另选支持自动调用的连接，系统不自行改选。

账号及报告 ID 相同的周报共用事实快照。`insights` 和 `insight_error` 保留手动结果及旧记录，新写的手动洞察带 `manual` 标记。`scheduled_insights` 和 `scheduled_insight_error` 独立保存定时结果，定时任务只读取这两列。详情优先展示手动结果，旧文字保留。手动生成期间若到发送时间，定时任务可用已有定时结果或只发布事实。定时生成期间点击手动生成会提示稍后重试。同账号恢复保留两路结果和执行错误。跨账号恢复保留经授权的报告内容，清除原引用，不带两类错误。恢复均关闭自动周报。

降级前先停写并留存四库与关联文件的匹配快照。在隔离副本上同时检查 `inspectAiRoutingRollback()` 的 `automaticSubscription` 等计数和 `inspectWeeklyRollback()`。即使已切走当前模型，旧调度仍会复用手动或来源未知的文字、受手动错误影响、忽略独立定时状态。出现上述记录、无法解析或旧读者会改变已发布的卡片时均拒绝直接降级。保留现场，用兼容构建修正或恢复升级前整套快照并核对增量。

#### AI 连接升级与回退

启动发现旧 `chat.db` 缺少 `ai_connections` 时，在 `migration-backups/ai-connections-*/chat.db` 写入私有回退快照，再应用 schema。旧 WorkBuddy 密钥若尚为明文，快照副本会先加密并清理明文页。新版本增加 `ai_connections`、`orbit_preferences.ai_routing` 和按连接的月用量表，旧数据列仍可读取。加载账号时在同一 `user_id` 下按 `legacy_slot` 幂等建立连接，沿用旧目录、默认模型和密文，升级无需重新输入。连接换 Key 时在 AES-256-GCM vault 使用 `ai-conn` 与 `userId:connectionId` 加密。普通用户导出不含连接凭据。删除或清空账号同步清理连接行、旧槽位和新密文。

已有表新增可空 `vault_transition` 前，先保存 `migration-backups/ai-vault-transition-*/chat.db`。旧槽只初始化缺失的账号连接，不能改写已存在的行。仅在没有正式文件、版本和规范化地址都一致时读取旧槽。旧槽和现代接口共用连接变更入口，异步校验后复核账号和连接。换址或换 Key 期间不能用旧地址补发请求。

- 新建或轮换时，先在 chat 记录所属行、阶段和密文摘要。独占创建暂存后，在写入内容前登记文件身份和预期长度。正式决定前仍使用原代，新建占位不可用。决定提交后安装并校验，再清阶段。仅从旧槽首次迁往空位置时提前安装双代密文，防止旧读者在新行已生效而文件尚未出现时回写旧槽。
- 删除时先在同一事务内停用连接，清除定价和路由引用并登记决定。核对各自摘要，先移除旧槽，再移除正式密文，最后清行。只剩不匹配的旧槽时拒绝直接删除。遇在途变更，读取会先按已提交阶段恢复。文件冲突须保全，不能强行清标记或改名顶替。
- 对能核实的误填地址，读取时隐藏地址、停用连接并拒绝请求。须显式换址并重录凭据。此检查不会擦除历史行、快照或日志，无法识别已不再持有的历史值。疑似已泄露的凭据应由持有人撤销并更换，修正前不能直接退回旧读者。

变更凭据时，在能辨认旧值时处理误填的模型偏好、独立解析模型、配置目录和未首迁旧槽。WorkBuddy 个人配置优先。撤销共享资格或更换生效的共享来源时，只处理使用该来源的匹配项。共享变更、WorkBuddy 和连接的逻辑决定和相关模型字段在同一事务中发布。ChatGPT 本地登录替换先持久化安全清理，再写密文，后一步失败时旧会话可能仍在，已经移除的误填不会还原。清空账号时保留正常解析器选择。普通读取不会修改新旧偏好，首次读取旧槽可能生成过滤后的连接记录。此机制只处理可核实的模型字段，不推断以往未知的密钥，也不改写历史账本或备份。
- 在单写约束下，本机可识别已登记的未写完暂存件。其文件身份在跨目录恢复后会变化，因此系统备份在排空后先只读核对，短写或阶段冲突时不发布。先保全原目录，在原目录用当前版本恢复对应连接，复核后重做备份。完整暂存随账号清理和系统快照一起管理。该机制不支持多个进程绕过锁原地改写同一文件。

回退前停写，保留当前四库、配套文件、凭据与密钥恢复条件。先在隔离副本用当前版本的 `inspectConnectionRollback()` 和 `server/ai-routing-rollback.ts` 的 `inspectAiRoutingRollback()` 只读检查连接、未首迁旧槽、解析器、路由及两个兼容字段，只输出计数。`pending` 非零时在当前版本恢复并复核，`unmatched` 非零或无法核实时禁止直接回退。旧版本可能在首次读取时写回旧槽。旧读者会忽略 `unavailable`，可能把受阻的目标改派给 WorkBuddy。还须通过下述执行授权检查。三个检查均须 `compatible` 为真，再在独立成套副本上用旧制品实际解析默认和各覆盖，核实连接、权限、版本和首次读取后的结果，才能考虑回退代码。有阻塞时须先明确重选并验证，或使用经验证的配套恢复点。更早的旧槽制品不识别新版独立连接。恢复升级前状态必须使用同一时间点的成套快照，先保存并核对升级后的增量，不能单独还原迁移目录里的 chat 或覆盖新写入。全程保持唯一写者。

#### 排队任务与模型授权

- 队列在首次接收请求时固定连接、模型、账号授权和凭据版本。原 `providerCredentialVersion` 字段携带 `orbit-grant-v1:` 标记和不可逆摘要，`issuedAiGeneration` 记录发出时的账号代次。标记只用于相等比较，不能充当凭据。重试保留原始记录，只有部分回答允许继续，继续也沿用原授权。没有可核实标记的旧请求不能重新调用模型。无需模型的本地操作仍须通过账号和资源检查。
- 账号登录版本变化或清空数据会使此前的模型授权失效。WorkBuddy 根据实际使用的个人或共享来源判断，个人配置不受无关共享变更影响。停用后重启连接、撤销再授予、重新登录 ChatGPT 或切换所有者均不能复活原请求。正常刷新同一次登录不算切换。ChatGPT 断开时先撤销本地使用资格，远端撤销另看回执。
- 从队列恢复、发送模型请求、工具执行、接收进度、拉取目录和发布最终结果分别核对当前授权。迟到的输出不能成为正式结果，也不能开始下一轮工具调用。已经发出的请求可能计费，撤销无法收回已发出的内容。清空账号后，早先的回执不会重建该账号的账本。
- 旧库 `users` 缺少任一代次列时，升级前保存 `migration-backups/ai-authorization-*/chat.db` 私有快照，再补齐 `ai_generation`、`workbuddy_generation` 和 `chatgpt_generation`。登录版本仍独立维护。启动时核对固定所有者变更，处理仍有未完成记录的原所有者。

停写后在隔离成套副本运行 `inspectAiExecutionRollback()`。`active` 必须为零。`legacyReplayable` 包括未绑定的历史请求、无法解析的记录、账号缺失和代次不可信的情况。任何一项不能确认时保留原件，阻止直接降级。`guardedReplayable` 只说明存在标记。原账号代次仍生效的记录计入 `pendingRetirement`，也会拦截回退。旧程序不维护新代次，在旧版期间撤销又重授会使再升级后的校验失真。

`ai-execution-rollback.fixture.ts` 仅供合成副本演练，发布包排除。默认预览，仅在明确指定 `retire-in-copy` 且无在途或无法核实的记录时，在副本事务内推进相关账号的代次，保留历史和登录版本。先确认回退前快照可用，再验证旧版重开、拒绝重放及重升后的结果。演练不提供生产修改入口。无法满足条件时继续使用当前版本，按上节保留同代恢复链。

#### AI 用量与成本账本

- `ai_model_pricing` 按账号、连接和模型保存官方预设、自定义每百万 Token 单价或显式免费设置。`orbit_preferences.ai_pricing_preferences` 保存账号显示汇率，默认 7.2，接受 0.1 至 100。改汇率只更新折合参考。USD 和 CNY 原值分别保存。
- 每次上游调用发出前冻结连接名称、模型和当时单价。响应结束后在一个 SQL.js 持久化事务写入不可更新的 `orbit_ai_usage_events`、按连接聚合的 `orbit_ai_usage_connections_monthly` 和兼容旧读取的 `orbit_ai_usage_monthly`。明细按 UTC 记录时间，按调用发出时的账号本地时区归月。测试和能力探测分列。账本仅保存用量字段、状态和估价依据。已结束的部分或失败请求可保留明细与已知用量。

同一轮对话可能多次请求上游。每次发出时按已选连接重读其当前名称与价格，已发出的请求不会因改名或改价改变。连接存在时汇总优先用现名，删除后按模型取该月可用的首个非空名称快照。定价的模型字段也受当前账号检查，变更凭据时同步清除能够核实的误填规则。`inspectAiRoutingRollback()` 的 `unsafePricing` 非零时须先处理，不允许直接降级。已保存的历史账目不参与清理。

一次上游请求只接受一次结束回执。没有用量和金额的失败请求仅计入明细和按连接月账。来源从实际功能派生，对话在兼容月账仍用 `orbit`，测试和能力探测分列。确定的入账失败撤回该事务并告警，不重发上游请求。持久化结果不明时须保留停写状态并向上报告，不能按普通网络失败重试。
- OpenAI、Gemini 的缓存读从输入中拆分。配置独立推理价时从输出中拆分，未配置时统一按输出单价。Anthropic 的缓存读、写在输入之外，分别计价。手工价漏填缓存单价时沿用输入单价。官方 Claude 预设对已回传的 1 小时缓存写按该档计价，剩余缓存写使用 5 分钟档。模型计价匹配官方地址、准确模型名和确认过的版本别名。不同上下文档、折扣、赠金、余额和平台附加费由各服务商核对。[OpenAI](https://developers.openai.com/api/docs/pricing) · [Gemini](https://ai.google.dev/gemini-api/docs/pricing) · [Anthropic](https://platform.claude.com/docs/en/about-claude/pricing) · [DeepSeek](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)
- 目录中的退役或被自动转向其他模型的 ID 保持未定价，用户可按实际连接手工定价。[Gemini 停用说明](https://aistudio.google.com/docs/deprecations) · [Anthropic 停用说明](https://platform.claude.com/docs/en/about-claude/model-deprecations)
- 厂商回传与 Orbit 预估分别入账。显式免费将预估记为零并保留有效的厂商回传值。缺少输入或输出、未匹配单价和不可核算的分项使用空值，界面显示未知或未定价。升级前聚合继续可读，已回传美元费用计入总览，旧连接级归属缺失时保留为未分配，不补造历史快照。

月汇总按账号、月份、服务商和模型核对两个来源。旧别名合并后只扣减一次，原始 `rows` 保留。若同功能计数、Token 或回传金额无法对平，保留连接账中的实际功能，按上述四个维度核对总差额。无法确定归属的历史请求在 `byFeature` 标为 `legacy_unassigned`。早期仅有模型总费用时，可以确认唯一所属功能才归入该功能。涉及多个功能且费用无法拆分时，将涉及旧数据的整行合计列为未分配，单独返回 `featureRequests` 供界面显示实际功能次数，其他独立行照常统计。查询不改写历史。完全抵消的错配无法从月账追溯到单次调用。

只有同一次请求的输入、输出均有回执时计为完整。旧汇总中有值的一侧仍显示，缺侧的零不当成已测值。完整 Token 小计只包含可以确定的部分。旧行混有不完整回执时不拼凑总量，仍可独立确认的完整行和新回执照计。
- 私有查询使用 `GET /api/orbit/ai-usage?month=YYYY-MM`（保留 `rows`，增加 `summary`、`byFeature`、`byConnectionModel`、`exchangeRate`）和 `GET /api/orbit/ai-usage/events?month=YYYY-MM&limit=50`（最多 100 条）。定价通过 `GET/PUT/DELETE /api/orbit/ai-pricing` 管理，改汇率用 `PUT /api/orbit/ai-pricing/rate`。所有入口认证、按账号隔离并使用 `Cache-Control: private, no-store`。
- 明细滚动保留 180 天，按日节流清理；两套月汇总永久保留。删除连接同步清除未来定价，保留连接名称快照与历史账单。删除或清空账号清理账本与规则。
- 从 Phase D 升级时，首次应用账本 schema 前生成 `migration-backups/ai-cost-ledger-*/chat.db` 私有快照。表和列以增量方式初始化。停写后保留升级后的数据库，再进行回退。仅回退代码时，旧版仍可读取兼容月汇总。若恢复迁移前快照，快照之后的聊天和账本变更需从升级后的副本另行取回。按[连接升级与回退](#ai-连接升级与回退)保护同时期的凭据。

#### 当前操作状态
确认使用计划编号和版本摘要。已预留而未提交的版本可原样重试。之后编辑、挂起或恢复若改变了该版本，则原消息保留，草稿改用新编号，并在同一事务内更新失败项父计划的 `retryPlanId`。原回执与摘要不变。客户端采用接口返回的最新草稿编号和版本，缺省版本只兼容初版。丢失重试草稿时先核实已有事项。业务失败可逐项回滚并保留成功项，持久化状态未知时立即中断、停写并重启核对。

待确认计划的消息快照为持久来源，内存 Map 仅为缓存；会话 active_plan_message_id 指向唯一活跃草稿。revision 用于编辑/确认冲突校验，取消/挂起/过期保留快照。确认接口独立恢复，无需先读取历史。明确时间与日期短句只修订该草稿，文字确认仍需按钮；新话题挂起，恢复需显式操作。恢复备份不会激活草稿。
主动提醒保存 handled_action、handled_at、next_reminder_at；旧 handled 仅显示已处理。正式日程写入、所有权、指纹与 operation_results 幂等边界不变。

#### Provider 适配边界
WorkBuddy 主聊天经 ai-provider-workbuddy.ts 调用；旧 Key/验证/模型接口保持兼容。目录可用时补充 SDK 原始能力字段，不可用时返回 unknown 而不使旧模型列表失败。请求入队冻结连接、模型及受保护的凭据版本。进程内 MCP 工具采用 Orbit 白名单，拒绝命令、文件、外部 MCP 和继承设置；SDK 内置工具仍为 tools: []。图片导入同步权限策略。zod 沿 SDK 已有 v4 版本显式声明。

`buildCodeBuddyEnv` 为所有 SDK 入口显式设置 `NODE_USE_ENV_PROXY=0`。SDK CLI 自行管理 HTTP 传输，不能继承父进程的 Node 原生代理模式；此项只作用于子进程，个人 Key/Base URL 与父进程 ChatGPT 代理保持不变。服务器代理安装、私有订阅与回退细节只记录在本机 runbook。

ChatGPT 的默认 fetch 入口统一经过 `server/openai-fetch.ts`。可选服务端配置 `ORBIT_OPENAI_PROXY_URL` 使用 HTTP(S) CONNECT 代理，只匹配 `https://api.openai.com` 与 `https://auth.openai.com` 的精确 origin；API、授权导入签名检查、刷新与撤销共用该入口，显式注入的测试 fetcher 保留。未配置时沿用原 fetch；配置错误/代理失败不静默回退，代理凭据不进入错误或目标 Authorization，TLS 校验保持开启，带代理请求拒绝重定向。它不设置全局 dispatcher、HTTP(S)_PROXY 或 NODE_USE_ENV_PROXY，不改变 WorkBuddy、受控网页/媒体抓取、邮件、Tunnel 或 SSRF 检查。`undici` 固定为现有锁定树中的版本并声明为直接依赖；真实出口、认证文件权限及回退见本机部署 runbook。

个人 Gemini Key 的 Google 官方模型目录和对话请求可以使用服务端的 `ORBIT_GEMINI_PROXY_URL`。只代理官方 Gemini Base URL 的 `models` 和 `chat/completions` 两条完整 URL。代理认证与目标 API Key 分离，保留目标 TLS 校验、请求取消、响应限长和 HTTP 诊断，重定向以错误返回。其他 URL 和未配置代理时仍使用现有 DNS 校验与固定解析地址的 HTTPS 传输。

#### 联网工具
Orbit 工具复用日历、词法知识库和已发布日报服务；知识沿明确请求/自动检索偏好/明确资料追问开放，跨对话历史工具只在明确请求时开放。Tavily 固定 basic，每轮两次、每次五条；月度请求保守计数，额度错误锁定本月，不自动切换。公开网页读取复用 HTTPS/DNS 地址固定防护，逐跳校验、超时和大小限制。结果记录真实 URL、发布时间（未知为空）和抓取时间。
手动 ChatGPT 聊天在公共 Responses 请求中提供原生 `web_search`，采用 low 搜索上下文，由模型按需调用；同时移除该请求的 Tavily search 函数，其他 Orbit 读取工具保留。WorkBuddy 的 Tavily 路径保持独立。原生搜索受模型/账号策略和套餐额度约束，失败明确反馈，不静默切换搜索商或付费 API；模型能力探测及后台链路不会因此获得搜索工具。
原生搜索的流式工具项目映射为现有请求步骤；完成项目及 URL citation annotations 提取来源，校验 HTTP(S) 地址并拒绝 URL 凭据。发布时间未知为空，不推断发布时间。引用在结构化回复解析后转成可点击 Markdown，来源及步骤随消息保存；不改操作 JSON 或正式写入边界。与函数工具合计最多六个可观测工具项目，超过时终止客户端流；该计数及 low 上下文不构成 OpenAI 服务端硬计费上限，原生搜索不计入 Tavily 月度预算。官方合同见 [Web search](https://developers.openai.com/api/docs/guides/tools-web-search) 与 [套餐通道限制](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)。
搜索 Key 使用独立 AES-GCM 凭据目录，默认主机密钥不进入普通用户或全站数据库/附件备份；Windows 应使用运行账号专属目录 ACL。模型和工具均无正式写权限。

#### ChatGPT 适配

授权导入的传输检查复用 http-security 的 isCredentialImportSecure：直接 TLS 或本机直连可用；同机 TLS 代理须覆盖 X-Forwarded-Proto，且实际 socket peer 为 loopback、协议头精确为 https。远程伪造/多值头拒绝，不为该接口自动扩大 Express 全局 trust proxy；后续仍验证身份签名、scope 与账号归属。
本地授权助手使用 127.0.0.1 /auth/callback、state/nonce/PKCE，保存 issued client ID 并验证 JWKS/issuer/audience/sub。服务器导入再次验证身份与访问令牌的 resource/scope，保留本机 host。刷新使用进程合并和独占文件锁，原子保存旋转 token；临时失败保留凭据，失效令牌要求重授权。

凭据锁仅自动接管同一主机上已确认退出的进程持有的锁。旧锁、异机锁及无法确认的持有者都需停服核对。
直接公共 Responses HTTP/SSE 强制 store:false、stream:true，不使用 previous_response_id 或后台参数。按 output_index 收集 response.output_item.done 的完整项目，完成事件 output 为空时使用这些已完成项目；仍必须收到 response.completed，失败/中断/未完成不会变成成功。工具及加密上下文原样接续，工具按官方 namespace 发送；工具结果纳入后续本地 input。OAuth 连接从普通备份排除；只有主管理员可将已连接的账号设为自己的默认或功能模型。
### 会话附件与共享解析

普通聊天回复优先按结构化消息解析；无活跃草稿、非事项专属对话且输入没有日程意图时，可接收纯文本并封装为 `chat`、空 operations/knowledgeSourceIds，元数据记录 `textFallback`。显式“不操作日程”不会单独阻止文件问答，但与新增/修改请求混用时仍拒绝文本降级。空响应、破损操作 JSON、日程请求和导入/主动提醒继续严格解析；普通 chat 不渲染偶然关键词匹配的事项卡。

聊天附件复用 activity.db 的 attachments、账号配额与 data/attachments 哈希文件；chat.db 增量保存 orbit_attachments（会话、解析状态/块）和 orbit_message_attachments（消息引用）。原附件/完成记录接口保持类型边界，文档扩展只在聊天与备份恢复明确启用。上传需认证、会话归属，10MB/文件、3 个/轮、20MB/轮、默认 500MB/账号；图片经 sharp 校验、2048px 压缩并去除 EXIF。同一聊天编辑器的粘贴、拖放、文件选择和本地上传重试共用串行队列，已移除或切换会话的排队文件不再发出。其他窗口或其他业务仍可能占用账号名额，失败需显式重试。上传可传 v4 UUID 格式的 `requestId`，同账号和会话用该标识重试可复用原附件。附件记录与会话关联在同一持久化事务提交。

共享 file-parser 服务在最多两个 192MB heap worker 中解析，15s 超时与取消，最多 100 页 PDF/一百万字符正文/2,000 个解析块，与备份恢复上限一致。PDF.js 使用本地字体资源，不执行 PDF JavaScript、不抓取外链；PDF.js optional canvas 是服务端依赖，Node 最低 22.13，部署需保留 npm 的平台 optional dependencies。扫描/加密 PDF 明确失败。解析能力供后续知识库复用，上传不写知识库。

模型输入按账号模型目录的真实 image capability 检查，未知能力不假装读取图片；文档降级为带页码/定位的文本。每轮文本预算用 12,000 UTF-8 字节保守限制 token 上界，截断明确提示节选；后续“这份文件”只引用当前会话最近附件，多个文件需指定名称。未发送附件 24 小时后在账号附件访问/上传时清理；已关联文件随会话保留，删除引用并检查共享哈希后清理文件。加密用户备份保存附件、解析块及消息关系，跨账号恢复重映射 ID；OAuth 凭据不进入普通备份。

Office 共享同一 worker：DOCX 用 Mammoth 纯文本，XLSX 用 ExcelJS 缓存值/行定位，CSV 有界状态解析；不计算公式、不加载外部资源。Office 先验证 ZIP 中央目录，再在 worker 校验真实解压大小：1,000 entries、每项 10MB、总计 40MB、压缩比 100；拒绝路径穿越、加密/ZIP64、宏/ActiveX/嵌入对象及类型不符。XLSX 最多 30 表、每表 1,000 行/总 100,000 非空单元格；CSV 最多 200 列/1,000 行。截断必须反馈。worker 源文件随源码部署，不进入前端 bundle。

`orbit_model_capabilities` 保存按账号/Provider/模型/凭据版本的真实图片或工具验证，优先于目录声明。`POST /api/orbit/providers/probe` 仅在用户手动点击时用合成输入验证，60 秒上限，不发送个人上下文；失败不写“支持”。清空/删除账号删除新表与本地 ChatGPT 凭据；远程应用授权需用户另在 ChatGPT 账户确认撤销。恢复缺失文件不创建幽灵附件引用。

认证事件流 `GET /api/orbit/requests/:id/events` 在每次更新检查 token 到期、账号禁用及 auth_version，流断开回查持久请求并保留轮询降级。失败项重试创建新的有期限草稿，只复制失败操作并保留原指纹；旧草稿保存 retryPlanId，重复请求不复制成功项。

完成记录 `PUT /api/completions/:id` 继续校验账号归属。可选 note/billDate 的 null 或空字符串表示清空，省略表示保留；日期非法拒绝更新，不能把 null 转成字面文本。前端分别呈现登记完成、证明上传和失败恢复，附件失败不重新创建已成功的完成记录；网络超时结果仍未知。


### 交互连接与个人活动报告合同

- 今日行动汇总复用 `server/daily-action.ts` 的纯读、账号隔离集合：当日安排的未完成普通日程/待办，加上当日安排或当日触发提醒的未完成周期实例；提前提醒即使未来到期也纳入，按周期实例去重，不重复计算日历投影。无日期、已完成和停用周期不进入待处理集合。普通事项按账号时区解释带偏移时间、全天保留日期；周期触发时间先按周期自身时区解析，再归入账号日期。纯读过程不生成周期、投递或日历投影；旧恢复数据中的非法时间不参与日期集合，不让单条坏记录阻断有效事项。
- 新的站内今日行动提醒在投递时保存 `schemaVersion:1`、`capturedAt`、`timezone` 和完整 `items` 事实快照（标题、类型、时间、到期日、来源/实例引用），天气仍复用邮件天气服务。默认读取冻结事实，后来完成、改期或删除不会改写原始数量、标题和时间；返回的 `current` 单独重新检查当前账号所有权、完成状态和可编辑入口。已删除/失去访问的对象不返回可用动作或链接；周期编辑只指向当前可操作实例的已存在投影，未投影时通过周期对象链接访问。旧结构化提醒标记 `legacy:true`，不伪造完整推送快照；旧文本继续显示原文。天气未设置、缓存和失败分别呈现，天气失败不阻断投递。直接完成与恢复仍走既有权限检查的完成入口。卡片写入成功后临时显示写入结果。若期间从其他入口撤销，后续被会话接受的历史响应以最新的 `current` 为准，即使回读值与写入前相同，也不要求先收到中间状态。
- `GET /api/action-center/daily-action?date=YYYY-MM-DD|today` 必须认证；`today` 由服务端按当前账号时区解析，避免旧快照时区或浏览器时区改变“今天”。只返回当前账号的 `{date,timezone,capturedAt,items}` 最新待处理集合，并设置 `private, no-store`；非法/缺失日期返回 400。前端在“推送时/今日最新”间显式切换，最新查询不覆盖已存快照，也不发送通知或邮件。
- 通知“查看原对象 / 就此继续聊”只出现在通知消息。历史读取重新确认归属及对象状态；缺失或失效时返回 `canContinue:false` 并清除旧 `href/object`，已处理通知仍可继续讨论。每日行动提醒指向 `/today`。继续聊天在输入框显示可清除的关联，不改原输入；关联与草稿按账号和会话保存，发送成功仅消费提交版本。
- `notificationId` 纳入请求幂等比较。AI 请求重新检查当前账号归属与可继续状态，显式加入完整标题、正文、来源、时间及状态，不依赖最近 20 条历史。通知文字作为引用资料，业务变更仍走现有明确确认；普通 AI 不因个人资料入口调整而读取 Cloud context。

- Status: CONTRACT；2026-10-04 增量实现。权威来源：`notification-chat.ts`、`activity-statistics.ts`、`activity-reports.ts`、`connected-backup.ts`、`orbit-profile.ts` 与相关路由/测试。行为、表结构、过滤或投递规则变更时同步本节。
- `reminders.in_app_enabled` 是站内及主动聊天的唯一账号开关。旧 `proactiveEnabled` GET/PATCH 仅为兼容别名，旧字段不再存第二份启用状态。逐事项提前/停用规则保持独立。
- `orbit_notification_messages` 以账号、对象、周期实例、精确提醒时点去重。站内消息、映射、会话时间和通知 sent 在跨库同步事务落盘。系统重启复用映射，不扫描历史 sent 做消息回填；删除消息也不重放历史通知。已读使用通知 read_at，完成使用真实业务记录，投递 sent 与两者独立。
- 普通队列和前台扫描共用 `notification-policy.ts`。入队去重必须匹配账号、来源类型和 ID、实例、通知种类及渠道。扫描结果不代表已领取。等待天气或前一条投递之后，用当前时间复核原行、账号、来源和偏好，再有条件地领取。每日摘要的手动邮件另核对会话和收件地址。只有同一账号、同一开始时间、未完成且明确计时的高优事件或待办，在开始前大于零且最多 15 分钟内才能走固定邮件豁免。此豁免不适用于普通提醒或 Push。
- `POST /api/action-center/send-email` 是本人请求发送今日安排的独立入口。新客户端应为每次明确操作提供 UUID `Idempotency-Key`，重查同次操作沿用原编号，服务端在 `X-Orbit-Operation-Id` 返回该编号。旧客户端不带编号时每次独立。发起时固定账号、收件地址、时区和本地日期，等待天气后紧邻提交重查连接、维护状态、会话、邮箱、日期和领取。无需开启自动摘要。明确接受仅表示 SMTP 接受目标地址，后台和通用重试都不能代替本人再次提交。
- 即时邮件入队、领取和账号操作标记在同一同步事务完成，之后才等待天气。个人备份不会带走本机操作标记，恢复旧个人备份保留防重。只剩标记或仅有导入记录时返回结果不明，不重发也不宣称已送达。彻底清空账号、删除账号、旧版恢复或回到更早的全站快照后，重用操作编号前必须独立核对外部记录。
- `report-delivery.ts` 将日报键还原为账号、刊期和来源。普通正文键比对内容摘要与原文，旧日期键和手动键比对已接收版本的原文，无来源的历史键仅属 Local。V2 从已接收的 Cloud 版本取实际日期，不能把版本 ID 当日期。后续修订或重发可改变最近通知指针，不能替换原投递的正文。自动邮件在领取时重验日报邮件开关和来源选择。手动发送与本人明确确认的普通日报重试只豁免这两个自动开关，仍检查归属、原文和静默。Dot 始终另验当天、本人地址和 Cloud 授权。受抑制的邮件显示为停用，站内接收、排队、SMTP 接受和收件箱到达分别核实。
- `scheduled_at` 记录业务计划，`next_retry_at` 记录传输退避，`quiet_until` 记录静默截止。旧接口的 `nextRetryAt` 仍显示后两者中较晚的时刻。新行统一为 UTC，读取旧行按实际时刻比较，保留原文。周期改期和未发通知在同一事务更新。只有同一周期、同一键、从未尝试且由改期取消的行可凭 `cycle_superseded_at` 恢复。传输中的内容保持不变，明确失败后重领才按原键刷新时刻和文案。
- `notification-attempts.ts` 管非 Push 共享队列。投递 ID 沿用原行 ID，每次领取有独立随机 ID、序号、开始、两分钟租约、外部提交时刻、结束、结果与下一次退避。一次条件更新同时改变父状态与有界历史。只有当前领取可以结算。已转为未知、尚未被下一次领取取代的同一次提交，可追加晚到的明确接受时间，撤销未发出的补投。站内消息在既有同步事务中结算。浏览器就绪、SMTP 接受、设备到达、系统展示和用户查看各自留证。
- 首次领取后 24 小时停止重试，业务窗口可以更短。通常最多 4 次，入队上限 10 次。明确未提交或拒绝后按 5、30、120 分钟退避，后续保持 120 分钟。无法在截止前再试则停止。已耗尽的明确失败经人工请求只增加一次，总数上限 12 次，不清空历史。旧版没有逐次证据的记录保留原计数。日报邮件保留单次限制与明确确认要求。
- 发送前保存渲染后信封和内容的摘要。普通邮件结果不明时仅在原预算与截止内，等 5 分钟再加 0–30 秒抖动，按相同收件人、内容和追踪号最多再提交一次。仍有一次重复的可能。地址、内容或授权变化、第二次仍不明、日报、Dot 本人邮件和旧版无法判断是否已提交的邮件均不盲目重放。稳定 Message-ID 只供追踪。进程已观察到明确接受时，只重试原领取的本地写入。连续写失败会阻止下一轮扫描，存储持久性不明仍按存储合同停写。
- 本人通过 `GET /api/notifications/:id/receipt` 查询非 Push 逐次结果，不返回私有领取标识、信封摘要或正文。`POST /api/notifications/:id/control` 要求 `confirm: true`、当前 `revision` 和允许的 `action`。账号不匹配返回 404，状态变化返回 409。暂停只影响尚未在途的工作，恢复不增加预算、不改变重试下限或截止。原补投结果不明时还须 `acceptDuplicate: true`。次数耗尽或已截止只能结束核对。`review` 记录本人已观察到结果或决定停止，不产生接受、到达或已读证明。
- 「设置 → 通知与提醒 → 投递记录」默认在「常规通知」按需调用 `GET /api/notifications/receipts`。只列本人的邮件、站内和浏览器记录，每页最多 10 条，按创建时间与 ID 降序，返回标题、计划时间和与单条查询一致的回执。`attention=1` 只看暂停与待核对项。下一页原样传入 `before=nextBefore`，在本人当前可见范围内定位上一页末条，不依赖它仍在筛选中。过长或保留前缀的历史 ID 使用位置与账号、ID、时间摘要校验，定位失败返回 409，须重读首页。分页不冻结跨请求快照。读取不记已读、展示或点击。本人系统事件仍限当前管理员，列表、计数、领取、单条回执和操作都按当前身份判断。
- 暂停中的周期通知随原键更新文案和时间，移出计划后不能恢复，同键加回也保持暂停。账号文件仅保留去除私有标识的逐次历史，导入后单列为 `importedHistory`，不获得领取、重试或控制资格。已发送的浏览器历史保留已读事实，旧版按抑制行处理，新版可回看且不弹窗。
- 浏览器弹窗按账号从最近 15 分钟内到期、已记录且未读的行中取最多三条，展示前复核可见性。尚未过期的提醒遇到静默，按实际解除时刻 `popup_due_at` 起算。保存静默设置时同步调整本人的待发弹窗，包含尚未到期的计划。迟到入队或睡过窗口的旧提醒只留收件箱。查询不改回执，已读只记首次。队列重试仍沿用同一投递记录。
- 桌面页面凭候选的 `browserRevision` 向 `POST /api/notifications/:id/browser` 上报 `received`。服务端按登录账号、当前版本和弹窗规则再检查一次。原窗口内至多领取两次，相隔至少 60 秒。返回的 `validForMs` 不超过 60 秒和剩余窗口两者中较短的一项。页面扣除本次往返耗时，复查登录及权限，已过期则不再弹出。丢失确认时可能有一次重复，当前页面只重传回执。
- `observationId` 只供该次上报。`issued` 表示构造函数返回，`displayed` 来自 `show`，`viewed` 来自点击，`error` 只记错误。首次回报时间取服务端时钟，允许乱序、重传和迟到。已读兼容旧确认，不推算为展示或点击。`GET /api/notifications/:id/receipt` 提供逐次 `browserObservations` 与首次时间，不返回观察标识。它们是页面报告，无法独立证明用户已阅读正文。
- 主动提醒的通知标题与补充正文独立保存。历史响应在 `orbitMeta.notification` 提供 `title/body/triggerAt`，执行时间与备注取事项卡，聊天创建时间仍取原消息。只识别既有主动提醒模板和匹配的事项快照字段，老消息原文继续保留，提醒失效或事项变化时保留原提醒内容。
- 新卡片元数据包含通知 ID、对象引用、来源标签、设置引用及事项基线指纹。GET 历史会按当前归属/完成/指纹计算状态；完成与延后接口再次检查，不接受失效卡片。旧主动卡片动作继续支持。站内扫描独立于 SMTP/IMAP；公共应用层消费浏览器前台通知，浏览器队列 sent 表示前台可消费，read 表示前台已确认，系统弹窗是否呈现另查展示事件。GET /api/notifications?popup=1 仅提供当前账号近 15 分钟到期的未读浏览器通知，每次最多三条。超过时限的通知仍可在记录中查看。
- `src/utils/orbit-links.ts` 维护旧 URL 对象定位与安全协议过滤。Settings registry 只含稳定 ID、名称、用途、关键词和定位，不含配置值；账号权限过滤管理员设置。Settings 搜索、全局搜索、AI 只读工具及聊天卡片共用索引，不建立 AI 内嵌设置表单。
- `orbit_activity_events` 只记录成功创建来源、日期改期、确认执行和成功记事优化。复用现有同步事务与 executeOnce，不记录页面停留或复制聊天正文。采集起点在 `orbit_metrics_meta`；未知历史不回填。
- `GET /api/orbit/statistics` 保留旧字段和筛选；自定义 `period=custom&from=<带偏移时间>&to=<带偏移时间>`，最大 367 个自然日对应时长，开始包含/结束不包含。新增 activity、filters、coverage、每日趋势/热图与 metricDetails；`metric/offset/limit` 支持 1–100 条分页。安排分母按安排时间，完成按有效记录；周期与投影去重。无日期待办纳入新增、完成、积压。快照积压不反推历史；成功工具步骤要求 result_count > 0，旧未采集结果不补算。
- 个人报告页面直接消费同一统计/冻结快照：主指标与活动明细通过 `metricDetails` 查原对象，安排未完成明细仅取 `details` 中 `completed=false` 的记录。周/月/年与自定义范围、账号默认筛选及快照发送合同不随布局改变；零与未采集保持独立表达，未知历史不以空列表解释为零。
- `orbit_activity_reports` 保存范围、统计、摘要 hash、洞察、失败信息及自动截止点；模型无写工具，最多三条洞察、有界统计/必要摘要与证据对象，账号选择的 Provider/model，60 秒上限。快照 hash 忽略展示时刻/锚点；事实变化后可重新生成。接口：`GET/POST /api/orbit/activity-reports`、`GET /:id`、`GET /:id/current`、`POST /:id/insights`、`POST /:id/deliver`（confirm=true）。全部检查账号归属。发送预览先绑定保存的事实快照；确认时发送原报告 ID，数据变化不会悄悄替换已预览的内容。
- `orbit_weekly_preferences` 默认 enabled=0，账号时区周日 20:00。`GET/PATCH /api/orbit/weekly/preferences` 只接受 enabled/weekday/hour/minute。稳定计划使用相邻本地周截止点，跨 DST 可能不是 168 小时；修改时点的首期接续最近实际截止点，长停服只取最近一周。账号、截止点唯一；邮件/站内按报告 ID/渠道唯一，报告与投递共用事实快照。模型失败仍为事实版；邮件 sent 仅表示 SMTP accepted。恢复不开启自动周报、不重投旧通知。
- 周报邮件用 `weekly-email-template.ts` 从账号冻结报告生成 HTML 和纯文本，优先展示新快照中的当前未完成、逾期和到期日。历史快照缺失未完成总量时省略该数字。旧区间和站内卡片保留原快照。
- 每日提醒发送日期仍用提醒时区。邮件天气以产生通知的时点换算常驻地日期。天气服务在一个 Open-Meteo 请求内保留 best match 的原天气内容，同时使用同一 ECMWF IFS 数据集的两个整日均值计算体感变化。丢失、不可信或夏令时边界只保留可用天气，旧缓存中的温差省略。
- 地点搜索和单日预报各自最多尝试两次。默认单次等 4 秒，重试间隔 150 毫秒，每个查询连同正文读取和重试最多 8.5 秒。对话依次查地点和预报时两段分别计时。终止对话或关闭地点搜索会取消该调用，不回落到旧缓存。上游失败仍可按原期限使用带来源和时效的缓存。
- 同键预报共享首个请求的时限。普通对话与站内提醒能分别退出，最后一名订阅者离开时立即移除请求并中止传输。迟到结果不得覆盖缓存或移除后续请求。含体感变化的邮件预报使用独立键，成功后也会填充普通缓存。
- `scripts/preview-orbit-mail.ts` 用版本化 JSON 直接调用纯渲染器，输出到新建的本地目录。真实样本和预览仅保存在忽略目录，导出不加载应用服务器或发送通道。

- `orbit_profiles` 只存账号头像附件 ID。JPEG/PNG/WebP ≤5 MB，复用图片签名/配额/文件存储，sharp 转 256px WebP 并清除 EXIF。`GET /api/orbit/profile` 和头像 GET/POST/DELETE 必须认证；响应 private/no-store。
- 账号备份 orbit.connected 保存事件/报告/偏好/头像映射/通知消息映射，文件沿现有 attachments 备份。旧备份缺字段兼容；跨账号恢复保留历史证据并停用原账号链接，自动周报保持关闭；未发送通知转 suppressed。删除/清空账号清理所有新表。
- 首次新增报告表前在运行数据目录 migration-backups 保存既有 SQLite 文件；正常跨库事务保留 undo 恢复。回滚需停服务、保留当前新增数据，再恢复对应四库快照并切回原代码；不能以恢复旧数据库保留升级后新数据。生产迁移、部署、真实 AI/SMTP 与收件箱验收分别授权。


站内通知写入聊天仅表示服务接收。历史接口检查登录账号、投递、原助手消息和映射，系统事件另查当前角色。只对仍匹配的已发送站内卡返回 `inAppReceipt` 及各观察是否已有记录。客户端通过认证的 `POST /api/notifications/in-app` 每批最多提交 50 个通知与消息 ID 对，服务端重验绑定，只记录各事件的首次接收时间。失效项跳过，重复事件不写盘，响应只含匹配项数。网络、429 或 5xx 最多重试两次，只重传本会话原有观察。

- `received` 表示该登录会话已挂载卡片。前台单次交叉面积至少一半时记 `displayed`。只有超过聊天视口两倍高度的长卡才按同一尺寸下实测的可见区段累计。重叠部分按各段最宽实测值计一次，跳过的间隔不计，横向平移可能少计。
- `viewed` 要求前台对可用按钮或链接的可信点击。展示或点击可以补记 `notification_deliveries.read_at`，三项观察相互独立。均不能推断本人读完或事项完成，不改变 `handled`、`discarded`、`nextReminderAt`。
- 个人导入和缺发送时间的历史卡没有实时观察资格。原消息匹配时只返回 `inAppReadOnlyMessageId`，展示后随 `POST /api/notifications/:id/read` 再核对，绑定已变则返回 409。原有客户端保留已读接口，旧已读不回填三项观察。

## 对话历史与邮箱工具路由（2026-10-19）

`/import` 是 AppShell/PageFrame 下的独立邮箱导入页，不装载对话工具栏或记事板。邮箱导入、记录经历、研究与观点统一从“设置 → 高级”进入，不出现在产品主导航、手机底栏或头像菜单；原路由、历史数据与确认行为保留。`/assistant?tool=email-import` 使用 replace 兼容跳转并移除 tool 参数，保留其余查询参数；独立页面左上返回今日。邮箱识别、草稿确认与账号级 API 不变。

`GET /api/ai-schedule/history` 保留无 limit 时的旧响应；新 UI 传 limit（默认 60，最大 100）使用消息与请求联合游标分页，包含尚未产生日志消息的失败/中断请求。响应附 requests、start、nextBefore；before 加载更早页，after 重新读取已加载的当前窗口（含边界时刻全部记录，防止排队后迟到的用户消息丢失）并合并新记录，不能与 before 同用。游标包含排序时间、记录类型和已有 ID，账号/会话所有权仍先验证。时间以首次提交为准；复用确定性的 orbit-user:<userId>:<rootRequestId 或 requestId> 用户消息 ID；继续查询沿用原用户消息，执行关联见上述恢复合同。重试保持 request ID/createdAt，步骤与状态更新不重新追加卡片。

客户端保留已加载消息/请求并按原提交位置排序；最新 40 条请求端点仍用于队列恢复，不是完整历史的唯一来源。更早记录由按钮按需加载并补偿滚动高度；消息深链接按页读取直到目标可见，保持按需读取；清空、切换和删除不能被未完成旧读取回填。只有新增消息序列在读者跟随底部时触发滚动，状态刷新不滚动。历史窗口的扩大由用户加载或当前新消息驱动，不在首次进入加载全会话。

已识别个人周报的站内正文及 `orbitMeta.weeklyReport` 结构化卡片基于通知关联、当前账号拥有的冻结报告快照生成，保留统计范围/时区、完成/新增/记事数字、事项列表和洞察。当前业务数据变化不重算历史报告；事项链接经过安全协议校验，积压/逾期按对象去重。历史 DB 原文、邮件文本和用户普通消息不改写；快照已删除时不返回结构化卡片并显示不可访问状态，不回显旧的 ID/裸链接。站内不再用字符 slice 截断 Markdown。

新站内周报首次入队时在 `notification_deliveries.weekly_insights` 冻结本次选用的洞察，纯事实版保存空数组。旧行的空值仍从原报告显示无来源标记的历史文字，手动重算覆盖前在同一事务保存已发送旧卡片的原展示内容。后续重算不得更改已投递正文、卡片或邮件。自动通知不会借用手动结果。

### 统计默认筛选与等待文案

`GET /api/orbit/preferences` 返回 `statisticsFilters:{taskType,reportSource}`，`PATCH` 接受同名完整对象。枚举与统计查询一致：事项为 all/event/todo/reminder，来源为 all/local/cloud；拒绝缺失、未知字段或无效枚举，所有输入在修改任一偏好前校验。仅写入当前认证账号的 `orbit_preferences.statistics_filters` 可空 JSON 列，旧账号/缺失值默认 all/all，保留其他偏好。

偏好只为交互式实时统计提供默认值，不改变自动周报或历史冻结快照。原报告列表及详情 API 仍检查账号归属；列表在设置中管理，打开后沿用 `/project?view=statistics&report=...`。自定义范围先在浮层编辑，应用后提交原 UTC ISO 半开区间；URL 保留周期与范围，返回当前周期保留周/月/年类型。

`exportOrbit/restoreOrbit` 携带 `statisticsFilters`；旧备份 merge 保留目标值，replace 恢复 all/all，非法值在写入前拒绝。此偏好没有资源 ID，允许按既有账号恢复流程导入，不触发发信或 AI。

请求状态中的俏皮话是前端展示：queued/running每条独立随机停留2–5秒后从现有随机袋轮换，使用引号、独立的小型Loading和弱一级文字区分趣味文案；不是工具调用或真实进度。淡出/淡入与本地文案尺寸占位只影响展示，尊重reduced-motion；终态、卸载及页面隐藏清理/暂停俏皮话计时，后台暂停旋转。不进入消息、备份、日志或模型上下文。真实步骤、耗时、错误、取消与重试仍由既有请求状态决定。
