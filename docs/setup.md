# Setup and guide

## 1. Install Pi

OPM Desktop is a window onto [Pi](https://github.com/earendil-works/pi), so Pi does the actual work and needs to be installed first (version 1.8 or newer). In PowerShell:

```powershell
powershell -c "irm https://pi.dev/install.ps1 | iex"
```

Or with npm (Node 22.19+): `npm install -g --ignore-scripts @earendil-works/pi-coding-agent`.

Check it with `pi --version`. If that says `pi` isn't recognised, open a new terminal; the app needs `pi` on PATH too.

## 2. Choose a model

OPM Desktop is built for models that run on your own machine: free, private, and working offline. Pi's own configuration lists the models, and the app shows whatever Pi offers.

**A local model with Ollama (recommended).** Install [Ollama](https://ollama.com), pull a model (for example `ollama pull qwen2.5-coder:7b`), then tell Pi about it in `%USERPROFILE%\.pi\agent\models.json`:

```json
{
  "providers": {
    "ollama": {
      "baseUrl": "http://localhost:11434/v1",
      "api": "openai-completions",
      "apiKey": "ollama",
      "models": [{ "id": "qwen2.5-coder:7b", "contextWindow": 32768, "maxTokens": 4096 }]
    }
  }
}
```

Ollama has to be running for the model to answer (its tray app starts it).

Pick a model that fits your GPU's memory; coding-tuned models (Qwen Coder, for example) work well with Pi's tools. A context window of 32K tokens or more gives the agent room to read files; set `contextWindow` to what you run the model with. llama.cpp, LM Studio and vLLM work the same way through their OpenAI-compatible endpoints.

**A cloud provider (optional).** The app is designed around local models, but cloud ones work too: run `pi` once in a terminal and use `/login` (or set the provider's API key as Pi's docs describe). Pi's [models documentation](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/models.md) covers every provider and option.

## 3. First run

Open OPM Desktop and choose a folder: Pi works inside it, reading and (with your permission) editing its files. From then on the app opens straight into your last folder with Pi already started, so you can pick a model before your first message.

## A tour

**The message box.** Enter sends; Shift+Enter adds a line. While Pi is working, Enter steers it (your message arrives between its steps) and Alt+Enter queues a follow-up for when it finishes. Esc stops the run. Attach files or images with the paperclip or by pasting; the microphone does voice input.

**The chips under the box.** The shield is the permission level; the chip on the right picks the model (star favourites, More models searches everything Pi offers); the folder chip on a new session moves it to another folder.

**Permission levels.**

| Level | Reading files | Web | Editing inside the folder | Everything else (commands, files outside) |
|---|---|---|---|---|
| Read-only | runs | asks | blocked | blocked |
| Ask | runs | asks | asks | asks |
| Auto-accept edits | runs | asks | runs | asks |
| Full access | runs | runs | runs | runs |

An approval card shows the whole command or path before you allow it. `.git` and `.pi` folders and network paths are always asked about below Full access.

**Slash commands.** Type `/` at the start of a message. The list filters as you type; arrows move, Tab or Enter fills it in, Esc closes it. `/help` shows every command and shortcut. The app's own commands:

| Command | What it does |
|---|---|
| `/rename <name>`, `/name` | Rename the session |
| `/compact [instructions]` | Summarise the conversation to free up context |
| `/fork` | Continue from an earlier message in a new session (the original is kept) |
| `/clone` | Continue in a copy of this session |
| `/tree` | See the conversation's branches and fork from any message |
| `/export` | Save the conversation as an HTML file |
| `/copy` | Copy Pi's last reply |
| `/new`, `/clear` | New session in this folder |
| `/model` | Open the model menu |
| `/resume` | Search your sessions |
| `/session` | Show context use and environment |
| `/settings`, `/instructions` | Open Settings (or straight to Instructions) |
| `/theme system\|light\|dark` | Switch the theme |
| `/reload` | Restart Pi for this session so new instructions, extensions and skills load |
| `/permissions <level>` | Set the permission level |
| `/undo` | Put back the files the last run changed |
| `/help`, `/hotkeys` | Commands and shortcuts |
| `/quit`, `/exit` | Quit the app |

**The sidebar.** Sessions grouped by folder; click a folder name to collapse it. Ctrl+K searches your sessions. A row's menu renames or deletes it; double-click a row to rename it.

**The right pane** (Ctrl+J). Collapsible sections: **Changes** (diffs of what Pi edited, with Undo last run), **Context** (how full the model's context is, compaction), **Environment** (folder, git, model, extensions, commands), **Activity** (what's running, and Pi's todo list).

**Shortcuts.** Ctrl+N new session, Ctrl+K search, Ctrl+B sidebar, Ctrl+J right pane, Ctrl+, settings.

**The tray.** Closing the window hides it; Pi keeps working and you get a notification when a run finishes. Click the tray icon to come back, right-click → Quit to end everything.

## Troubleshooting

- **Pi won't start.** Run `pi --version` in a new terminal. If it works there but not in the app, sign out and in again so the app sees the updated PATH.
- **The model never answers.** For Ollama, check it's running (`ollama ps`, or open the Ollama app). The Environment section shows the endpoint the session uses.
- **SmartScreen blocks the installer.** The installer isn't signed yet: More info → Run anyway.
- **Something else.** The Environment section shows the Pi version, model and folder; include them in an [issue](https://github.com/FROZENPOP/opm-desktop/issues).
