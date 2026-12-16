# 生产前证据缺口

2026-12-16 +08 · [e3b55df](WAVE-2.3-CLOSEOUT.md)。离线制品通过，尚不能据此发布。以下均为后续建议，未访问生产系统。所有者逐项授权，服务管理者配合，生产切换另需 AGY 和独立发布许可。

|对象与影响|已有实现及证据|缺口、准入与阶段|
|---|---|---|
|Linux 接收端、运行目录与可用性|scripts/operations/receive-release.py 验签 → deploy-release.py → 同机 verify-release-archive.py:198–222。默认 production-linux-node_modules，历史 complete-linux-node_modules 需显式 complete。离线 15 项负向、冷启、A/A0 回退通过|接收程序独立安装，目标版本未知。发布准备阶段由运维核三脚本、Python、签名、来自同次可信 CI 的 SHA/commit/version、容量与 inode。先隔离验证正确包接受与错误包拒绝，禁止自动降级|
|Android 设备、通知与账号|[平台矩阵](PLATFORM-CAPABILITY-MATRIX.md)，JVM 测试源码与服务端合成验证，旧设备安装记录|客户端放行前设备持有人及所有者批准，核 APK 摘要、签名、权限、测试账号与 Firebase 配置。锁屏、断网、后台、重启、时区、换号、组件、FCM 与本地去重；真实推送单批批准|
|SMTP、收件人及发送配额|server/email-service.test.ts 覆盖 accepted/rejected 归一化|发布前经所有者和收件人许可，用受控地址限量验证，关联 Message-ID、服务回执、收件箱和垃圾箱，未确认前防重复发送。accepted 不能证明到达|
|外部账号、账单与同步内容|server 下 ai-service、weather-service、caldav-bridge、android-push、user-mail-service 的 .test.ts 及 integration/daily-report-cross-project.test.ts 仅表明有合同测试|服务开放前由所有者和各服务管理员按 AI、天气、IMAP、CalDAV、OSS、日报媒体/R2、FCM 逐项批准。隔离账号、最小权限、限额、失败撤销、远端回执及费用对账，Local 与 Cloud 分验|

按[部署合同](../../DEPLOYMENT-PATHS.md)，正式 main 同次 CI、受保护 production 环境、暂存、停写排空、冷备、旧目录与配套依赖可回切均为后续放行要件。核 /api/ready 身份及存储查询，health 不足。不得把私仓 B.tgz 直接当作正式发布授权。生产版本、接收兼容性、真实掉电耐久性均未知。
