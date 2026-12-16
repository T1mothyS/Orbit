# Wave 2.3 证据索引

2026-12-16 +08 · [适用源码与事件链](WAVE-2.3-CLOSEOUT.md) · [正式运行](https://github.com/T1mothyS/Orbit-linux-acceptance/actions/runs/49743201173) · [Artifact 16976604558](https://github.com/T1mothyS/Orbit-linux-acceptance/actions/runs/49743201173/artifacts/16976604558)

本机归档按包名定位。原候选和第一次失败包在 Orbit-Wave2.3-evidence，其余过程包与该目录同级。原始 Artifact 和日志在 Orbit-Wave2.3-R1-CI-2-formal-e3b55df。下表逐包检查配套摘要、ZIP CRC、非目录成员名唯一和入口。未重新下载。内部自带 ZIP 仅按外包成员计一次。

|归档|文件数|SHA-256|定位样例|
|---|---:|---|---|
|Orbit-Wave2.3-R1-49717415358-FAIL.zip|39|d9183603e9af4bb1a72b7c92d3d21b3544fe66fa09c8e843b4921b9233812b3c|WAVE-2.3-R1-FORMAL-FAIL.md|
|Orbit-Wave2.3-R1-999c61e-evidence.zip|4221|ddc0616037aaad7d9d6c0577fb98b197ab6d1f0ab8121cd3301ae42c77e8a796|WAVE-2.3-R1-ADVERSARIAL-TESTS.md|
|Orbit-Wave2.3-R1-CI-2-49743201173-PASS.zip|42|7e8786d027707e7a33fdd60e4ec7a336092f97e414dc8d7a5fd895945c4e4884|WAVE-2.3-FORMAL-CLOSURE-REQUEST.md|
|Orbit-Wave2.3-R1-CI-2-e3b55df-evidence.zip|4207|582eea4562abae0fc44610ca9e1dfe68aaf76d235a94eddd7957894735cd3310|WAVE-2.3-R1-CI-2-AGY-REVIEW.md|
|actions-logs.zip|23|bae584ea876df9c794df366e2606751855b557aba78d0f115a60b20cb109308f|0_acceptance.txt|
|artifact-16976604558.zip|4138|caffb20e57c41ff8b4a2ae010fe8f12714f2a383398a6d567633852cff3c31f8|SHA256SUMS|
|Orbit-Wave2.3-RCA-49684524479.zip|2521|c04fd40490e67a5a27317c9c80ce45f360788d0fbf1979bd2072776ef63bc669|CONTINUOUS-REQUIREMENTS.md|
|Orbit-Wave2.3-RCA2-49684524479.zip|324|fe3a315705a484d4c4912ba71b4b24c69777c64f2cf0e362e1e28e800d4fa11c|CONTINUOUS-REQUIREMENTS.md|
|Orbit-Wave2.3-49684524479-FAIL.zip|50|fa3e712257c3a3d020335362a215d94071105b870023795bfbe88bf1402feaf5|FORMAL-FAIL.md|
|Orbit-Wave2.3-5fdef3d-evidence.zip|2172|df151980f3e41e52d7e1f62b3511dcd9e89bcb2510e1b504dca6deb13869e2c5|handoff/WAVE-2.3-AGY-REVIEW.md|

- 正式 Artifact 共 445842598 字节，4138 项含 SHA256SUMS 本身。直接读取 ZIP 重算其余 4137 项，与清单精确一致。核对 run.json、artifacts.json 及包内 run.txt、head.txt、tree.txt、version.txt。full、strict-visual、r1、production、rollback 分别存放主流程、视觉、专项、运行包和回滚证据。
- 本地 PASS 包 42 项，内嵌的 Artifact 和 actions-logs.zip 与独立副本逐字节摘要一致，另含审计脚本、运行元数据与当时尚待批准的申请。属于有意重复保存，各外包摘要无重复。后来的所有者确认见结项页。
- 过程材料分为原候选、两轮 RCA、R1、CI-2。分别查 handoff/WAVE-2.3-SCOPE.md、WAVE-2.3-RCA-REPORT.md、WAVE-2.3-RCA2-REPORT.md、WAVE-2.3-R1-ADVERSARIAL-TESTS.md、WAVE-2.3-R1-CI-2-AGY-REVIEW.md。两份 FAIL 包独立保存。只对正式 Artifact 宣称全量内部 SHA 验证。私有链接可能过期，保留本地原件和校验文件。

## 失败包原件复核

独立副本位于原候选的 formal-5fdef3d 及 Orbit-Wave2.3-R1-formal-999c61e。按各自 download.sha256 与 ZIP CRC 核对，均匹配。

|Run|原件|文件数|SHA-256|
|---|---|---:|---|
|49684524479|artifact-16951815540.zip|4021|3aed0d61e0f7c1a20b7bbfec9f75e372baac958982254d0823822fd134515e4e|
|49684524479|actions-logs.zip|20|8426d82926f216e1ae47c459acffd6a7558fb048bf9b0966d699bb0108d13c24|
|49717415358|artifact-16964561269.zip|2155|04d7c6e35fcb03d78d87ce13254f2688d61384f9139d00a761e4cf1d5be2b87b|
|49717415358|actions-logs.zip|22|cf2740f669d489ec4aee152f96d79a027924093219604f49ffa2d8c9afb77534|
