# OPM Desktop

A desktop app for the [Pi](https://github.com/earendil-works/pi) coding agent on Windows, **built for local models**. Run a model on your own machine with Ollama, llama.cpp or LM Studio, pick a folder, type what you want done, and watch Pi work: streaming replies, tool calls, file diffs, approvals and undo, all in one window. With a local model, your code and prompts stay on your computer; Pi only goes online when you allow a web search or page fetch.

The app is tuned for what local models are like: it keeps tool output short and compacts the conversation early so a smaller context window goes further, shows how full the context is at a glance, and skips settings that only matter to cloud models. Cloud providers that Pi supports still work if you want them.

> **Beta.** OPM Desktop is at 0.x while it gets real-world use. Version 1.0 will come once it has had feedback from users and has no known functional bugs. Please [report anything that breaks](https://github.com/FROZENPOP/opm-desktop/issues).

It is built to be bent to your taste. Everything Pi can be taught (instructions, prompt templates, skills, extensions, models) shows up in the app, and the app itself is a small, readable Electron + React codebase you are invited to fork and reshape. See [Make it yours](docs/customizing.md).

## Download

**[Download OPM Desktop for Windows](https://github.com/FROZENPOP/opm-desktop/releases/latest/download/OPM-Desktop-Setup.exe)** (about 106 MB). All versions and release notes are on the [Releases page](https://github.com/FROZENPOP/opm-desktop/releases).

1. **Install Pi** 1.8 or newer. In PowerShell: `powershell -c "irm https://pi.dev/install.ps1 | iex"`.
2. **Set up a local model.** Install [Ollama](https://ollama.com/download), [llama.cpp](https://github.com/ggml-org/llama.cpp/releases) or [LM Studio](https://lmstudio.ai), download a model, and add it to `%USERPROFILE%\.pi\agent\models.json`. Check it with `pi --list-models`. The [setup guide](docs/setup.md#2-set-up-a-local-model) has step-by-step instructions and a ready-to-copy `models.json` for each one.
3. **Install OPM Desktop.** Run `OPM-Desktop-Setup.exe`. It installs for your user only, with no admin prompt, and adds Start menu and desktop shortcuts. It isn't code-signed yet, so Windows SmartScreen may warn: click **More info**, then **Run anyway**.
4. **Start your model server** (open Ollama, or start `llama-server` or LM Studio). Then open OPM Desktop, choose a folder, pick your model from the menu, and type a message.

Closing the window keeps the app in the system tray so Pi can keep working; right-click the tray icon and choose **Quit OPM Desktop** to end it. Uninstall from Settings → Apps → Installed apps; your sessions and settings are kept.

## What it does

- **Sessions by folder.** Every conversation belongs to a folder; the sidebar groups them, collapses folders, searches them (Ctrl+K), renames them (click the title, double-click a row, or `/rename`).
- **Slash commands with autocomplete.** Type `/` for the app's commands (`/compact`, `/fork`, `/clone`, `/tree`, `/export`, `/copy`, `/reload`, `/theme`, `/help` and more) and every command Pi offers: your prompt templates, skills and extension commands.
- **Permissions you control.** Read-only, Ask, Auto-accept edits or Full access, with approval cards that show the exact command or path before anything runs.
- **Changes and undo.** Every edit shows as a diff in the right pane; Undo last run puts the files back.
- **Context at a glance.** The right pane shows how full the model's context is, the environment Pi runs in, and live activity, including a todo list for multi-step tasks.
- **Built-in Pi extensions:** permissions, read-only helper agents (one at a time, in a chain, or up to four at once), web search and fetch, context trimming for small context windows, todos and undo.
- **Instructions** that apply everywhere, edited in Settings (like an `AGENTS.md` for all your folders).
- Voice input, image and file attachments, light and dark themes, keyboard shortcuts for everything (`/help` lists them).

## Docs

| | |
|---|---|
| [Setup and guide](docs/setup.md) | Installing Pi, choosing a model, a tour of the app, troubleshooting |
| [Make it yours](docs/customizing.md) | Instructions, prompt templates, skills, extensions, models, themes, and changing the app itself |
| [Contributing](CONTRIBUTING.md) | Building from source, the rules, and how to send a change |
| [ARCHITECTURE.md](ARCHITECTURE.md) | The design contract: how the app is put together and why |

## Building from source

Windows with Node 22.19+ and Pi on PATH:

```powershell
git clone https://github.com/FROZENPOP/opm-desktop.git
cd opm-desktop
npm ci
npm run dev
```

`npm run dist` builds the installer into `dist/OPM-Desktop-Setup.exe`. [CONTRIBUTING.md](CONTRIBUTING.md) lists every script and how the tests work.

## License

[MIT](LICENSE). OPM Desktop is an independent project and is not affiliated with Pi's authors.
