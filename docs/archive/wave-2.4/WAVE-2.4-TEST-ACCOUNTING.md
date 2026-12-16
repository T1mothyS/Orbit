# Wave 2.4 测试核算

基数取自 [Run 49743201173](../post-wave-2.3/WAVE-2.3-CLOSEOUT.md)。见[退役矩阵](WAVE-2.4-RETIREMENT-MANIFEST.md)。原有测试改动 0，删除 0。Swift/签名脚本、桥、清缓存、点击均未发现独立自动化测试，对应专属构建验签随脚本退出。历史演进断言继续执行。

|套件|原有|候选计划|核对依据|
|---|---:|---:|---|
|独立及 Full Node 各|824|825|server/desktop-retirement.test.ts 一项边界检查，其余发现不变，CI-2 模拟重试保留|
|Python|25|25|Full 服务日志与 suite|
|Full UI、独立严格视觉各|436|436|原始 JSON 与 discovery、receipt，执行零重试，失败、跳过、波动、重试均零|
|批准图|122|122|原图与策略零差异|
|Linux 业务、负向|94、15|94、15|另核离线冷启、旧包回切、Electron 零项|

额外执行 R1 移动与过渡四格、Mac 隔离启动及实包清点、Gradle Debug 与单元测试，单列不计入 Node。Android 注册和刷新、服务端 T1 不因平台退役降低。正式 CI 申请前按原始回执核对实数，偏差必须解释并重新裁决。
