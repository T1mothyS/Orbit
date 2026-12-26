# Orbit 设置模块 UI 设计规范

- Status: LIVING
- Scope: Orbit「设置」模块（`/settings/*`，涵盖账户与安全、通知与提醒、AI 与模型、日报、使用统计、知识库、同步与集成、数据与备份、高级）及对应的 `src/ui/` 共享组件。
- Authority: 语义 Token 以 [src/design/tokens.css](../src/design/tokens.css) 为准，共享组件以 [src/ui/](../src/ui/index.ts) 为准；通用布局与交互约束见 [UI 规范](UI-GUIDELINES.md)。

---

## 1. 视觉与色彩基调

对标 Linear / Vercel / macOS Settings 的克制风格，通过**轻明度差与 1px 细边框**建立层级，而不是靠大阴影和鲜艳色块。所有色值通过 `src/design/tokens.css` 语义变量在明暗双主题间自动映射，禁止在页面 CSS 中硬编码字面色值。

- **画布与容器**　目标色样和对比度统一见[主题配色与表面层级](UI-GUIDELINES.md#主题配色与表面层级)。设置画布对应 L0，分组卡对应 L1，代码块、输入与图标底对应 L2，菜单与面板对应 L3。沿用 `--orbit-settings-canvas`、`--orbit-settings-card`、`--orbit-settings-subtle`。保留 `1px solid var(--orbit-settings-border)`、`1px solid var(--orbit-settings-divider)` 行分隔线、`--orbit-settings-radius`（12px）和 `--orbit-settings-shadow` 极弱阴影。

- **文字层级**
  - 页面主标题（`h1`）：`20px`，`font-weight: 600`，`--orbit-text`
  - 分组小标题（卡片外部顶部）：`12px`，`font-weight: 500`，`--orbit-text-secondary`
  - 条目标题：`14px`，`font-weight: 500`，`--orbit-text`
  - 条目副标题 / 折叠后的说明正文：`12px`–`13px`，`--orbit-text-secondary`，行高 `1.6`–`1.65`
  - 等宽代码 / 环境变量 / 令牌 / 规则版本号：`12px`，`--orbit-font-code`，配合 `--orbit-settings-subtle` 浅底与细边框

- **强调色克制原则**
  - 主题蓝用于当前选中项、主操作、已开启的开关和焦点轮廓。单项轻操作使用 `Button variant="quiet" tone="brand"`，保留文字与交互反馈。
  - 侧边栏与移动端设置首页的未选中图标一律使用中性灰 `--orbit-settings-nav-icon`（浅色 `#6B7280` / 暗色 `#9CA3AF`），禁止整列图标全蓝。

---

## 2. 布局与信息架构

- **双栏结构（≥ 768px）**：左侧固定导航宽 `224px`（`768px`–`959px` 适度收缩至 `200px`），右侧主内容区限制最大阅读宽度 `--orbit-settings-max-width`（`820px`），避免宽屏下文字行过长。
- **移动端结构（< 768px）**：保留「设置分类首页 (`/settings`) → 独立子页 (`/settings/:category`)」两级结构与顶部居中/展开搜索，隐藏左侧导航栏。
- **区块头部 Header**：左侧放「标题 + 一句话说明 + 等宽版本号徽章（`<Badge mono>`，如有）」，右侧仅放必要操作。「全部展开 / 全部收起」与「复制全部规则」收进指南工具。选择和编辑控件遵循[设置概览与展开编辑](UI-GUIDELINES.md#设置概览与展开编辑)。
- **分组卡片（Grouped Cards）**：复用 `<Section layout="grouped">` / `<SettingsGroup>`。配置表单按功能域分组，每组 **2–5 项**，不同配置组间距 `24px`。分类首页沿用一张连续目录，保留副标题，不按表单条数拆分。其他间距见[卡片、间距与信息密度](UI-GUIDELINES.md#卡片间距与信息密度)。

---

## 3. 核心交互范式

编辑方式按[操作与编辑](UI-GUIDELINES.md#操作与编辑)选择。默认 A 就地编辑，关联字段或独立校验使用 B，空间受限或需专注时使用 C。遵守[返回与草稿保护](UI-GUIDELINES.md#返回与草稿保护)，保留 SettingsState 草稿边界、敏感字段离开卸载、即时偏好和已有专项确认。参考汇率与模型价格各自提交，恢复默认定价独立确认。

- 单步下载、刷新与危险动作使用整行 `SettingRow`。行内图标属于同一操作，忙碌时提供 `aria-busy` 并阻止重复点击。只读值右对齐，可用等宽字体。运行状态使用带文字的 `StatusIndicator`，分组共用说明放在卡外脚注。
- 通知主设置承载权限、类别和本地同步。Android 的测试、设备注册与观察记录位于「通知诊断」二级页。设置分类和返回指向「通知与提醒」，网页直达时说明所需客户端。
- 创建加密备份与恢复各自有独立弹层。手机使用底部 Sheet，桌面使用 Dialog。恢复先选文件，再输入密码检查；核对预览后选择恢复方式，替换还需二次确认。
- 日报令牌与知识库发布令牌统一用状态指示、等宽只读前缀和最近使用记录。生成或轮换后用 `CodeBlock` 显示一次性明文，离开当前分区即清空。轮换和撤销分别确认，撤销使用危险行。
- 荣耀日历先预览，再按该次预览确认同步。可执行同步时将确认作为主操作，保留独立刷新入口。逐项变更、周期来源映射和待处理项使用共享手风琴。自动同步依旧受服务端写入开关、已确认范围和手机核验约束。
- **长说明统一收进手风琴（`<Accordion>` / `<AccordionItem>`）**：
  - 禁止在条目标题旁挂孤立的 `?` 问号图标。
  - 整行可点击展开（默认折叠），使用语义 `<button aria-expanded aria-controls>` 触发；折叠态展示「柔和图标框 + 条目标题 + 一行简短摘要」，右侧放置「快捷图标操作 + 旋转箭头（Chevron，≤ 220ms，`prefers-reduced-motion` 下瞬切）」。
  - 展开态标题使用主题蓝，内层沿用父层背景，用细竖线和缩进展示分点说明、配置步骤、权限边界与 `<CodeBlock>` 等宽可复制代码块。
- **极简图标优先（`<CopyButton>`）**：
  - 复制、全部展开/收起等高频明确操作优先使用 `15px`–`16px` 线性图标 + `<Tooltip>` + `aria-label`，移动端保留 `44px` 触控热区。
  - 点击快捷复制按钮阻止事件冒泡（不触发手风琴展开/收起），复制成功后图标原地切换为语义绿勾选维持 `1.5s` 后自动恢复，并触发轻量 Toast 反馈。

---

## 4. 反模式（严格禁止）

- 禁止把所有配置项塞进同一张巨型卡片平铺。
- 禁止默认展开大段说明文字导致页面过长、找不到重点。
- 禁止把版本号等元数据用粗体正文混排在配置列表顶部（必须使用 `<Badge mono>` 置于头部）。
- 禁止在设置分类中为每个条目旁挂载孤立的 `?` 问号弹窗。
- 禁止在设置业务文件内手写原生 `<button>` / `<input>` 或字面颜色/圆角（必须通过 `src/ui/` 与 `src/design/tokens.css` 维护）。
