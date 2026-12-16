# Widget 覆盖与缺口

2026-12-16 +08 · [e3b55df](WAVE-2.3-CLOSEOUT.md) · [功能链](WAVE-2.4-MACOS-WIDGET-PREFLIGHT.md)。下表后续验收为建议，本轮未加测试或运行设备。

|编号|现有证据与层次|仍需单独证明|
|---|---|---|
|T1 服务与隔离|server/connected-report.test.ts:214–254 临时 HTTP 覆盖 401、换证、专用凭据读取、no-store、账号、正文与日程排除、path、完成变化、跨用途和版本撤销。server/android-push.test.ts:214–216 提醒与组件凭据互拒|Mac Bearer 真实桥联动、时区跨日及旧消费者兼容|
|T2 网页与 IPC|常规 typecheck/build，UI 会挂载 App，普通浏览器缺桥会提前返回。tests/ui/evolution-stage.spec.ts:59–61 对 native-today-widgets 历史节点「原生今日小组件」文案及 3 个关联项有硬断言，不执行系统组件|未见桥专测。需覆盖并发换号、离线、权限撤回、非主 frame、超限快照、helper 超时与清理失败|
|T3 Swift|脚本有编译与验签步骤，未见 Swift 单测或 WidgetKit 视觉批准图|三档明暗、锁屏隐私、长标题、异常 JSON、45 分钟严格大于边界、午夜失效和系统刷新延迟|
|T4 平台|常规桌面暂存不含 opt-in 扩展，Linux 严格图只验 Web|双架构签名、公证、组件库、冷/热启动、移除与回装，普通 DMG 及旧协议回归|
|T5 Android|服务端部分覆盖，原生测试见[平台矩阵](PLATFORM-CAPABILITY-MATRIX.md)|真机添加、缩放、30 分钟请求周期、后台、过期换证、点击、换号和禁用；提醒、FCM 与重启恢复另验|

隐式依赖包括 useAuth 清理、编辑后共享事件和主进程启动配置。后续变更须同步复查 docs/ARCHITECTURE.md、docs/TEST-MATRIX.md、docs/RELEASE.md 和平台说明，不能通过删掉历史里程碑或替换批准图证明退役。
