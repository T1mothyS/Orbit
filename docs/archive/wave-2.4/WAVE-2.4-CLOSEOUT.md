# Wave 2.4 结项报告

**CLOSED / PASS** · 2026-12-16（UTC+8）。所有者以 [Run 49801682494](https://github.com/T1mothyS/Orbit-linux-acceptance/actions/runs/49801682494) Attempt 1 的 SUCCESS 正式批准结项。运行时间 20:56:00 至 22:12:09。三项作业全部成功。本裁决只关闭 [C35](../../TASKS.md#技术债务台账) 的 macOS Widget 退役范围。Wave 2 整体仍开放。

## 冻结身份与历史

|对象|Git 提交|Tree|
|---|---|---|
|产品 0.85.19-261216.1851|31f85870db1378949846e72c8b5977b281ef1fc5|d2c5ba6f824396527fb58bcd1aac979c0a43fd8e|
|R1 验收工作流|5d0818be2980c6b8ed0d4035dc4d8b284d0538f7|ab5cfe0b657b80618a53b6a13736c146bf2af77b|

产品分支 codex/wave2-4-macos-widget-retirement，继承 [2.3](../post-wave-2.3/WAVE-2.3-CLOSEOUT.md) 的 e3b55df15fba2d1bf3da06b6951e6409c3d7257c。R1 在私有 ci/wave2-4-r1-android-31f8587 验收，唯一父提交为上表产品，仅新增 frozen-acceptance.yml。文档结项从产品提交独立分支，未引入私有工作流。

[首次 Run 49787816356](https://github.com/T1mothyS/Orbit-linux-acceptance/actions/runs/49787816356) Attempt 1 保留 FAIL。Android 找不到 sdkmanager，退出码 127，Gradle 未启动。R1 独立获批，校验工具摘要、隔离安装 SDK 并预检路径和版本，使用同一产品重新验收。两次运行均无重跑。原 FAIL 与 R1 待结项报告按当时时点保留，本页追加最终裁决。

## 正式验收结果

按[退役清单](WAVE-2.4-RETIREMENT-MANIFEST.md)和[测试核算](WAVE-2.4-TEST-ACCOUNTING.md)核对。结项复核归档证据，未再次执行 CI。

|范围|结果与边界|
|---|---|
|macOS|ARM64 未签名包 1,504 项、asar 7 项。扩展、helper、组标记、专用协议与 IPC 已退出。通用桥、沙箱、菜单、窗口生命周期、无效通知拒绝和合成旧数据保留通过|
|Android|Debug、Gradle 53 项、JVM 13/13（来源 10、提醒 3），lint 0 错误、61 警告。TodayWidget、FCM、AlarmManager 及共享接口保留，真机行为待验|
|Linux 与 Web|独立和 Full Node 各 825/825，原 824 保留并新增退役测试。Python 25/25。类型、UI lint、构建、Gallery 排除、文档与差异检查通过|
|视觉|Full UI 与独立严格视觉各 436/436，执行重试为 0，无失败、跳过或不稳定项。122 张批准图摘要不变，移动与 Transition 43/43|
|隔离制品|运行树 742 个依赖位置，业务 94/94、负例 15/15。离线冷启、中断恢复、A 和 A0 回切通过。B.tgz SHA-256 为 477e0dc6b6e5cd808a3457085a6a9e60264b9b6614ff984edacddbcdc79d52e0|

## 持久化归档

已从本机项目外持久目录重新读取三个 ZIP，核对同名 .sha256、ZIP CRC、文件名唯一性及内部 SHA256SUMS。正式包保留运行与作业元数据、工作流、原始日志、测试结果、制品及 WAVE-2.4-R1-FORMAL-ACCEPTANCE.md。可按下表文件名与摘要独立复核。未验证异地副本。

|归档文件|SHA-256|内部校验项|
|---|---|---:|
|Orbit-Wave2.4-31f8587.zip|6c7e7830289f8afcff6a0f45841c19f3a03a4fdb4fab01c5bff393ba17772f8b|4199|
|Orbit-Wave2.4-R1-Android.zip|aadac11ca80f8da293a4dbf3e88d1213c0c8de9e79fbef05dde49284b641ece9|74|
|Orbit-Wave2.4-R1-formal-5d0818b.zip|16012da2899b7c3ba7da254ed732259f69c18f06a3d22eed2be24349c4be2b07|60|

正式包内三个 GitHub Artifact 与元数据摘要一致，内部共 4,159 项通过校验。

|Artifact|ID|SHA-256|内部校验项|
|---|---|---|---:|
|frozen-acceptance|17008977329|0f9242e5a9857c580bd9c514d8b952acace57edc507cdfaaacb6cd39b69c61d8|4139|
|macos-evidence|17001490609|8060fdaa013c198ee0d7be0e535fd2af98a1b574753d3e9aee181637a073c03b|5|
|android-evidence|17000763161|197b999a96590f92f3b9a5f7c243c4ac06a36911279f93e7aa6863a568f67b6c|15|

失败目录 Orbit-Wave2.4-formal-31f8587 独立保留，SHA256SUMS 自身摘要为 a2e74bcf547133a68a23d17427f48660d23998942ca15451fed10108c3e017f8，9/9 项复核一致，含 WAVE-2.4-FORMAL-FAIL.md 和原始日志。

## 后续验收清单

以下各项均未关闭。执行前按[后续决策](POST-WAVE-2.4-NEXT-DECISIONS.md)分别取得相应授权，记录环境、结果和恢复证据。

- [ ] 2.5 桌面候选验证 Mac Intel、签名公证、旧版升级和回装，Windows NSIS 安装升级、隐藏与退出。实测托盘、快捷键、通知到达、文件导入导出和断网行为。旧 App Group 可能留存标题，单独决定清理策略，未经批准保留。
- [ ] Android 平台验收跟踪 61 条 lint 警告。用获批签名包在真机含 MagicOS 验证组件刷新、换号隔离、禁用、后台锁屏、重启、时区、闹钟及 FCM 到达和去重。
- [ ] 5.2 兼容退出前核查旧客户端、410 行为和共享接口消费者，保留 Android 访问及回退路径。
- [ ] C29 分批复核公告可达性、锁文件与实际交付包差异，验证修复、离线制品和旧版回退。
- [ ] C28 生产接收端 HOLD。旧校验器曾拒收新格式。比对目标脚本与运行环境，在隔离副本验证签名正反例、原生库、停写冷备、切换失败恢复与新增写入保全。
- [ ] 外部服务分别验收 S3/R2、Agent SDK、WorkBuddy、AI、天气、IMAP、CalDAV、OSS。SMTP 受理和收件箱到达分别授权取证。
- [ ] 整合前重新核对 main、分叉、候选身份及自动部署开关。合并、发布、生产部署分别审批。Wave 3 生产迁移维持 NO-GO，待[迁移与反迁验证](../post-wave-2.3/DATABASE-READINESS.md)。

## 启动前准备

**Wave 2.5 未启动。** 已有[职责基线](../post-wave-2.3/WAVE-2.5-ELECTRON-ASSESSMENT.md)、[三种方案及估算](POST-WAVE-2.4-NEXT-DECISIONS.md)和上方验收缺口。Mac Widget 已退出，Electron 仍提供原生窗口、菜单和托盘。维持现状，未做去留裁决。

启动前由所有者明确日常客户端使用、托盘与快捷键、通知、文件和离线需求，选择保留、缩减或退出。若考虑浏览器或可安装网页替代，需列出无法等价的操作、用户可接受的差异、迁移入口和旧版回装条件。另获启动授权后再冻结范围、平台矩阵与回退标准。本次止于文档归档。
