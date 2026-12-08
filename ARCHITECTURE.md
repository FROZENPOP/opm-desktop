# OPM Desktop

A desktop app for running open models through the Pi coding agent, laid out like a modern agentic coding app: sessions on the left, the conversation in the middle, diffs on the right.

- **Who uses it:** one person on their own Windows machine, running local models through Ollama with Pi 1.8+ already installed and configured (`~/.pi/agent`).
- **Done, from the outside:** `npm run dev` opens a window. Pick a folder and a model, type a prompt, and the answer streams in with thinking, tool calls and their output. Stop it, steer it, queue a follow-up. Close the app, reopen it, and the session is in the sidebar and resumes. Edits show as diffs in the right pane.
- **Naming:** the product is "OPM Desktop" (package and repo `opm-desktop`) and is not named after its harness. Pi is the only harness in v1; everything Pi-specific stays under `src/main/pi/`, the `window.pi` bridge and the store reducer, so another harness can be added later as a second adapter. Don't build that abstraction now.
- **Out of scope for v1:** harnesses other than Pi, permission prompts, MCP management UI, extension UI dialogs (answer them with "cancelled"), auto-update, installers, macOS/Linux polish, cloud models' sign-in flows, multi-window.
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
  ipc.ts               Registers every channel in the contract
src/preload/           contextBridge: exposes `window.pi` exactly as typed in src/shared/ipc.ts
src/renderer/src/
  app/                 Shell layout, theme, routing between sessions
  store/               zustand store + the pure event reducer
  features/chat/       Transcript, message/thinking/tool-call rendering, composer, stop/steer/queue, stats
  features/sidebar/    Session list grouped by folder, new/resume/rename/delete
  features/controls/   Model picker, thinking-level picker, folder picker
  features/diff/       Right pane: diffs from edit/write tool calls, file viewer
  styles/              tokens.css, global.css
test/fake-pi/          A node script that speaks the RPC protocol with canned output
test/e2e/              Playwright smoke test
```

## Interfaces

### Pi RPC (main ⇄ pi)

One `pi --mode rpc` child per open session, started with `cwd` = the session's folder and **no other arguments**. To resume, main sends `switch_session` with the file path over stdin right after start, before `open` resolves; a failed or cancelled switch fails `open`. Models are chosen with `set_model` over stdin, never `--model`. Protocol reference: the installed package's `docs/rpc.md`, `docs/rpc-commands.md`, `docs/json.md` (under `%LOCALAPPDATA%\pi-node\current\node_modules\@earendil-works\pi-coding-agent\docs`). Rules that bite:

- Strict JSONL: split stdout on `\n` only (strip a trailing `\r`). **Never use Node `readline`.** stderr is diagnostics, not protocol.
- Every command gets a unique string `id`; match responses by `id`, not order.
- A `prompt` response only means "accepted". The run is over at `agent_settled`, not `agent_end`.
- `message_update` is delta-only: buffer by `contentIndex`, replace with `*_end` content, and replace the whole message at `message_end`.
- Shutdown: close stdin, wait up to 5 s, then kill. Main tracks a child from the moment it is spawned, not from its first answer, so quitting or closing the window while `open` is still pending shuts that child down too. No Pi process ever outlives the app.
- `open` gives up after 30 s without an answer from Pi: it kills the child and rejects with a readable error. While an open is pending the store exposes `opening: { cwd }` (top level, not per session) and the UI shows "Starting Pi…".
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

`reduce(state: SessionState, event: PiEvent): SessionState` is a pure function and the only place events become state. Features read state through selectors and act through store actions (`prompt`, `steer`, `followUp`, `abort`, `setModel`, …) which call `window.pi.send`. Features never call `window.pi` directly except `features/sidebar` (session index), `features/controls` (`pickFolder`) and `features/diff` (`readFile`).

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
| diff | `src/main/files`, `features/diff` | Right pane |

Package manifests, configs, `ARCHITECTURE.md` and `.claude/` are the architect's.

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
3. **Composer** (pinned at the bottom of the centre column): multi-line box, Enter sends, Shift+Enter newline. Below the text: folder chip, model picker, thinking-level picker on the left; on the right, tokens/s and a context-use ring, then Send, which becomes Stop while running. While running, Enter steers and Alt+Enter queues a follow-up; queued messages show as removable chips above the box.
4. **Right pane** (420 px, hidden until used): opens when an edit/write tool row is clicked; tabs per file; unified diff with line numbers; "View file" switches to the current file contents.

**Empty state:** centred "OPM" wordmark, "What should we work on?", the composer, and the folder + model pickers. Keyboard: Ctrl+N new session, Ctrl+B toggle sidebar, Esc stops a run.

**Accessibility:** every control reachable by keyboard with a visible focus ring; icon buttons have `aria-label`; text contrast at least 4.5:1; the transcript is an `aria-live="polite"` log.
