<p align="center">
  <strong>简体中文</strong> · <a href="README.en.md">English</a>
</p>

<img src="docs/assets/readme/orbit.svg" width="100%" alt="Orbit">

<p align="center">
  <strong>用一句话安排日程、记下想法，回顾这一周。</strong><br>
  A self-hosted workspace for plans, notes and daily check-ins.
</p>

<p align="center">
  <a href="https://github.com/T1mothyS/Orbit/actions/workflows/ci.yml"><img src="https://github.com/T1mothyS/Orbit/actions/workflows/ci.yml/badge.svg?branch=main" alt="main 分支 CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-087f79" alt="MIT License"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/Node.js-%E2%89%A522.13.0-397743?logo=nodedotjs&amp;logoColor=white" alt="Node.js ≥22.13.0"></a>
  <a href="android/README.md"><img src="https://img.shields.io/badge/Android-experimental-305da8?logo=android&amp;logoColor=white" alt="Android 试验版"></a>
</p>

<p align="center">
  <a href="docs/QUICK-START.md"><img src="docs/assets/readme/start.svg" alt="快速上手"></a>
  <a href="docs/USER-GUIDE.md"><img src="docs/assets/readme/guide.svg" alt="使用指南"></a>
  <a href="docs/DEVELOPMENT.md"><img src="docs/assets/readme/dev.svg" alt="本地开发"></a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/home-dark.webp">
  <img src="docs/assets/screenshots/home-light.webp" width="100%" alt="Orbit 首页显示今天的饮食打卡，底部可以直接输入消息。">
</picture>

## 从一句话到一周的安排

Orbit 是可以自己部署的个人时间管理工具。试着输入「周五下午三点去取眼镜」，核对 AI 拟好的日期和时间，确认后就能在周历里看到它。还没想好哪天去？先存成无日期待办，等有空再安排。

![Orbit 周历，按日期和时间展示一周的安排](docs/assets/screenshots/calendar-week.webp)

| 想做什么 | 在 Orbit 里怎么做 |
| --- | --- |
| 安排日程 | 用 `/schedule` 新建日程。AI 拟好的日程、待办和周期事务都由你确认后保存。 |
| 记下灵感 | 用 `/note` 直接保存想法，稍后从 AI 记事板继续聊。需要查找旧资料时，明确告诉 Orbit 检索知识库。 |
| 跟踪习惯 | 用标签、文字或照片记录饮食和日常习惯，按日期回看，或查看整月统计。 |
| 回顾一周 | 在个人活动报告里按周、月、年或自定义日期查看记录。想补读每日资讯，可以按来源翻阅日报。 |

## 随手记，随时查

浏览器和试验阶段的 [Android 客户端](android/README.md) 共用同一套在线界面。以下截图使用隔离环境中的演示数据。

<p align="center">
  <img src="docs/assets/screenshots/mobile-commands.webp" width="31%" alt="对话中的速记回执和工具入口">
  <img src="docs/assets/screenshots/mobile-checkin.webp" width="31%" alt="手机打卡列表与今天的记录入口">
  <img src="docs/assets/screenshots/mobile-notes.webp" width="31%" alt="AI 记事板里的多行生活记事">
</p>

## 本地运行

准备 Node.js 22.13.0 或更高版本和 npm。以下命令适用于 macOS 和 Linux，Windows 请看 [PowerShell 步骤](docs/DEVELOPMENT.md)。

```sh
git clone https://github.com/T1mothyS/Orbit.git
cd Orbit
npm ci
[ -f .env ] || cp .env.example .env
```

按[本地开发指南](docs/DEVELOPMENT.md)在 `.env` 中设置独立的随机 JWT 密钥和备份密钥、首次使用的邀请码及所需邮箱配置。启动开发服务后，打开 [localhost:5173](http://localhost:5173)。下面的命令会关闭后台任务。

```sh
APP_ENV=development BACKGROUND_JOBS_ENABLED=false npm run dev
```

[快速上手](docs/QUICK-START.md) · [使用指南](docs/USER-GUIDE.md) · [项目地图](PROJECT-MAP.md) · [文档索引](docs/README.md) · [更新日志](CHANGELOG.md)

## 开源协议

Orbit 采用 [MIT 许可证](LICENSE)。[字体](assets/fonts/README.md)和其他第三方资源保留各自的许可。
