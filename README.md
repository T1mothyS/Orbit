<p align="center">
  <img src="public/orbit-logo.png" width="80" height="80" alt="Orbit 标志">
</p>

<h1 align="center">Orbit</h1>

<p align="center">以对话为入口的个人生活与时间管理空间，让日程、提醒、打卡、记事和每日信息回到自己的轨道。</p>

<div align="center">

[快速上手](docs/QUICK-START.md) · [使用指南](docs/USER-GUIDE.md) · [更新日志](CHANGELOG.md)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/home-dark.webp">
  <img src="docs/assets/screenshots/home-light.webp" alt="Orbit 桌面首页。问候下方显示饮食打卡卡片，底部为对话输入舱和导航。">
</picture>

## 从一句话开始

问问 Orbit 今天有什么安排，或用 `/schedule` 新建日程、`/note` 随手记下一个想法。结果留在对话里，可以继续查看、编辑或前往相应页面。AI 拟好的日程和待办由你确认后保存。

## 安排日常，回看自己的节奏

![Orbit 桌面周历，展示分时排布的日程](docs/assets/screenshots/calendar-week.webp)

- **日程与周期提醒**支持定时事项、无固定日期的待办和重复事务。完成后可登记时间、备注与证明。
- **生活打卡**可以用预置标签、自定义文字和照片记录饮食、用药或日常习惯，之后按历史日期和月度统计回看。
- **AI 记事板与知识库**收纳随手记下的图文、可搜索的知识条目，以及经预览确认保存的经历。
- **日报与个人活动报告**分别保留每日信息和个人事项记录，可按来源查阅日报，或按周、月、年和自定义范围回顾活动。

<p align="center">
  <img src="docs/assets/screenshots/mobile-commands.webp" width="30%" alt="手机首页对话中，速记保存回执和工具中心入口">
  <img src="docs/assets/screenshots/mobile-checkin.webp" width="30%" alt="手机打卡列表与今天的记录入口">
  <img src="docs/assets/screenshots/mobile-notes.webp" width="30%" alt="手机 AI 记事板里的多行生活记事">
</p>

这些画面来自隔离运行的 Orbit，使用中文演示数据。查看原图：[深色首页](docs/assets/screenshots/home-dark.webp) · [手机指令](docs/assets/screenshots/mobile-commands.webp) · [生活打卡](docs/assets/screenshots/mobile-checkin.webp) · [AI 记事板](docs/assets/screenshots/mobile-notes.webp)

## 在桌面和手机上使用

浏览器、Electron 桌面端与试验阶段的 Android 在线壳共用同一界面。Orbit 的设计系统统一了明暗主题、日期和时间选择、表单反馈、键盘焦点与窄屏布局。Android 的安装与原生能力见[Android 指南](android/README.md)。

## 本地开发与文档入口

[本地开发](docs/DEVELOPMENT.md)提供 macOS、Linux 和 Windows 的启动与验证步骤。[项目地图](PROJECT-MAP.md)和[文档索引](docs/README.md)可按任务找到源码、领域合同和发布流程。

项目在 [package.json](package.json) 中声明 MIT 许可。字体和其他第三方资源沿用各自附带的许可。 [字体许可说明](assets/fonts/README.md)
