# Setup and guide

## 1. Install Pi

OPM Desktop is a window onto [Pi](https://github.com/earendil-works/pi), so Pi does the actual work and needs to be installed first (version 1.8 or newer). In PowerShell:

```powershell
powershell -c "irm https://pi.dev/install.ps1 | iex"
```

Or with npm (Node 22.19+): `npm install -g --ignore-scripts @earendil-works/pi-coding-agent`.

Check it with `pi --version`. If that says `pi` isn't recognised, open a new terminal; the app needs `pi` on PATH too.

## 2. Set up a local model

OPM Desktop is built for models that run on your own computer: free, private, and offline. The app doesn't find model servers by itself. It shows whatever Pi lists, and Pi reads them from one file:

```
%USERPROFILE%\.pi\agent\models.json
```

Set up one of the servers below, add it to that file, then check it in step 2d. If the file already exists, add your server as another entry under `"providers"` rather than replacing what's there.

### 2a. Ollama (easiest)

1. Install [Ollama](https://ollama.com/download) and open it once. It sits in the system tray, and the model server runs only while it does.
2. Download a model. In PowerShell:

   ```powershell
   ollama pull qwen2.5-coder:7b
   ```

   Choose one that fits your graphics card's memory. Models tuned for coding, such as Qwen Coder, work well with Pi's tools.
3. Give Ollama a bigger context window. Its default is too small for an agent that reads files. In Ollama's settings, set **Context length** to 32K or more. Or set the `OLLAMA_CONTEXT_LENGTH` environment variable, for example to `32768`, then restart Ollama.
4. Add it to `models.json`. Put the context length from step 3 in `contextWindow`:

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

   Each model you pull gets its own line in `"models"`. Its `id` is the name `ollama list` shows.

### 2b. llama.cpp

1. Download a build from [llama.cpp releases](https://github.com/ggml-org/llama.cpp/releases): the CUDA one for NVIDIA cards, the Vulkan one for other cards. Then download a `.gguf` model.
2. Start the server. `--jinja` is needed for tool calls, and `-c` sets the context size:

   ```powershell
   llama-server -m C:\models\qwen2.5-coder-7b-q4_k_m.gguf -c 32768 --jinja --alias qwen-coder --port 8080
   ```

   Leave that window open: the model answers only while it runs.
3. Add it to `models.json`. `id` is the name given to `--alias`:

   ```json
   {
     "providers": {
       "llamacpp": {
         "baseUrl": "http://localhost:8080/v1",
         "api": "openai-completions",
         "apiKey": "none",
         "models": [{ "id": "qwen-coder", "contextWindow": 32768, "maxTokens": 4096 }]
       }
     }
   }
   ```

### 2c. LM Studio

1. In [LM Studio](https://lmstudio.ai), download a model and load it with a context length of 32K or more.
2. In the **Developer** tab, start the server (port 1234 by default).
3. Add it to `models.json`, with the model's identifier as LM Studio shows it:

   ```json
   {
     "providers": {
       "lmstudio": {
         "baseUrl": "http://localhost:1234/v1",
         "api": "openai-completions",
         "apiKey": "lm-studio",
         "models": [{ "id": "qwen2.5-coder-7b-instruct", "contextWindow": 32768, "maxTokens": 4096 }]
       }
     }
   }
   ```

vLLM and other OpenAI-compatible servers are set up the same way: their `/v1` address goes in `baseUrl`.

### 2d. Check it

```powershell
pi --list-models
```

Your model should be listed. If it is, it will appear in the app's model menu. If it isn't, check `models.json` for a missing comma or quote.

### Several servers, or a cloud provider

One `models.json` can list Ollama, llama.cpp and LM Studio side by side. Give each its own key under `"providers"`.

Cloud models work too, though the app is built around local ones. Run `pi` once in a terminal and use `/login`, or set the provider's API key as Pi's docs describe. Pi's [models documentation](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/models.md) covers every provider and option.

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
- **The model isn't in the menu.** Run `pi --list-models`. If it isn't there, `models.json` has a mistake or is in the wrong folder. After fixing it, use `/reload` in the app.
- **The model never answers.** The model server isn't running. For Ollama, open the Ollama app (`ollama ps` checks it). For llama.cpp or LM Studio, start the server again. The Environment section shows the address the session uses.
- **The model forgets files or stops partway through.** The context window is too small. Raise the server's context length (step 2a.3, `-c`, or LM Studio's load settings) and `contextWindow` to match.
- **SmartScreen blocks the installer.** The installer isn't signed yet: More info → Run anyway.
- **Something else.** The Environment section shows the Pi version, model and folder; include them in an [issue](https://github.com/FROZENPOP/opm-desktop/issues).
