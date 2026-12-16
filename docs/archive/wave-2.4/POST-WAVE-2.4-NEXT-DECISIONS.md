# STEP 5.1 后续决策 · 2026-12-16

## main 方案，未执行

只读 ls-remote 与本地 main 均为 bf9cda61104a5d657e3a740b8bb00c204d865904。Wave 系列独立推进，私有 CI 验证没有推进公开 main。merge-base 即 main，差 0/45。沿 [谱系](../post-wave-2.3/GIT-BASELINE-AND-WORKTREE-INVENTORY.md) 经 f8e9929 → 454037e → 5fdef3d → 607b932 → 999c61e → e3b55df，可快进。主检出 8d1184e 差 2/23，fb8a939 与 8d1184e 仅改合成视觉夹具和聊天串行，ee1b8b9 已移植意图，后续 R1、CI-2 又改同区。不要重复应用。保留 Android 历史提醒、Gemini 代理两线、工具源、数据库实验及展示分支，逐项核行为差异，分支独有提交不等于缺功能。

正式 CI 通过后重新比远端、祖先、Tree 与签署证据。先独立核实 CD 变量和部署禁用，ci.yml 在 main push、verify 成功、ORBIT_CD_ENABLED=true、有效提交信息且不含 [hold production] 时可部署。未确认禁用不推送。单独获批后才可快进。若 main 前移分叉、需带入额外功能或变更提交信息，另建整合候选复审重验，保留旧 SHA 和旧制品，禁止改写历史。

## Wave 2.5 · C35、C28，暂保留

与[职责基线](../post-wave-2.3/WAVE-2.5-ELECTRON-ASSESSMENT.md)相比，退出 Swift 构建、双重签名、扩展刷新与专用协议后，不再需要系统速览宿主。仍用远端 HTTPS，未发现通用自动更新或完整离线业务。历史安装记录无法证明日常使用。以下为单人开发估算，不含签名等待和用户观察期。

|选择|可执行范围与前置|估算|
|---|---|---|
|保留，建议|维护 main/preload 编译、builder、Chromium 补丁、导航与 IPC，分别测 Mac 菜单托盘、Windows 隐藏和 NSIS 升级、签名与手动更新|每轮 1–3 人日|
|缩减|先对旧壳和新 Web 交叉测文件选择、中文导入导出、登录和通知。逐条核窗口和通知桥消费者，保留菜单快捷键与托盘，兼容期后才收紧权限|4–8 人日，内核成本仍在|
|退出|浏览器已有主要业务，可安装网页可试独立窗口、授权通知。验证后台投递、下载权限、离线需求，托盘和原生窗口控制无直接等价；需用户接受差异、迁移入口、旧版更新终止通知和签名包回装|10–20 人日以上，不含重建原生宿主|

请所有者确认日常是否打开客户端、依赖哪些独有功能、浏览器是否够用、托盘/菜单快捷键/原生通知各是否必需、离线必须完成什么。未加遥测。

## 生产接收端与回滚 · HOLD

**仓库内已复现版本不兼容。** 本地 main bf9cda6 至 e3b55df 的 scripts/operations 三脚本仅 verify-release-archive.py 有差异。用 Python 临时生成 25 项最小 tar.gz（根目录、必需文件、原生前缀占位、合成锁和匹配摘要，Linux x64、Node v22.23.2、production-linux-node_modules）。同包同 SHA 输入两个 verify_archive 默认路径，main 报 RELEASE_MANIFEST_IDENTITY_MISMATCH，2.3 返回 25 项。另在 scripts 执行 `python3 -B -m unittest orbit_operations_test.ReleaseArchiveTests` 5/5 通过。仅证清单与校验器，不覆盖真签名、ABI 或安装版本。

- receive-release.py 用 OpenSSL 公钥核 64 字节签名，消息绑定 mode、commit、version、sha256、size、run、attempt，收流复核包摘要。probe 仅验签。deploy-release.py 同目录加载校验器，未传模式。旧版只收 complete，新版默认 production，显式 complete 只供历史包独立校验，不可在发布链兜底。
- 新版查 files、外层摘要、锁版本、直接依赖、嵌套位置、开发工具禁入、modulesSha256（含可执行位与链接目标）。必需 sharp、libvips、GNU canvas、Linux esbuild、sql.js WASM、PDF 资源等。前缀存在不能证明可加载，需目标环境冷启。
- 运维另批后比对三脚本摘要、Python/OpenSSL、Node、glibc、空间和 inode。若仍为旧版，保留原套件及权限，先在隔离副本成套更新，再用一次性密钥验签正反例、错 SHA/身份/模式、缺原生库、依赖篡改及 15 项负例。仅同次可信 main CI 目标包可进入下一步。任何误收误拒均停止，恢复旧脚本并保持旧制品。
- 独立批准后才演练停写排空、冷备及校验、切目录、保留旧树配套依赖、内外 ready 与业务读写。模拟切换失败应经 recover 回旧树重验，若已有新增写入须先保全并确认一致性。未触及生产。

## C29 逐包复评 · 未关闭

2026-12-16 以 e3b55df 的 package-lock.json 为准，只向 [npm 公告接口](https://registry.npmjs.org/-/npm/v1/security/advisories/bulk) 提交公开包名与解析版本。1150 个位置、973 个名称。下表按实际入口优先级排序，每包列出一个代表公告，计数按包内公告 URL 去重。P 表示命中位置随生产依赖解析，D 表示命中版本仅开发依赖；同名不同版本分开。生产包是否实际携带仍需对照最终 Linux tar 逐路径核验，Web 与 Electron 分发面另计。无命中不保证安全，未做攻击实验或自动升级。

|依赖与命中版本|公告数 / 代表项|影响判断和复验重点|
|---|---|---|
|nodemailer P10.0.15|[3](https://github.com/advisories/GHSA-m943-m63m-w62w)|优先。email-service.ts 真实收件地址解析，验证码及日报误投风险。先离线验证单一规范地址与 envelope 完全一致，再考虑发信。|
|electron D43.4.1|[9](https://github.com/advisories/GHSA-qmv3-fv6v-rmhq)|优先。虽为开发依赖，桌面应用实际加载远端 Web 和 preload。单列证书、沙箱、弹窗和权限修复及双平台回归。|
|react-router P7.18.2|[6](https://github.com/advisories/GHSA-mjj8-rxh9-q8f5)|优先。BrowserRouter 接收站内路径，核长路径与重定向。未见 SSR 渲染入口。|
|dompurify P3.4.15|[7](https://github.com/advisories/GHSA-cg2g-xh64-v4q7)|知识库 Mermaid 严格模式仍处理用户内容，检查模板模式、清洗和 SVG 二次插入。|
|@modelcontextprotocol/sdk P1.29.0|[6](https://github.com/advisories/GHSA-22jm-h49p-29qw)|WorkBuddy 经 Agent SDK 进程内工具，复查重定向、授权与请求限额，未见对公网开放 MCP 服务。|
|body-parser P2.3.0|[1](https://github.com/advisories/GHSA-27r3-jxmh-p828)|复查 SDK 内 Express 5 压缩体处理。主 Express 4 的 1.20.9 未命中该条。|
|hono P4.13.8|[6](https://github.com/advisories/GHSA-5r4p-p66f-jhc7)|MCP 间接路由，核是否启用静态服务与中间件。|
|@hono/node-server P1.19.17|[2](https://github.com/advisories/GHSA-rmxm-3fg6-px4f)|同链，未见 Orbit 直接挂载该服务，核路径解析。|
|websocket-driver P0.7.5|[8](https://github.com/advisories/GHSA-c4gv-fww2-jp3r)|Firebase 依赖链。当前推送用 messaging，未见开放该 WebSocket 服务。|
|unzipper P0.10.14|[1](https://github.com/advisories/GHSA-2756-j7rr-9464)|ExcelJS 输入来自文件解析 worker，先验归档再内存加载，未见直接 Extract 到目录。|
|ip-address P10.5.0|[5](https://github.com/advisories/GHSA-rpw4-54j3-4h4q)|限流或代理链，核地址分类用途及输入长度。|
|fast-uri P3.1.8|[4](https://github.com/advisories/GHSA-w74x-v6f9-j3xg)|AJV 相关，核是否允许非可信 URI 参与引用解析。|
|fast-xml-parser P5.11.2|[2](https://github.com/advisories/GHSA-474x-hrwr-fgx4)|Google Cloud Storage 间接，核 XML 返回体边界，区别于 R2。|
|cross-spawn P7.0.6|[3](https://github.com/advisories/GHSA-ghv9-86vm-4v8m)|MCP/构建依赖，公告涉及 Windows 批处理，核桌面工具入口。|
|glob P10.4.5、P7.2.3|[3](https://github.com/advisories/GHSA-5j98-mcp5-4vw2)|核归档工具路径模式及 CLI 调用，未见业务直接调用命令模式。|
|minimatch D9.0.9、P9.0.9、D10.2.6|[2](https://github.com/advisories/GHSA-g3hv-75wg-m249)|核归档及构建模式来源，避免不可信表达式。|
|uuid P9.0.1|[1](https://github.com/advisories/GHSA-w5hq-g745-h8pq)|仅旧嵌套版本，核指定缓冲区的生成路径。根版本 14.0.1 未命中。|
|katex P0.16.47|[1](https://github.com/advisories/GHSA-238p-pmpm-9mq7)|Mermaid 嵌套版，关注原型污染前提，根 0.18.7 未命中。|
|tar D7.5.22|[23](https://github.com/advisories/GHSA-25mm-r35j-6hgm)|构建解包链，核输入来源与隔离。Linux 接收端使用 Python。|
|vite D8.2.2|[6](https://github.com/advisories/GHSA-9jrq-w75r-8gcw)|开发服务器文件边界及编辑器调用，限制本地访问。|
|shell-quote D1.10.0|[1](https://github.com/advisories/GHSA-pqg4-j6r4-53mv)|concurrently 开发命令，核参数来源。|
|axios D1.18.1|[12](https://github.com/advisories/GHSA-m8m8-qj5v-23w3)|wait-on 开发探测，限定可信 URL。|
|follow-redirects D1.16.0|[3](https://github.com/advisories/GHSA-mrwp-f3q8-3g9p)|同上，防跨站携带凭据。|
|joi D18.2.9|[1](https://github.com/advisories/GHSA-4528-x5fx-h6hg)|wait-on 校验，核多地址选项。|
|undici D6.28.0|[8](https://github.com/advisories/GHSA-3wwx-pv8p-q78v)|node-gyp 间接，服务根 7.30.5 未命中该组。|
|brace-expansion D2.1.4、D5.0.9|[3](https://github.com/advisories/GHSA-qhr7-859c-m2p7)|构建模式复杂度，生产 2.1.7 未命中。|
|semver D6.3.1、D7.7.4、D5.7.2|[1](https://github.com/advisories/GHSA-rfgr-cjwv-66j6)|构建版本范围解析，生产 7.8.6 未命中。|
|postcss-selector-parser D6.1.4|[1](https://github.com/advisories/GHSA-rj75-hqrm-r3gf)|Tailwind 构建 CSS 输入复杂度。|
|source-map-js D1.2.1|[1](https://github.com/advisories/GHSA-68fv-2mgg-jv7q)|PostCSS 构建映射来源。|

共 29 个包名、130 条不同公告。锁中另有弃用标记，生产候选为 fstream 1.0.12、glob 7.2.3、inflight 1.0.6、lodash.isequal 4.5.0、node-domexception 1.0.0、rimraf 2.6.3，开发侧 boolean 3.2.0。先查父依赖替换路径。13 个顶层 overrides 中 fast-uri、hono、joi 及跟随根声明的 nodemailer 仍命中，不能当作已解决。CI Node 22.23.2 与 @types/node 20.19.39 的差异需单验类型及运行行为。建议按入口分批做最小修复、锁位置差异、离线制品及旧版回退，具体升级另批。

## 外部服务验收条件 · 均未调用

逐项另批，隔离租户和合成内容，预设额度、次数和停止条件。以下为已有测试范围及缺口，不代表真实服务已通过。

|服务与准备|已有证据 → 真实验收|副作用和清理|
|---|---|---|
|FCM，测试项目、服务账号文件、匹配客户端配置和设备令牌|android-push.test.ts 模拟失败、去重、解绑 → 单批核服务回执、设备到达、隐私与本地提醒去重|可能弹通知，取消任务、撤销绑定及临时权限|
|Android 实机，另批设备、APK 签名摘要和测试账号|JVM、接口合同 → 组件添加、换号、禁用、AlarmManager、断网、后台、锁屏、重启和时区|可能持久调度，仅清理测试设备内获批创建的项目|
|S3 SDK 对接 R2，测试桶、账号 ID、最小权限密钥、独立公开源|digest-v2 测试与摘要冲突逻辑 → 限前缀 Put/Head/Get、大小与摘要、隔离及删除，Local 和 Cloud 分验|公开、存储与流量费用，清合成对象和缓存，撤权|
|Agent SDK 0.3.119，专用账号与受限工具|ai-provider-workbuddy.test.ts 限制工具 → 实测中止、拒绝越权、无隐性写入|模型费用与上下文外发，限轮次、清会话撤权|
|WorkBuddy，独立 CodeBuddy API Key 与模型配额|合成流和错误分支 → 对账成功、截断、限额、断流及重试|防重复扣费，停重试、撤销测试 Key|
|SMTP，测试域、TLS、授权码与唯一获准受件人|email-service.test.ts 模拟 accepted/rejected → 地址解析先过，再单封核 Message-ID 及服务端回执，收件箱和垃圾箱另批|无法撤信，状态不明禁止重发，撤码并按授权清理|
|AI、天气、IMAP、CalDAV、OSS 各用独立测试配额、邮箱、日历、备份桶及离线密钥|服务合同与模拟覆盖不等 → 分验配额失败、只读取信、同步冲突、加密备份恢复|费用、邮件状态或远端写入，禁用计划、撤权，仅清测试副本|

## Wave 3 · 生产迁移 NO-GO

1. 按现行业务重建清单。chat.db 负责身份、记事、设备和回执，schedule.db 负责日程待办，reminder.db 负责周期和时区，activity.db 负责完成、日报和通知。界定单写者事务内的归属、周期投影、完成、通知意图和幂等回执，外部发送及文件另做可恢复对账。
2. 先裁决 C05 历史孤儿，保留未知记录。085ec6b 的合成回放不能证明当前 Linux 耐久性。目标盘上比较 sql.js、node:sqlite 与 better-sqlite3，候选 WAL + FULL，三档负载测 p95/p99、锁、WAL、内存与 ABI。
3. 旧 API 造数、停写排空、冷备、正迁、新 API 写入、在线备份、反迁、旧包重启读写。逐表核归属、计数、值、BigInt/BLOB/NULL/Unicode、凭据版本、附件与媒体摘要、CalDAV 及回执，不重放外发。仅允许既有 D06 三键物理 rowid 差异。
4. 注入断电、满盘、只读、IOERR、持锁崩溃和 checkpoint 中断，验证离机密钥恢复及切后新增写入保全。未达预定 RTO、RPO=0 或存在未解释差异时停写保全，拒绝切换，验证反迁后才回旧引擎。E4 全项、AGY 和所有者另批仍必需，旧引擎退出独立决定。
