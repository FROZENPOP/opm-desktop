# Setup and guide

For Windows, and for Macs with Apple Silicon (M1 or newer) and macOS 13 or later. Shortcuts are written the Windows way: on a Mac, press Cmd for Ctrl and Option for Alt.

## 1. Install Pi

OPM Desktop is a window onto [Pi](https://github.com/earendil-works/pi), so Pi does the actual work and needs to be installed first (version 1.8 or newer).

**Windows**, in PowerShell:

```powershell
powershell -c "irm https://pi.dev/install.ps1 | iex"
```

**Mac**, in Terminal:

```sh
curl -fsSL https://pi.dev/install.sh | sh
```

Pi needs Node.js 22.19 or newer, and both installers can install it for you if it's missing. On a Mac you can also install it yourself first, with `brew install node` or from [nodejs.org](https://nodejs.org/en/download).

Or, on either system, install Pi with npm: `npm install -g --ignore-scripts @earendil-works/pi-coding-agent`.

Check it with `pi --version`. If `pi` isn't found, open a new terminal and try again. The app needs to find `pi` too: on a Mac it looks where a new Terminal window looks.

## 2. Set up a local model

OPM Desktop is built for models that run on your own computer: free, private, and offline. The app doesn't find model servers by itself. It shows whatever Pi lists, and Pi reads them from one file:

```
%USERPROFILE%\.pi\agent\models.json      (Windows)
~/.pi/agent/models.json                   (Mac)
```

On a Mac, `mkdir -p ~/.pi/agent && touch ~/.pi/agent/models.json && open -e ~/.pi/agent/models.json` creates the file if needed and opens it in TextEdit. Finder hides the `.pi` folder; Cmd+Shift+G in Finder goes to it.

Set up one of the servers below, add it to that file, then check it in step 2d. If the file already exists, add your server as another entry under `"providers"` rather than replacing what's there.

### 2a. Ollama (easiest)

1. Install [Ollama](https://ollama.com/download) and open it once. It sits in the system tray (the menu bar on a Mac), and the model server runs only while it does.
2. Download a model. In PowerShell or Terminal:

   ```sh
   ollama pull qwen2.5-coder:7b
   ```

   Choose one that fits your graphics card's memory or, on a Mac, comfortably within the Mac's own memory, which the model shares with everything else. Models tuned for coding, such as Qwen Coder, work well with Pi's tools.
3. Give Ollama a bigger context window. Its default is too small for an agent that reads files. In Ollama's settings, set **Context length** to 32K or more. Or set the `OLLAMA_CONTEXT_LENGTH` environment variable, for example to `32768`, then restart Ollama. On a Mac that is `launchctl setenv OLLAMA_CONTEXT_LENGTH 32768`, which lasts until you restart the Mac; the setting in the app stays.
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

1. On Windows, download a build from [llama.cpp releases](https://github.com/ggml-org/llama.cpp/releases): the CUDA one for NVIDIA cards, the Vulkan one for other cards. On a Mac, run `brew install llama.cpp`. Then download a `.gguf` model.
2. Start the server. `--jinja` is needed for tool calls, and `-c` sets the context size:

   ```powershell
   llama-server -m C:\models\qwen2.5-coder-7b-q4_k_m.gguf -c 32768 --jinja --alias qwen-coder --port 8080
   ```

   On a Mac the command is the same, with a path such as `~/models/qwen2.5-coder-7b-q4_k_m.gguf`. Leave that window open: the model answers only while it runs.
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

```sh
pi --list-models
```

Your model should be listed. If it is, it will appear in the app's model menu. If it isn't, check `models.json` for a missing comma or quote.

### Several servers, or a cloud provider

One `models.json` can list Ollama, llama.cpp and LM Studio side by side. Give each its own key under `"providers"`.

Cloud models work too, though the app is built around local ones. Run `pi` once in a terminal and use `/login`, or set the provider's API key as Pi's docs describe. Pi's [models documentation](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/models.md) covers every provider and option.

## 3. Install the app

**Windows.** Run [`OPM-Desktop-Setup.exe`](https://github.com/FROZENPOP/opm-desktop/releases/latest/download/OPM-Desktop-Setup.exe). It isn't code-signed yet, so SmartScreen may warn: **More info**, then **Run anyway**.

**Mac.** Open [`OPM-Desktop-mac-arm64.dmg`](https://github.com/FROZENPOP/opm-desktop/releases/latest/download/OPM-Desktop-mac-arm64.dmg) and drag **OPM Desktop** onto **Applications**. Apple hasn't notarized the app, so macOS refuses to open it the first time:

1. Open OPM Desktop from Applications. When macOS warns you, close the warning without moving the app to the Trash.
2. Open **System Settings → Privacy & Security** and scroll down to the message about OPM Desktop.
3. Click **Open Anyway**, then confirm.

After that it opens normally. A newer version you download later may need the same steps again.

## 4. First run

Open OPM Desktop and choose a folder: Pi works inside it, reading and (with your permission) editing its files. From then on the app opens straight into your last folder with Pi already started, so you can pick a model before your first message.

On a Mac, macOS asks whether OPM Desktop may use your Desktop, Documents or Downloads folder the first time Pi works in one of them. Allow it, or Pi can't read the files there.

## 5. Voice input (optional)

The microphone button turns speech into text on your own computer with [whisper.cpp](https://github.com/ggml-org/whisper.cpp), which the app doesn't include. It needs the program and one model file, [`ggml-base.en.bin`](https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin) (about 148 MB, English).

**Mac.** In Terminal:

```sh
brew install whisper.cpp
mkdir -p ~/Library/Application\ Support/opm-desktop/whisper/models
curl -L -o ~/Library/Application\ Support/opm-desktop/whisper/models/ggml-base.en.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin
```

**Windows.** Download `whisper-bin-x64.zip` from a [whisper.cpp release](https://github.com/ggml-org/whisper.cpp/releases) that has one, and put what is in its `Release` folder (`whisper-cli.exe` and the `.dll` files) in `%LOCALAPPDATA%\opm-desktop\whisper`. Put the model file in `%LOCALAPPDATA%\opm-desktop\whisper\models`.

Click the microphone to start and again to stop, or hold Ctrl+Space (Option+Space on a Mac) while you speak. The first time, a Mac asks whether OPM Desktop may use the microphone; you can change the answer in System Settings → Privacy & Security → Microphone.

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

An approval card shows the whole command or path before you allow it. `.git` and `.pi` folders and network paths are always asked about below Full access. So is a search while an edit from the same step is unfinished, and an edit while a search is.

**Slash commands.** Type `/` at the start of a message. The list filters as you type; arrows move, Tab or Enter fills it in, Esc closes it. `/help` shows every command, and the keyboard shortcuts. The app's own commands:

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

**The sidebar.** Sessions grouped by folder; click a folder name to collapse it. Ctrl+K (Cmd+K on a Mac) searches your sessions. A row's menu renames or deletes it; double-click a row to rename it.

**The right pane** (Ctrl+J, Cmd+J on a Mac). Collapsible sections: **Changes** (diffs of what Pi edited, with Undo last run), **Context** (how full the model's context is, compaction), **Environment** (folder, git, model, extensions, commands), **Activity** (what's running, and Pi's todo list).

**Shortcuts.** `/help` lists most of these; hold to talk is only here and in the microphone button's tooltip.

| | Windows | Mac |
|---|---|---|
| New session | Ctrl+N | Cmd+N |
| Search sessions | Ctrl+K | Cmd+K |
| Find in the conversation | Ctrl+F | Cmd+F |
| Show or hide the sidebar | Ctrl+B | Cmd+B |
| Show or hide the right pane | Ctrl+J | Cmd+J |
| Settings | Ctrl+, | Cmd+, |
| Zoom in, out, reset | Ctrl+=, Ctrl+-, Ctrl+0 | Cmd+=, Cmd+-, Cmd+0 |
| Queue a follow-up while Pi works | Alt+Enter | Option+Enter |
| Hold to talk | Ctrl+Space | Option+Space |

**The tray, or the menu bar on a Mac.** Closing the window hides it; Pi keeps working and you get a notification when a run finishes. On Windows, click the tray icon to come back, and right-click → **Quit OPM Desktop** to end everything. On a Mac, click the Dock icon to come back, or the menu bar icon → **Open OPM Desktop**; Cmd+Q, or **Quit OPM Desktop** in that menu, ends everything.

## Uninstalling

- **Windows:** Settings → Apps → Installed apps → OPM Desktop → Uninstall.
- **Mac:** quit the app, then drag OPM Desktop from Applications to the Trash.

Both keep your data. Sessions, instructions and `models.json` belong to Pi and are in its `.pi/agent` folder. The app's own settings are in `%APPDATA%\opm-desktop` on Windows and `~/Library/Application Support/opm-desktop` on a Mac; delete that folder to remove them. The voice files are in the `whisper` folder: inside that same folder on a Mac, and in `%LOCALAPPDATA%\opm-desktop` on Windows.

## Troubleshooting

- **Pi won't start.** Run `pi --version` in a new terminal. If it works there but not in the app, the app hasn't seen the updated PATH: on Windows, sign out and in again; on a Mac, quit the app (Cmd+Q) and open it again.
- **The model isn't in the menu.** Run `pi --list-models`. If it isn't there, `models.json` has a mistake or is in the wrong folder. After fixing it, use `/reload` in the app.
- **The model never answers.** The model server isn't running. For Ollama, open the Ollama app (`ollama ps` checks it). For llama.cpp or LM Studio, start the server again. The Environment section shows the address the session uses.
- **The model forgets files or stops partway through.** The context window is too small. Raise the server's context length (step 2a.3, `-c`, or LM Studio's load settings) and `contextWindow` to match.
- **SmartScreen blocks the installer (Windows).** The installer isn't signed yet: More info → Run anyway.
- **macOS won't open the app.** It isn't notarized: System Settings → Privacy & Security → **Open Anyway** ([the steps](#3-install-the-app)). The button is there only after you have tried to open the app.
- **Something else.** The Environment section shows the Pi version, model and folder; include them in an [issue](https://github.com/FROZENPOP/opm-desktop/issues).
