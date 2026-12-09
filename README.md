# OPM Desktop

A desktop app for the [Pi](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) coding agent: pick a folder, type a prompt, and watch the answer from `pi --mode rpc` stream in. Electron + React + TypeScript. The design contract is [ARCHITECTURE.md](ARCHITECTURE.md).

## Download

**[Download OPM Desktop for Windows](https://github.com/FROZENPOP/opm-desktop/releases/latest/download/OPM-Desktop-Setup.exe)** (about 106 MB), or see all builds on the [Releases page](https://github.com/FROZENPOP/opm-desktop/releases/latest).

1. Run `OPM-Desktop-Setup.exe`. It installs for your user only (no admin prompt) and adds Start menu and desktop shortcuts.
2. The installer isn't code-signed, so Windows SmartScreen may warn: click **More info**, then **Run anyway**.
3. The app needs [Pi](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) 1.8+ installed and configured, with `pi` on PATH (check with `pi --version`). Pi's own settings pick the model.
4. Closing the window keeps OPM Desktop running in the system tray (the ^ arrow at the bottom right of the taskbar). Click the tray icon to bring it back; right-click it and choose **Quit OPM Desktop** to end it.

Uninstall from Settings → Apps → Installed apps → OPM Desktop. Your settings and sessions are kept.

## Building from source

### Prerequisites

- Windows, Node 22
- Pi 1.8+ installed and configured, with `pi` on PATH (`pi --version`)

### Scripts

| Script | What it does |
|---|---|
| `npm run dev` | Start the app with hot reload |
| `npm run build` | Build main, preload and renderer into `out/` |
| `npm run typecheck` | `tsc` over every tsconfig |
| `npm run lint` | ESLint, no warnings allowed |
| `npm test` | Unit tests (vitest) |
| `npm run test:e2e` | Build, then the Playwright smoke test against the fake Pi |
| `npm run dist` | Build the installer into `dist/OPM-Desktop-Setup.exe` |

## Using a different Pi

Set `OPM_PI_BIN` to the command to run instead of `pi` (it runs through the shell, followed by `--mode rpc`), so a script works:

```powershell
$env:OPM_PI_BIN = "node test/fake-pi/fake-pi.mjs"; npm run dev
```

`test/fake-pi/fake-pi.mjs` speaks the RPC protocol with canned output (no model needed). Its scenarios are in `SCENARIOS` at the top of the file; start a prompt with `slow:` for a long stream.

## Running without a window

`OPM_HEADLESS=1` creates the window hidden and never shows or focuses it. The e2e tests always set it; set it for any automated or agent run of the app (`$env:OPM_HEADLESS = "1"; npm run dev`) and read the console instead.
