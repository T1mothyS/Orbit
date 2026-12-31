<p align="center">
  <a href="README.md">简体中文</a> · <strong>English</strong>
</p>

<img src="docs/assets/readme/orbit.svg" width="100%" alt="Orbit">

<p align="center">
  <strong>A self-hosted workspace for plans, notes and daily check-ins.</strong><br>
  用一句话安排日程、记下想法，回顾这一周。
</p>

<p align="center">
  <a href="https://github.com/T1mothyS/Orbit/actions/workflows/ci.yml"><img src="https://github.com/T1mothyS/Orbit/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI on main"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-087f79" alt="MIT License"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/Node.js-%E2%89%A522.13.0-397743?logo=nodedotjs&amp;logoColor=white" alt="Node.js ≥22.13.0"></a>
  <a href="android/README.md"><img src="https://img.shields.io/badge/Android-experimental-305da8?logo=android&amp;logoColor=white" alt="Experimental Android client"></a>
</p>

<p align="center">
  <a href="docs/QUICK-START.md"><img src="docs/assets/readme/start.svg" alt="Quick start (Chinese)"></a>
  <a href="docs/USER-GUIDE.md"><img src="docs/assets/readme/guide.svg" alt="User guide (Chinese)"></a>
  <a href="docs/DEVELOPMENT.md"><img src="docs/assets/readme/dev.svg" alt="Development (Chinese)"></a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/home-dark.webp">
  <img src="docs/assets/screenshots/home-light.webp" width="100%" alt="Orbit home with a meal check-in and a chat box.">
</picture>

## From a message to your weekly calendar

Type “Pick up my glasses on Friday at 3 pm.” Review the date and time Orbit suggests, then confirm to add the event to your calendar. Still figuring out when to go? Save it as an undated task and schedule it later.

![Orbit weekly calendar with events arranged by day and time](docs/assets/screenshots/calendar-week.webp)

| Goal | How it works |
| --- | --- |
| Plan your day | Start with `/schedule`. You confirm AI drafts before Orbit saves events, tasks or recurring reminders. |
| Capture an idea | Save a note immediately with `/note` and pick up the conversation later from the notes board. Ask Orbit explicitly to search your knowledge base when you need a reference. |
| Track a habit | Log meals and routines with tags, text or photos. Revisit a day or check your monthly totals. |
| Review your week | Browse personal activity by week, month, year or a custom date range. For news, browse daily digests by source. |

## On your phone

The browser and the experimental [Android client](android/README.md) share the same online interface. Screenshots show Chinese demo data from an isolated environment.

<p align="center">
  <img src="docs/assets/screenshots/mobile-commands.webp" width="31%" alt="Chat showing a saved note and tool shortcuts">
  <img src="docs/assets/screenshots/mobile-checkin.webp" width="31%" alt="Daily check-in list">
  <img src="docs/assets/screenshots/mobile-notes.webp" width="31%" alt="Personal notes on the AI notes board">
</p>

## Run locally

Install Node.js 22.13.0 or later and npm. On macOS or Linux, run the following commands. For Windows, see the [PowerShell instructions](docs/DEVELOPMENT.md).

```sh
git clone https://github.com/T1mothyS/Orbit.git
cd Orbit
npm ci
[ -f .env ] || cp .env.example .env
```

Follow the [development guide](docs/DEVELOPMENT.md) to configure separate random JWT and backup secrets, an initial invitation code and any required email settings in `.env`. Start the app with background jobs disabled, then open [localhost:5173](http://localhost:5173).

```sh
APP_ENV=development BACKGROUND_JOBS_ENABLED=false npm run dev
```

Further reading in Chinese · [Quick start](docs/QUICK-START.md) · [User guide](docs/USER-GUIDE.md) · [Project map](PROJECT-MAP.md) · [Documentation](docs/README.md) · [Changelog](CHANGELOG.md)

## License

Orbit is available under the [MIT License](LICENSE). [Fonts](assets/fonts/README.md) and other third-party assets retain their respective licenses.
