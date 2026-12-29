# Orbital PC Studio (v10.0.0)

Desktop automation and isolated multi-context browser studio for Windows (`Electron` + `Playwright`).

## Features
- **True Per-Tab Isolation:** Every tab launches its own Chromium `BrowserContext` with separate Exit IP, cookies, storage, IndexedDB, cache, User-Agent, hardware preset (`35` Android/Tablet/Desktop presets), timezone, and locale — and completely destroys context data on close/cycle.
- **Multi-Section Proxy Engine:** `My Rotating`, `My Fixed / Sticky`, `Free Proxy` (server sync from `freeproxy-api.php`), `Other IP` folders, Bulk Add (paste + `.txt`), HTTP/HTTPS/SOCKS5 tunnel testing, Mix + Failover routing, and 24h per-website IP cooldown.
- **Workflows & Modes:** `Ads wala` (26 steps), `Direct Link` (20 steps), `Normal Website` (16 steps), `Slow Read 90s` (Back / No Back), Custom Steps, Custom JS, Slow Stop-and-Read scrolling, and Overlay/Gate handling.
- **Organic Traffic Pre-Entry:** Search (Google, DuckDuckGo, Bing, Brave with bot-check fallback), Social, and Direct mix before target load.
- **Full-Parity Scheduler & Telemetry:** Save any automation configuration as a recurring schedule and inspect run history reports.

## Windows Setup
- Double-click **`START_ORBITAL.bat`** to run directly with Node.js, or **`BUILD_EXE.bat`** to compile `dist/Orbital-Setup-10.0.0.exe`.
- GitHub Actions workflow (`.github/workflows/build-win.yml`) automatically tests and builds Windows NSIS + Portable `.exe` artifacts and Releases.
