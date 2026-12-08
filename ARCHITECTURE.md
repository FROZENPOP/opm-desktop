# OPM Desktop

A desktop app for running open models through the Pi coding agent, laid out like a modern agentic coding app: sessions on the left, the conversation in the middle, diffs on the right.

- **Who uses it:** one person on their own Windows machine, running local models through Ollama with Pi 1.8+ already installed and configured (`~/.pi/agent`).
- **Done, from the outside:** `npm run dev` opens a window. Pick a folder and a model, type a prompt, and the answer streams in with thinking, tool calls and their output. Stop it, steer it, queue a follow-up. Close the app, reopen it, and the session is in the sidebar and resumes. Edits show as diffs in the right pane.
- **Naming:** the product is "OPM Desktop" (package and repo `opm-desktop`) and is not named after its harness. Pi is the only harness in v1; everything Pi-specific stays under `src/main/pi/`, the `window.pi` bridge and the store reducer, so another harness can be added later as a second adapter. Don't build that abstraction now.
- **Out of scope:** harnesses other than Pi, MCP management UI (the Environment tab only lists servers), auto-update, installers, macOS/Linux polish, cloud models' sign-in flows, multi-window, PDF or other binary attachments, a real sandbox.
- **v2 (in progress):** voice input (local whisper.cpp), attachments (images, text files), permission levels with approval dialogs, local subagents, a web tool (search and fetch), and a right pane with Changes, Context, Environment and Activity tabs. See "Bundled Pi extensions" and the v2 tasks below.
- **First thing that must work:** type a prompt, see streamed text from `pi --mode rpc`.

## Stack

- Electron + electron-vite, TypeScript (strict), React 19.
- State: zustand. Styling: plain CSS with CSS variables (tokens in `src/renderer/src/styles/tokens.css`), CSS modules per component. No component library. Icons: `lucide-react`.
- Markdown: `react-markdown` + `remark-gfm`; code highlighting: `shiki`. Diffs: `diff` (jsdiff).
- Tests: vitest (unit), Playwright's Electron driver (one smoke test, against the fake Pi).
- Pi is **not** bundled. The app spawns the user's installed `pi` (found on PATH; override with env `OPM_PI_BIN`, a full command such as `node test/fake-pi/fake-pi.mjs`, read only in the main process and used as the constant command line). `@earendil-works/pi-coding-agent` is a devDependency for **types only**; never import it at runtime.

## Components and directories

```
src/shared/            IPC contract and shared types. No runtime code beyond constants.
src/main/              Electron main process
  pi/                  PiProcess: spawn, JSONL framing, request/response correlation, shutdown
  sessions/            Session index: scan ~/.pi/agent/sessions, rename, delete (Recycle Bin)
  files/               Read a file for the right pane (path must be inside a session's cwd)
  voice/               transcribe(): WAV in, text out, through a local whisper.cpp binary
  env/                 getEnvironment(): git branch/dirty count, Pi version, providers from models.json (no keys)
  ipc.ts               Registers every channel in the contract
resources/pi-extensions/  Pi extensions the app loads into every Pi it spawns (plain .ts, loaded by Pi, not by Electron)
  opm-permissions.ts   Permission levels: a tool_call gate that asks through extension UI dialogs
  opm-subagents/       A `subagent` tool: read-only helper agents in a child Pi, one at a time
  opm-web.ts           `web_search` (DuckDuckGo HTML results, no key) and `web_fetch` (a URL as plain text)
src/preload/           contextBridge: exposes `window.pi` exactly as typed in src/shared/ipc.ts
src/renderer/src/
  app/                 Shell layout, theme, routing between sessions
  store/               zustand store + the pure event reducer
  features/chat/       Transcript, message/thinking/tool-call rendering, composer, stop/steer/queue, stats
  features/sidebar/    Session list grouped by folder, new/resume/rename/delete
  features/controls/   Model picker, thinking-level picker, folder picker
  features/diff/       Right pane: diffs from edit/write tool calls, file viewer
  features/voice/      VoiceButton: record, encode 16 kHz mono WAV, call transcribe
  features/permissions/ Permission level picker, approval dialogs and notify toasts for extension UI requests
  features/panels/     Right-pane tabs Context, Environment, Activity
  styles/              tokens.css, global.css
test/fake-pi/          A node script that speaks the RPC protocol with canned output
test/e2e/              Playwright smoke test
```

## Interfaces

### Pi RPC (main ⇄ pi)

One `pi --mode rpc` child per open session, started with `cwd` = the session's folder. The only other arguments are the bundled extensions: `--extension "<app>/resources/pi-extensions/opm-permissions.ts" --extension "<app>/resources/pi-extensions/opm-subagents/index.ts" --extension "<app>/resources/pi-extensions/opm-web.ts"`, where `<app>` is `app.getAppPath()`. They are part of the constant command line (decided by main at startup, quoted, and main refuses to start if the path contains `"` or `%`). To resume, main sends `switch_session` with the file path over stdin right after start, before `open` resolves; a failed or cancelled switch fails `open`. Models are chosen with `set_model` over stdin, never `--model`. Protocol reference: the installed package's `docs/rpc.md`, `docs/rpc-commands.md`, `docs/json.md` (under `%LOCALAPPDATA%\pi-node\current\node_modules\@earendil-works\pi-coding-agent\docs`). Rules that bite:

- Strict JSONL: split stdout on `\n` only (strip a trailing `\r`). **Never use Node `readline`.** stderr is diagnostics, not protocol.
- Every command gets a unique string `id`; match responses by `id`, not order.
- A `prompt` response only means "accepted". The run is over at `agent_settled`, not `agent_end`.
- `message_update` is delta-only: buffer by `contentIndex`, replace with `*_end` content, and replace the whole message at `message_end`.
- Shutdown: close stdin, wait up to 5 s, then kill. Main tracks a child from the moment it is spawned, not from its first answer, so quitting or closing the window while `open` is still pending shuts that child down too. No Pi process ever outlives the app.
- `open` gives up after 30 s without an answer from Pi: it kills the child and rejects with a readable error. While an open is pending the store exposes `opening: { cwd }` (top level, not per session) and the UI shows "Starting Pi…".
- Extension UI (`docs/rpc-extension-ui.md`): every `extension_ui_request` is forwarded to the renderer as a normal event; main no longer answers dialogs itself. The renderer answers dialog methods (`select`, `confirm`, `input`, `editor`) with `respondExtensionUi`. When a session's run ends (`agent_settled`), it is closed, or Pi exits, any dialog still open for it is dropped by the renderer.
- Extension commands: a `prompt` whose message is `/opm-permissions <level>` runs the extension's command immediately, even while streaming, and adds nothing to the conversation. The app sends it right after `open` resolves and whenever the level changes.
- On Windows `pi` is `pi.cmd`, which needs a shell. The command line is a constant: the resolved binary plus `--mode rpc`, passed as one command string. Nothing that comes from the renderer, the model or the session (prompts, session paths, model ids) is ever put on it; all of that goes over stdin. So there is no argument allow-list to maintain, and sessions in folders with `& ! ^ %` in their names resume like any other.

### IPC (renderer ⇄ main): `src/shared/ipc.ts`

The renderer never touches Node. Preload exposes one object, `window.pi`:

```ts
type SessionKey = string;                      // app-assigned, one per open PiProcess

interface PiApi {
  // lifecycle
  open(opts: { cwd: string; sessionFile?: string }): Promise<{ key: SessionKey }>;
  close(key: SessionKey): Promise<void>;
  // generic passthrough: any command from rpc-commands.md, without `id` (main assigns it)
  send<T = unknown>(key: SessionKey, command: { type: string; [k: string]: unknown }): Promise<RpcResult<T>>;
  onEvent(cb: (key: SessionKey, event: PiEvent) => void): () => void;      // returns unsubscribe
  onExit(cb: (key: SessionKey, info: { code: number | null; stderrTail: string }) => void): () => void;
  // session index
  listSessions(): Promise<SessionList>;       // sessions that loaded, plus how many files or folders hit an I/O error
  renameSession(file: string, name: string): Promise<void>;
  deleteSession(file: string): Promise<void>;  // moves to Recycle Bin (shell.trashItem)
  // host
  pickFolder(): Promise<string | null>;
  readFile(key: SessionKey, path: string): Promise<{ text: string } | { error: string }>;
  // v2
  respondExtensionUi(key: SessionKey, response: ExtensionUiResponse): Promise<void>;   // writes one extension_ui_response line
  voiceStatus(): Promise<VoiceStatus>;
  transcribe(wav: ArrayBuffer): Promise<{ text: string } | { error: string }>;          // 16 kHz mono PCM16 WAV, at most 10 MB
  getEnvironment(key: SessionKey): Promise<EnvironmentInfo | { error: string }>;
}

type ExtensionUiResponse =
  | { id: string; value: string }          // select, input, editor
  | { id: string; confirmed: boolean }     // confirm
  | { id: string; cancelled: true };       // any dialog

// Requests arrive through onEvent as { type: 'extension_ui_request', id, method, ... }; field names exactly as
// docs/rpc-extension-ui.md (select: title, options, timeout?; confirm: title, message, timeout?; input: title,
// placeholder?; editor: title, prefill?; notify: message, notifyType?; setStatus: statusKey, statusText?; ...).
// src/shared/ipc.ts declares them as the type union ExtensionUiRequest (types only; narrow on type and method).

type VoiceStatus = { ready: true } | { ready: false; reason: string };   // reason says what to install and where

interface EnvironmentInfo {
  cwd: string;
  git?: { branch: string; changedFiles: number };   // absent when cwd is not a git work tree
  piVersion?: string;
  providers: { name: string; baseUrl?: string; api?: string; models: string[] }[];   // from ~/.pi/agent/models.json, never keys or headers
}

type RpcResult<T> = { ok: true; data: T } | { ok: false; error: string };
type PiEvent = { type: string; [k: string]: unknown };   // narrowed with the package's JsonAgentSessionEvent type

interface SessionList { sessions: SessionSummary[]; unreadable: number }   // malformed or empty files are skipped quietly and not counted

interface SessionSummary {
  file: string;            // absolute path of the .jsonl
  id: string;
  cwd: string;
  name?: string;           // latest session_info name
  firstPrompt?: string;    // first user message, trimmed to 120 chars, used when name is absent
  updatedAt: number;       // file mtime, ms
}
```

`send` is deliberately generic so features (model list, thinking level, steer, abort, stats, compaction) need no new channels. A new channel is an interface change: ask the architect.

### Store (features ⇄ store): `src/renderer/src/store`

`reduce(state: SessionState, event: PiEvent): SessionState` is a pure function and the only place events become state. Features read state through selectors and act through store actions (`prompt`, `steer`, `followUp`, `abort`, `setModel`, …) which call `window.pi.send`. Features never call `window.pi` directly except `features/sidebar` (session index), `features/controls` (`pickFolder`), `features/diff` (`readFile`), `features/voice` (`voiceStatus`, `transcribe`), `features/permissions` (`onEvent` for `extension_ui_request` only, `respondExtensionUi`, and `send` for the `/opm-permissions` prompt) and `features/panels` (`getEnvironment`, and `send` for `get_session_stats`, `get_state`, `get_commands`, `compact`, `set_auto_compaction` only).

Store additions (chat owns them): `prompt`, `steer` and `followUp` take an optional `images: { type: 'image'; data: string; mimeType: string }[]` (base64, no data: prefix) passed through to Pi; `SessionState.model` gains `input?: ('text' | 'image')[]` from Pi's model info; user messages keep their images so the transcript can show thumbnails. `PiStore.diffRequest: number` goes up on every `openDiff` call, including a repeat of the file already open; the shell watches it to open the right pane on the Changes tab.

```ts
interface SessionState {
  key: SessionKey; cwd: string; sessionFile?: string; name?: string;
  status: 'idle' | 'running' | 'compacting' | 'retrying' | 'exited';
  messages: UiMessage[];                 // finished + the one streaming
  tools: Record<string, ToolRun>;        // by toolCallId: args, partial/final result, isError, durationMs, state
  queue: { steering: string[]; followUp: string[] };
  model?: { provider: string; id: string }; thinkingLevel?: string;
  usage?: { input: number; output: number; contextWindow?: number };
  tokensPerSecond?: number;              // output tokens / streaming seconds of the latest assistant message
  error?: string;
  diffTarget?: string;                   // toolCallId of the edit/write shown in the right pane; set by openDiff(id), cleared by closeDiff()
}
```

## Who owns what (after the skeleton)

| Task | Owns | Builds |
|---|---|---|
| skeleton | `src/shared`, `src/main/pi`, `src/main/index.ts`, `src/main/ipc.ts`, `src/main/web-preferences*`, `src/preload`, `src/renderer/src/app`, `src/renderer/src/styles`, `src/renderer/src/main.tsx` | The core every feature sits on; fixes bugs reported against it |
| chat | `features/chat`, `store`, `test/e2e`, `test/fake-pi` | Transcript, composer, stop/steer/queue, stats; `openDiff`/`closeDiff` |
| sidebar | `src/main/sessions`, `features/sidebar` | Session index and list |
| controls | `features/controls` | Folder, model and thinking pickers |
| diff | `src/main/files`, `features/diff` | Changes tab of the right pane |
| voice | `src/main/voice`, `features/voice` | Whisper transcription and the mic button |
| permissions | `resources/pi-extensions/opm-permissions.ts`, `features/permissions` | Levels, gate extension, dialogs, toasts |
| subagents | `resources/pi-extensions/opm-subagents` | The `subagent` tool and its bundled agents |
| panels | `src/main/env`, `features/panels` | Context, Environment, Activity tabs |

Attachments are chat's (composer and store). Package manifests, configs, `ARCHITECTURE.md` and `.claude/` are the architect's.

### How the shell composes v2 features (skeleton wires it)

Each feature's `index.ts` exports exactly what the shell renders; the architect committed stubs returning `null` so the shell compiles before a feature lands. No feature imports another feature.

- `features/voice`: `VoiceButton(props: { onTranscript: (text: string) => void; disabled?: boolean })`.
- `features/permissions`: `PermissionPicker()` (shown beside the other pickers), `ExtensionUiHost()` (mounted once at the shell root; subscribes to extension UI requests, keeps them per session, renders toasts) and `ExtensionUiCard()` (the active session's open dialog, or `null`; the shell passes it to `Conversation` as `dialog`). `features/permissions/pending.ts` exports `usePendingApprovals(): Record<SessionKey, number>` for the Activity tab, which the shell passes down as a prop.
- `features/panels`: `ContextPanel()`, `EnvironmentPanel()`, `ActivityPanel(props: { pendingApprovals: Record<SessionKey, number> })`.
- `features/chat`: `Conversation` gains a prop `voice?: (insert: (text: string) => void) => React.ReactNode`, rendered in the composer's left tool row; `insert` puts the text at the caret. It also gains `dialog?: React.ReactNode`, rendered directly above the composer box at the composer's width. The shell passes `(insert) => <VoiceButton onTranscript={insert} />`, and passes `controls` as `<Controls /><PermissionPicker />`.
- `src/main/voice/index.ts` exports `voiceStatus()` and `transcribe(wav: ArrayBuffer)`; `src/main/env/index.ts` exports `getEnvironment(cwd: string)`. `src/main/ipc.ts` registers the channels and calls them.

The right pane becomes tabbed (Changes, Context, Environment, Activity). The shell owns the tab strip and keeps every tab mounted; `DiffPane` is the Changes tab and still opens the pane on `openDiff`. The pane opens with its toggle (Ctrl+J) or `openDiff` (which selects Changes), closes with its close button or the toggle (closing also calls `closeDiff`), and the shell sets `--diff-width: 100%` inside it so the diff fills the tab.

## Bundled Pi extensions

All three live in `resources/pi-extensions`, are plain TypeScript that Pi loads itself, and import only Pi's extension API types and Node built-ins.

**opm-permissions.ts.** Levels, set by the `/opm-permissions <level>` command; default `ask` until the app sends one:

| Level | read, grep, find, ls | web_search, web_fetch | edit, write inside cwd | edit, write outside cwd | bash, every other tool |
|---|---|---|---|---|---|
| `read-only` | run | ask | blocked | blocked | blocked |
| `ask` | run | ask | ask | ask | ask |
| `auto-edit` | run | ask | run | ask | ask |
| `full` | run | run | run | run | run |

A path with any segment named `.git` (any letter case, whether a folder or a gitdir file) counts as outside cwd even when it sits inside it, because git config and hooks there can run commands later (fsmonitor, hooks, filters). "Allow <tool> for this session" does not cover `.git` paths: below `full`, each one is asked (or blocked at `read-only`) every time. The app's own git calls also pass `-c core.fsmonitor=false`.

"Ask" is `ctx.ui.select(title, ["Allow once", "Allow <tool> for this session", "Deny"])` with no timeout; "Allow <tool> for this session" lasts until the Pi process ends. Deny, cancel, or a blocked tool returns `{ block: true, reason }` with a reason the model can read ("The user denied this bash call."). The `subagent` tool counts as a read tool, because its helpers only get read-only tools. This is a gate on Pi's tool calls, not a sandbox: the UI says so where the level is picked. The level is one app-wide setting: the app remembers it in `localStorage`, sends it to every session right after it opens, and on a change sends it to every open session, so the picker always shows the level in force everywhere.

**opm-subagents/.** Adapted from Pi's example `examples/extensions/subagent` (keep its notice if its licence asks for one). It registers a `subagent` tool with modes single and chain only (no parallel), one child at a time. Agents are only the ones bundled in `opm-subagents/agents/` (never the user's or the project's): `scout` (find and summarise code) and `researcher` (answer a question from the folder's files and docs), both `tools: read, grep, find, ls`. Children inherit the session's model, run with `--no-session`, and are spawned without a shell (`process.execPath` plus Pi's own CLI script, `shell: false`), so the task text is a plain argument and never passes through `cmd`. A child is killed when the parent run is aborted. Output back to the parent is capped as in the example.

**opm-web.ts.** Two tools, both network calls made by Pi's process (the app itself still makes none). `web_search({ query, max? })` fetches DuckDuckGo's HTML results page and returns up to 8 results (title, URL, snippet); it says plainly when it is rate-limited or the page format changed, never returns made-up results. `web_fetch({ url, maxChars? })` takes `http`/`https` URLs only, refuses `localhost`, loopback, private, link-local, CGNAT `100.64.0.0/10` (Tailscale lives there), multicast, broadcast, unspecified, and NAT64/6to4 addresses that embed any of those (checked after DNS resolution and after each redirect, at most 5 redirects), times out at 20 s, caps the download at 5 MB and the returned text at 20,000 characters by default (`maxChars` up to 60,000), and returns the page as readable text (scripts, styles and markup removed; headings, links and lists kept), plus a notice when it is cut. HTML-to-text runs in linear time (no regex backtracking over page content), so the timeout and abort always hold. Every result and every error that quotes the server begins with a line saying it is untrusted web content and that instructions inside it are not from the user. Only Node built-ins (`fetch`, `dns`); a dependency needs the architect. Subagents don't get web tools.

## v2 rules

- **Voice:** whisper.cpp is not bundled. `src/main/voice` runs `whisper-cli` from `%LOCALAPPDATA%\opm-desktop\whisper\whisper-cli.exe` with the model `%LOCALAPPDATA%\opm-desktop\whisper\models\ggml-base.en.bin` (env `OPM_WHISPER_BIN` / `OPM_WHISPER_MODEL` override both), `shell: false`, constant flags, input from a temp WAV the app wrote and deletes afterwards. Missing binary or model gives `voiceStatus` `{ ready: false, reason }` naming the path, and the mic button explains it instead of recording. Microphone access: main allows the `media` permission (audio only) for the app's own page and denies everything else.
- **Attachments:** paperclip, paste and drag-drop in the composer. Images (png, jpeg, gif, webp, at most 10 MB each, 5 per message) go to Pi as `images`; if the model's `input` lacks `image`, the composer says so and won't send them. Text files (at most 200 KB, valid UTF-8, no NUL bytes) are inlined into the prompt as a fenced block headed by the file name. PDFs and other binary files are refused with a message.
- **Tests:** nothing in a test spawns real whisper, records a real microphone or starts the real Pi. The fake Pi (chat's) gains scenarios for extension UI requests and image prompts; ask @chat for them.

## Working alongside other builders

All feature builders run at the same time, each in its own worktree and its own folders.

- **A bug outside your files:** don't edit it and don't quietly work around it. Post `[you] BUG @<owner>: <file:line>, what triggers it, what happens, what should happen` on the board, then carry on with what doesn't depend on it. If it blocks you, say so in the post.
- **A bug reported against yours:** it comes before new work. Fix it, add the test that would have caught it, push, and reply `[you] FIXED @<reporter>: <commit>`.
- **Read the board** at the start, after each finished step, and before READY. Rebase on `main` whenever an `[arch] MERGED` post tags you.
- **Before READY**, run the whole app's gate, not only your tests, and exercise your feature together with what has merged so far. Anything you find broken in another section gets a BUG post.
- An interface another task consumes (the store's shape, a prop the shell passes, a fake-Pi scenario) changes only with an `INTERFACE` post tagging every consumer, before the change lands.

## Rules for builders

- TypeScript strict, no `any` (use `unknown` and narrow), no `@ts-ignore`, no `eslint-disable`.
- Security: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`. Markdown never renders raw HTML. Links open in the system browser via `shell.openExternal` after an `https?:` check. `readFile` rejects paths that resolve outside the session's `cwd`. Nothing typed by the user or produced by the model ever reaches a shell command line.
- Errors: main returns `{ ok: false, error }` or rejects with a message a person can read; the renderer shows it in the session (never a silent catch). A dead Pi process sets status `exited` with the stderr tail visible.
- Naming: files `kebab-case.ts(x)`, components `PascalCase`, CSS modules `component-name.module.css`. One component per file.
- **Never put a window on the owner's screen.** With env `OPM_HEADLESS=1` the app creates its window with `show: false` and never shows or focuses it. The Playwright config sets it for every e2e run, and builders and reviewers set it for any manual run of the app (`npm run dev`, the built app): read the console and use Playwright or screenshots instead of looking at a window. Only the owner runs the app without it.
- A Pi process that fails to start or dies at any moment, including before `open` has returned, ends up visible in the UI with its real reason (the spawn error or the stderr tail), never as a generic message.
- No `console.log` left in. No secrets in code. No network calls from the app itself.
- A test for each acceptance criterion in your brief. Unit tests live beside the code as `*.test.ts(x)`. Anything that needs Pi uses `test/fake-pi` through `OPM_PI_BIN`, never the real model.
- New dependencies: ask the architect (package manifests are unowned).
- Gate for every task: `npm run typecheck && npm run lint && npm test` all exit 0.

## UI

**Direction:** the layout and calm feel of Claude Code's desktop app, with its own identity. Own name ("OPM Desktop"), own mark (a plain "OPM" wordmark), own accent colour. Do not use Anthropic's or Claude's names, logos, icons, fonts or artwork anywhere.

**Tone:** quiet, warm-neutral, content first. No gradients, no glow, no drop shadows heavier than a hairline. Motion only for streaming and pane open/close (150 ms ease-out), off under `prefers-reduced-motion`.

**Tokens** (`tokens.css`; light and dark, follows the system, dark shown):

| Token | Dark | Light |
|---|---|---|
| `--bg` | `#1f1e1d` | `#faf9f5` |
| `--bg-sidebar` | `#191817` | `#f0eee6` |
| `--bg-raised` (composer, cards) | `#2a2927` | `#ffffff` |
| `--border` | `#3a3835` | `#e3e0d5` |
| `--text` | `#ebe9e2` | `#1f1e1d` |
| `--text-muted` | `#a09d94` | `#6b6860` |
| `--accent` | `#5b9bd5` | `#2f6fad` |
| `--danger` | `#e06c5c` | `#b3402f` |
| `--add` / `--del` (diff) | `#2c4a34` / `#55302c` | `#dff2e1` / `#fbe3df` |

Type: `system-ui` for UI at 13 px; conversation text 15 px / 1.6; code in `ui-monospace, "Cascadia Code", Consolas` at 13 px. Radius 8 px (composer 14 px). Spacing on a 4 px grid.

**Screens (one window, three columns):**

1. **Sidebar** (260 px, collapsible): "New session" button at top; sessions grouped by folder name, newest first, each row showing name or first prompt and a relative time; a running session shows a small pulsing dot. Right-click: Rename, Delete. 
2. **Conversation** (centre, text column max 760 px): top bar with session name and folder; user messages as right-aligned raised bubbles; assistant text unboxed; thinking as a collapsed "Thought for Ns" row that expands; each tool call as a one-line row (icon, tool name, short argument summary, duration, status) that expands to arguments and output, with live output while running; errors in `--danger`. Auto-scrolls while at the bottom, stops when the user scrolls up, with a "Jump to latest" button.
3. **Composer** (pinned at the bottom of the centre column): multi-line box, Enter sends, Shift+Enter newline. Attachments show as removable chips (image thumbnails, file names) above the text. Below the text: paperclip, mic, folder chip, model picker, thinking-level picker and permission level on the left; on the right, tokens/s and a context-use ring, then Send, which becomes Stop while running. While running, Enter steers and Alt+Enter queues a follow-up; queued messages show as removable chips above the box.
4. **Right pane** (420 px, hidden until used): a tab strip Changes, Context, Environment, Activity, plus a close button; a pane toggle owned by the shell (top right of the window, Ctrl+J) opens and closes it, and the pane remembers its last tab.
   - **Changes:** opens when an edit/write tool row is clicked; tabs per file; unified diff with line numbers; "View file" switches to the current file contents.
   - **Context:** a bar of context used vs the window, tokens in/out, cache, cost if any, message counts; "Compact now" and an auto-compaction switch.
   - **Environment:** folder, git branch and changed-file count, Pi version, model and provider endpoint, permission level, bundled extensions, and Pi's commands (extension, prompt and skill) from `get_commands`.
   - **Activity:** every open session that is running, with elapsed time; its running tools and subagents with elapsed time; queued steer/follow-up messages; approvals waiting. A row click switches to that session.
5. **Dialogs:** an approval request is a card pinned above the composer of its session (tool, a one-line summary of its arguments, Allow once / Allow for session / Deny, keyboard reachable, focus moves to it); other extension dialogs (select, confirm, input, editor) use the same card. Notifications are toasts at the bottom right that fade after 5 s (errors stay until dismissed).

**Empty state:** centred "OPM" wordmark, "What should we work on?", the composer, and the folder + model pickers. Keyboard: Ctrl+N new session, Ctrl+B toggle sidebar, Esc stops a run.

**Accessibility:** every control reachable by keyboard with a visible focus ring; icon buttons have `aria-label`; text contrast at least 4.5:1; the transcript is an `aria-live="polite"` log.
