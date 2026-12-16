# WAVE 2.3 — CLOSED / PASS

2026-12-16 +08 · 所有者在 STEP 5 授权中正式确认。覆盖 Linux 离线交付、移动退出修复和验收隔离。此前申请的“待确认”保留为历史状态。

|身份|核验值|
|---|---|
|产品|codex/wave2-3-r1-ci-scope-fix · 0.85.18-261216.1126|
|Source SHA|e3b55df15fba2d1bf3da06b6951e6409c3d7257c|
|Source Tree|7314800b4bbaf692bef13c3bf0157c2a15b8352c|
|私有触发提交|4063700bdedb9aa9d0a322f3bbe5aedda434d17b，唯一父为上述源码|
|正式分支|ci/wave2-3-r1-ci-2-final-e3b55df|
|正式运行|[49743201173](https://github.com/T1mothyS/Orbit-linux-acceptance/actions/runs/49743201173) · Attempt 1 · SUCCESS|
|Artifact|16976604558 · SHA-256 caffb20e57c41ff8b4a2ae010fe8f12714f2a383398a6d567633852cff3c31f8|

## 交付与边界

原目标是解除服务启动对开发安装的依赖。scripts/stage-linux-runtime.mjs 使用独立锁定生产树，保留 tsx、平台可选件、帮助与 Worker 等资源。scripts/prepare-linux-release.mjs、scripts/verify-linux-release.mjs 与 scripts/operations/verify-release-archive.py 负责封装与核验。正式 production/compare.log 对照同源 A/B，安装位置 1067 → 742，压缩字节 276447973 → 195779661，减少约 29.2%。245 个本地模块及资源对照一致。Electron 和开发工具排除，SDK 装配保留。B.tgz SHA-256 为 1a02dbd0a242704bedbd9f211008d9699c2d9ab77fb2cf50341bb4fb15bc0df9。

WSL2 Ubuntu 24.04 本地通过，两个故障自测先定向通过。AGY 57e530d2-2a69-47e5-a402-778558f9b750 签署候选准入。正式结果另取自 GitHub，见[证据索引](WAVE-2.3-EVIDENCE-MANIFEST.md)。

本地数值引自 WAVE-2.3-R1-CI-2-REGRESSION-REPORT.md，正式数值来自独立 GitHub 归档。原件按证据索引保存在本机，未附入 Git。本轮核验归档与摘要，未重跑产品。

|门禁|WSL2 本地|GitHub 正式|
|---|---|---|
|Independent Node / Full Node / Python|824/824、824/824、25/25|824/824、824/824、25/25|
|类型、UI lint、构建、文档|通过|通过|
|Full UI / 独立严格视觉 / Linux 批准图|436/436、436/436、122/122|436/436、436/436、122/122|
|原生竞争与生命周期 / 移动定向|21/21、22/22|21/21、22/22|
|离线冷启动、回滚、业务、负向篡改|通过，A 与旧 A0 均回切，94/94、15/15|通过，A 与旧 A0 均回切，94/94、15/15|

正式七份 execution.json 均配置零重试，逐例一次且 retry=0，首次失败、最终失败、跳过、重试、Flaky 均 0。Node 两组内部各模拟一次重试并正确拒绝模拟 Flaky。专项 43 份 Trace 已留存。未将多组重叠用例相加。

## 整改时间线

|事件|发现与处理|验证及局限|
|---|---|---|
|[49684524479](https://github.com/T1mothyS/Orbit-linux-acceptance/actions/runs/49684524479) FAIL|5fdef3d 移动退出采样不足，冻结失败证据|原 Trace 两帧和补点都在 112px、模糊 8.55385px，未抵达 390px|
|RCA-1|translate 结束事件使采样提前停止，未放宽阈值|回放证实机制，缺实例身份|
|RCA-2|短拖回弹完成后立即新拖，可信延迟事件能误结束导航与采样|证明缺陷可达，不能追认首次失败的具体事件|
|R1 607b932 → 999c61e|src/hooks/useMobileGesture.ts 与 tests/ui/mobile-gestures-noteboard.spec.ts 独立识别实例|先导 17/19，旧实例读到 idle、同步点击被防误触拦截。留原件，调整旧回弹实验时点与中断时点；新旧四格 2+2+2+15 通过。旧事件到达时新退出在运行，双新 AI 13 帧、日报 14 帧到 390px 和零模糊，完成后导航|
|[49717415358](https://github.com/T1mothyS/Orbit-linux-acceptance/actions/runs/49717415358) FAIL|全局 NODE_OPTIONS 预载污染 Reporter 输出并破坏模拟重试|独立 Node 正常，Full 两例异常，未以重跑消除|
|R1-CI-2 e3b55df|scripts/verify.mjs 和 scripts/verify-ui-execution.mjs 只给真正执行 UI 的子进程传零重试|server/ui-test-discovery.test.ts 仍可配置 1 次模拟重试，JSON 可解析，候选准入通过|
|49743201173 PASS|首次本地 refspec 被拒且无远端变更，核对后一次有效推送|正式 Attempt 1。下载后 Mac Python 3.9 复验未完成，3.12 复验同包通过，未重跑 CI|

工程约束已落在 [UI 规范](../../UI-GUIDELINES.md) 和 [测试矩阵](../../TEST-MATRIX.md)。异步完成要确认当前实例，元素和属性不能独立证明归属。零重试仅作用于 Playwright execution，禁用全局注入，机器报告不混入诊断输出。

[生产缺口](PRODUCTION-READINESS.md)仍需独立授权。制品提供桌面解耦和后续数据库驱动核验的参照，不代表桌面已退役、迁移已放行或 main 已更新。
