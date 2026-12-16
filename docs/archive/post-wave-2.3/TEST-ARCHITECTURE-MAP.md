# 测试体系与可证明范围

2026-12-16 +08 · [正式结果和基线](WAVE-2.3-CLOSEOUT.md) · [执行合同](../../TEST-MATRIX.md)。读取归档与当前测试配置，未重新运行产品测试。

```mermaid
flowchart TD
  S[冻结源] --> N[Node 单元和临时 API / Python 运维]
  S --> B[类型 / UI lint / 构建 / 文档]
  B --> U[Full UI 和独立 Strict Visual]
  U --> R[移动定向与 R1 生命周期]
  B --> L[Linux staging 与树完整性]
  L --> O[离线冷启 / 篡改 / 业务 / 回滚]
  U -.-> D[真机和桌面待验]
  O -.-> P[生产与真实通道待验]
```

箭头表示验证层次，不承诺实际作业顺序。

|层级|依据与覆盖|边界|
|---|---|---|
|Node / API|scripts/test-suite.mjs 选择 server 顶层 .test.ts、design-values、measure-bundle、fact-safety；独立和 Full 各 824，含临时 HTTP 与单元|API 计入 Node，未另算独立总数，跨项目集成不自动纳入|
|Python|scripts/orbit_operations_test.py，25|运维逻辑，非线上安装|
|UI / 严格视觉|playwright.config.ts、scripts/verify-ui-execution.mjs，双 436、Linux 122 图|只证当前环境，未证 Windows、Mac 或原生|
|R1|tests/ui/mobile-gestures-noteboard.spec.ts 与私有工作流 r1 四格及移动套件，21 和 22|受控真实过渡事件，不能反证历史首错唯一原因|
|Linux staging / 完整性|production 下 compare.log、B.sbom.json、B.tree.json、negative.log|锁树与 15 拒绝案例，接收端未验|
|离线运行|cold.log、regression.log、sdk.log、rollback，94 项及回退|真 Linux 离线，外部 SDK 替身或装配检查|
|原生与桌面|android/app/src/test 下 ReminderDeliveryPolicyTest.kt、WebOriginPolicyTest.kt；Electron 编译暂存|未证明本次 JVM 执行、设备、真实 FCM 或桌面安装。见[组件测试](WAVE-2.4-TEST-COVERAGE.md)|
|外部集成|integration/daily-report-cross-project.test.ts 另有专项，SMTP、模型等本轮无真实证据|按[生产前置](PRODUCTION-READINESS.md)逐通道取证，模拟和服务接受均不等于用户收到|
