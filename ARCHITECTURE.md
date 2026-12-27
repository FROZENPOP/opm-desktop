# OPM Desktop

A desktop app for running open models through the Pi coding agent, laid out like a modern agentic coding app: sessions on the left, the conversation in the middle, diffs on the right.

- **Who uses it:** one person on their own Windows PC or Apple Silicon Mac, running local models through Ollama with Pi 1.8+ already installed and configured (`~/.pi/agent`).
- **Done, from the outside:** `npm run dev` opens a window. Pick a folder and a model, type a prompt, and the answer streams in with thinking, tool calls and their output. Stop it, steer it, queue a follow-up. Close the app, reopen it, and the session is in the sidebar and resumes. Edits show as diffs in the right pane.
- **Naming:** the product is "OPM Desktop" (package and repo `opm-desktop`) and is not named after its harness. Pi is the only harness in v1; everything Pi-specific stays under `src/main/pi/`, the `window.pi` bridge and the store reducer, so another harness can be added later as a second adapter. Don't build that abstraction now.
- **Out of scope:** harnesses other than Pi, MCP management UI (the Environment tab only lists servers), auto-update, Linux, Intel Macs, cloud models' sign-in flows, multi-window, PDF or other binary attachments, a real sandbox.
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
src/shared/            IPC contract, the phone protocol (remote.ts) and shared types. No runtime code beyond constants.
src/main/              Electron main process
  pi/                  PiProcess: spawn, JSONL framing, request/response correlation, shutdown
  sessions/            Session index: scan ~/.pi/agent/sessions, rename, delete (Recycle Bin)
  files/               Read a file for the right pane (path must be inside a session's cwd)
  voice/               transcribe(): WAV in, text out, through a local whisper.cpp binary
  env/                 getEnvironment(): git branch/dirty count, Pi version, providers from models.json (no keys)
  ipc.ts               Registers every channel in the contract
resources/pi-extensions/  Pi extensions the app loads into every Pi it spawns (plain .ts, loaded by Pi, not by Electron)
  opm-permissions.ts   Permission levels: a tool_call gate that asks through extension UI dialogs
  opm-subagents/       A `subagent` tool: read-only helper agents in child Pis (single, chain, parallel)
  opm-web.ts           `web_search` (DuckDuckGo HTML results, then Bing; no key) and `web_fetch` (a URL as plain text)
  opm-context.ts       Keeps a small model's context lean: caps tool output, compacts early
  opm-todo.ts          A `todo` tool the model keeps; the Activity tab shows the list
  opm-undo.ts          Saves each file before edit/write touches it; `/opm-undo` puts the last run's files back
  opm-move.ts          `move_session`: the model asks (a confirm card) to move the session to another folder
src/preload/           contextBridge: exposes `window.pi` exactly as typed in src/shared/ipc.ts
src/renderer/src/
  app/                 Shell layout, theme, routing between sessions
  store/               zustand store + the pure event reducer
  features/chat/       Transcript, message/thinking/tool-call rendering, composer, stop/steer/queue, stats
  features/sidebar/    Session list grouped by folder, new/resume/rename/delete
  features/controls/   Model menu (favorites, More models), folder picker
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

One `pi --mode rpc` child per open session, started with `cwd` = the session's folder. The only other arguments are the bundled extensions: `--extension "<app>/resources/pi-extensions/opm-permissions.ts" --extension "<app>/resources/pi-extensions/opm-subagents/index.ts" --extension "<app>/resources/pi-extensions/opm-web.ts" --extension "<app>/resources/pi-extensions/opm-context.ts" --extension "<app>/resources/pi-extensions/opm-todo.ts" --extension "<app>/resources/pi-extensions/opm-undo.ts" --extension "<app>/resources/pi-extensions/opm-move.ts"`, where `<app>` is `app.getAppPath()`. They are part of the constant command line (decided by main at startup, quoted, and main refuses to start if the path contains `"` or `%`). To resume, main sends `switch_session` with the file path over stdin right after start, before `open` resolves; a failed or cancelled switch fails `open`. Models are chosen with `set_model` over stdin, never `--model`. Protocol reference: the installed package's `docs/rpc.md`, `docs/rpc-commands.md`, `docs/json.md` (under `%LOCALAPPDATA%\pi-node\current\node_modules\@earendil-works\pi-coding-agent\docs`). Rules that bite:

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

v3 (review fixes and three extensions) regroups ownership; the architect's owners list is the source of truth: **core** = skeleton's files plus `src/main/env`; **chat** = chat, store, fake Pi, smoke e2e, plus `features/sidebar`; **gate** = opm-permissions (extension and `features/permissions`) plus `opm-subagents`; **context** = `opm-context.ts`; **todo** = `opm-todo.ts` plus `features/panels` and the panels e2e.

Attachments are chat's (composer and store). Package manifests, configs and `ARCHITECTURE.md` are the architect's.

### How the shell composes v2 features (skeleton wires it)

Each feature's `index.ts` exports exactly what the shell renders; the architect committed stubs returning `null` so the shell compiles before a feature lands. No feature imports another feature.

- `features/voice`: `VoiceButton(props: { onTranscript: (text: string) => void; disabled?: boolean })`.
- `features/permissions`: `PermissionPicker()` (shown beside the other pickers), `ExtensionUiHost()` (mounted once at the shell root; subscribes to extension UI requests, keeps them per session, renders toasts) and `ExtensionUiCard()` (the active session's open dialog, or `null`; the shell passes it to `Conversation` as `dialog`). `features/permissions/pending.ts` exports `usePendingApprovals(): Record<SessionKey, number>` for the Activity tab, which the shell passes down as a prop.
- `features/panels`: `ContextPanel()`, `EnvironmentPanel()`, `ActivityPanel(props: { pendingApprovals: Record<SessionKey, number> })`.
- `features/chat`: `Conversation` gains a prop `voice?: (insert: (text: string) => void) => React.ReactNode`, rendered in the composer's left tool row; `insert` puts the text at the caret. It also gains `dialog?: React.ReactNode`, rendered directly above the composer box at the composer's width. The shell passes `(insert) => <VoiceButton onTranscript={insert} />`, and passes `controls` as `<Controls /><PermissionPicker />`.
- `src/main/voice/index.ts` exports `voiceStatus()` and `transcribe(wav: ArrayBuffer)`; `src/main/env/index.ts` exports `getEnvironment(cwd: string)`. `src/main/ipc.ts` registers the channels and calls them.

The right pane becomes tabbed (Changes, Context, Environment, Activity). The shell owns the tab strip and keeps every tab mounted; `DiffPane` is the Changes tab and still opens the pane on `openDiff`. The pane opens with its toggle (Ctrl+J) or `openDiff` (which selects Changes), closes with its close button or the toggle (closing also calls `closeDiff`), and the shell sets `--diff-width: 100%` inside it so the diff fills the tab.

## Bundled Pi extensions

All of them live in `resources/pi-extensions`, are plain TypeScript that Pi loads itself, and import only Pi's extension API types and Node built-ins.

**opm-permissions.ts.** Levels, set by the `/opm-permissions <level>` command; default `ask` until the app sends one:

| Level | read, grep, find, ls | web_search, web_fetch | edit, write inside cwd | edit, write outside cwd | bash, every other tool |
|---|---|---|---|---|---|
| `read-only` | run | ask | blocked | blocked | blocked |
| `ask` | run | ask | ask | ask | ask |
| `auto-edit` | run | ask | run | ask | ask |
| `full` | run | run | run | run | run |

A path whose literal or real form has any segment named `.git` or `.pi` (any letter case, whether a folder, a file or a link) counts as outside cwd even when it sits inside it: git config and hooks can run commands later (fsmonitor, hooks, filters), and Pi loads `.pi/extensions`, `.pi/settings.json` and `.pi/mcp.json` as code on its next start. "Allow <tool> for this session" does not cover these paths: below `full`, each one is asked (or blocked at `read-only`) every time. The app's own git calls also pass `-c core.fsmonitor=false`.

**Network paths.** A read, grep, find or ls whose path (literal, or real path when it exists) is a network path (`\\host\…`, `//host/…`, `\\?\UNC\…`, or a drive or link that resolves to one) is treated like `web_search`/`web_fetch` in the table: asked at `read-only`, `ask` and `auto-edit`, run at `full`. Reading one leaks data through DNS and SMB and sends the Windows sign-in hash, so a read tool never touches one unasked. Session allow does not cover them either. The check runs on every path variant Pi's own tools try (for `read`, the quote, NFD and narrow-space variants of its path resolver), and on the literal path as well as the real one. An `ls` of a folder whose direct entries include a link to a network target counts as a network path too, because `ls` stats every entry; this is decided with `readdir` and `lstat`/`readlink` only, never by opening the target. For `grep` and `find`, ripgrep and fd don't follow links while walking but do read ignore files through them (`.git/info/exclude`, `.gitignore`, `.ignore`, `.rgignore`, `.fdignore`), in the search folder and its parents up to the root, and check whether a `.jj` there leads somewhere. So a `grep`/`find` also counts as a network path when any of those names, in the search folder or any parent up to the root (of the path as given and of the real folder, whose parents ripgrep and fd take), is a link to a network target (again `lstat`/`readlink` only), or when `.git` there is a file, or a link to one, whose `gitdir:` (or the `commondir` file inside that gitdir, when the gitdir is local) points to a network path (read as text, never followed). Deeper in the tree, ripgrep and fd also read every walked folder's `.git` file and follow its `gitdir:`/`commondir`, so before a `grep`/`find` the gate also scans the search folder's whole tree: `readdir` with file types only (never `stat`, never following a link or junction), applying the same `.git`-file and ignore-file-link checks in every folder. The scan skips folders ripgrep and fd won't walk either: a `.gitignore` or `.ignore` line that is a plain name (matches `^/?[A-Za-z0-9._-]+/?$` exactly: an allow-list, so brace sets, escapes, spaces and any other glob syntax never prune) prunes that folder below the file's folder. Pruning is a speed-up only and stops wherever a tool might walk back in: no pruning at all for a `grep` call with a `glob` (rg's `--glob` overrides ignore files), and every inherited plain name is dropped for the whole subtree of any folder where `.gitignore`, `.ignore`, `.rgignore` or `.fdignore` has a `!` line (that includes the file's own folder); inherited `.gitignore` names (not `.ignore` ones) are dropped at any folder that contains a `.git` (a nested repo cuts off the parent's `.gitignore`); and nothing is pruned at all if any of the four ignore files in the search folder's parents, up to the drive root, has a `!` line (rg and fd read parent ignore files); `.gitignore` lines count only where the tools honor them (inside a git repository, i.e. a `.git` at or above that folder that isn't a link; for `find` also where there is no `.git` at all), and an ignore file prunes only under its exact lower-case name, which newer ripgrep and fd insist on, while a linked one counts as having a `!` line. The scan is cached per search folder. It is dropped when `bash`, `powershell` or any tool other than `read`, `grep`, `find`, `ls` is called *or finishes* (a tool in the same batch may run after the scan), `edit` and `write` included (through a link, a gitdir or a `commondir` the scan may have followed any file), and after 5 minutes. A tree larger than 200,000 entries after pruning, or a scan over 2 s, counts as a network path (asked, with the reason "this folder is too large to check for links to network shares"). The app's own git calls in the Environment tab will follow a `.git` file's `gitdir:` to a share like any git client (VS Code does the same); that is accepted.

**Approval text.** The approval title carries the whole argument (the full bash command, the full path), never a cut copy, so padding can't hide a payload; the card scrolls when it is long (at most about 12 lines visible, monospace for commands).

**No UI, no asking.** When `ctx.hasUI` is false (a subagent's child Pi), every "ask" is a block with a readable reason. The starting level is `ask`, or the value of env `OPM_PERMISSION_LEVEL` when it names a valid level; the `/opm-permissions` command still changes it.

"Ask" is `ctx.ui.select(title, ["Allow once", "Allow <tool> for this session", "Deny"])` with no timeout; "Allow <tool> for this session" lasts until the Pi process ends. Deny, cancel, or a blocked tool returns `{ block: true, reason }` with a reason the model can read ("The user denied this bash call."). The `subagent` tool counts as a read tool, because its helpers only get read-only tools. This is a gate on Pi's tool calls, not a sandbox: the UI says so where the level is picked. The level is one app-wide setting: the app remembers it in `localStorage`, sends it to every session right after it opens, and on a change sends it to every open session, so the picker always shows the level in force everywhere.

**opm-subagents/.** Adapted from Pi's example `examples/extensions/subagent` (keep its notice if its licence asks for one). It registers a `subagent` tool with modes single, chain and parallel (see "parallel" below for that mode's rules). Agents are only the ones bundled in `opm-subagents/agents/` (never the user's or the project's): `scout` (find and summarise code) and `researcher` (answer a question from the folder's files and docs), both `tools: read, grep, find, ls`. Children inherit the session's model, run with `--no-session`, and are spawned without a shell (`process.execPath` plus Pi's own CLI script, `shell: false`), so the task text is a plain argument and never passes through `cmd`. A child is killed when the parent run is aborted. Output back to the parent is capped as in the example. Each child also loads `opm-permissions.ts` (`--extension`, the path next to the subagents folder) with env `OPM_PERMISSION_LEVEL=read-only`, so its read tools face the same network-path rule and, having no UI, are blocked rather than asked. The task text is at most 8,000 characters; a longer one is refused with a readable error, never passed to the child. Progress updates (`onUpdate` / `details`) are bounded: each carries at most the child's last 20 transcript items, each text cut to 2,000 characters, so a long child run doesn't resend its whole history on every message or bloat the session file. A failed kill of the child (taskkill's exit code) is reported, not ignored.

**opm-context.ts.** Keeps a small local model's context lean. Two parts, both Node built-ins and Pi's API only (start from Pi's examples `truncated-tool.ts`, `tool-override.ts`, `trigger-compact.ts`):
- *Tight tool output.* A `tool_result` handler cuts the text content of `read`, `grep`, `find`, `ls`, `bash` and `powershell` results to 8,000 characters (constant `OUTPUT_CAP` at the top of the file). `read`, `grep`, `find` and `ls` keep the start; `bash` and `powershell` keep the end (errors are at the bottom). A cut result ends (or for bash, begins) with one line saying how much was cut and how to see more: for `read`, the `offset`/`limit` to use next; for `grep`/`find`/`ls`, a narrower path or pattern; for `bash`, the full-output file when Pi saved one, otherwise "pipe through head, tail or findstr". Results under the cap, images, errors and other tools are untouched.
- *Early compaction.* When a run settles (`agent_settled`, not after an aborted run) and `ctx.getContextUsage()` is above 70% of the model's context window (constant `COMPACT_AT = 0.7`), it calls `ctx.compact()` once, with Pi's own summary format (no custom template: Pi's prompt can't be replaced from an extension, and `ctx.compact()` mid-run aborts the run). It doesn't fire again until usage has dropped below the threshold, never while a compaction is running, and not at all when `pi.getSettings().compaction?.enabled` is false (the Context tab's switch). Pi's own auto-compaction still covers growth inside a run. Failures notify (`ctx.ui.notify`, error).

**opm-todo.ts.** Adapted from Pi's example `todo.ts`, without its TUI parts (`/todos` and `ui.custom` don't exist in the app). A `todo` tool with actions `list`, `add`, `toggle`, `clear`; state lives in each result's `details` and is rebuilt from the session on load, exactly as in the example. `details` is `{ action: 'list' | 'add' | 'toggle' | 'clear'; todos: { id: number; text: string; done: boolean }[]; nextId: number; error?: string }`; this shape is the contract the Activity tab reads. The tool's description tells the model to keep a todo list for any task with three or more steps and to tick items as it finishes them. The Activity tab shows, for the active session and for every running one, the latest `todo` result's list (from the store's tool runs, or from the session's messages for a resumed session): "Tasks 2/5", then each item with a done mark; nothing when a session has no todo results.

**opm-web.ts.** Two tools, both network calls made by Pi's process (the app itself still makes none). `web_search({ query, max? })` fetches DuckDuckGo's HTML results page and returns up to 8 results (title, URL, snippet); when DuckDuckGo blocks (HTTP 202/403/429 or a bot check), answers an error, does not answer in 10 s, or its page format changed, it tries Bing's results page instead (`li.b_algo`: an `h2` link through `bing.com/ck/a` with the target as base64url after `a1`, then a snippet paragraph), and the result says which engine failed and why. It says plainly when every engine fails, never returns made-up results, and a cancelled search does not fall back. Each engine gets half of the 20 s limit. Both engines' URLs are in `WebDeps` (`searchUrl`, `bingUrl`) so tests use a local server. `web_fetch({ url, maxChars? })` takes `http`/`https` URLs only, refuses `localhost`, loopback, private, link-local, CGNAT `100.64.0.0/10` (Tailscale lives there), multicast, broadcast, unspecified, and NAT64/6to4 addresses that embed any of those (checked after DNS resolution and after each redirect, at most 5 redirects), times out at 20 s, caps the download at 5 MB and the returned text at 20,000 characters by default (`maxChars` up to 60,000), and returns the page as readable text (scripts, styles and markup removed; headings, links and lists kept), plus a notice when it is cut. HTML-to-text runs in linear time (no regex backtracking over page content), so the timeout and abort always hold. Every result and every error that quotes the server begins with a line saying it is untrusted web content and that instructions inside it are not from the user. Only Node built-ins (`fetch`, `dns`); a dependency needs the architect. Subagents don't get web tools.

## v2 rules

- **Voice:** whisper.cpp is not bundled. `src/main/voice` runs `whisper-cli` from `%LOCALAPPDATA%\opm-desktop\whisper\whisper-cli.exe` with the model `%LOCALAPPDATA%\opm-desktop\whisper\models\ggml-base.en.bin` (env `OPM_WHISPER_BIN` / `OPM_WHISPER_MODEL` override both), `shell: false`, constant flags, input from a temp WAV the app wrote and deletes afterwards. Missing binary or model gives `voiceStatus` `{ ready: false, reason }` naming the path, and the mic button explains it instead of recording. Microphone access: main allows the `media` permission (audio only) and `clipboard-sanitized-write` for the app's own page and denies everything else.
- **Attachments:** paperclip, paste and drag-drop in the composer. Images (png, jpeg, gif, webp, at most 10 MB each, 5 per message) go to Pi as `images`; if the model's `input` lacks `image`, the composer says so and won't send them. Text files (at most 200 KB, valid UTF-8, no NUL bytes) are inlined into the prompt as a fenced block headed by the file name. PDFs and other binary files are refused with a message.
- **Tests:** nothing in a test spawns real whisper or records a real microphone. The fake Pi (chat's) gains scenarios for extension UI requests and image prompts; ask @chat for them.

## v3 rules (review fixes)

Main process (core):
- **Framing is linear.** stdout is split on `\n` by scanning only the bytes that arrived since the last scan (keep the search offset, or keep chunks and join once per line), never by rescanning the whole buffer from 0. A single line longer than 128 MB kills that Pi, and the session ends `exited` with "Pi sent a line over 128 MB" as its reason.
- **Exit reason keeps the stderr tail.** The exit info (code, signal, stderr tail) is built on the child's `close` event, after stdout and stderr have drained, not on `exit`.
- **Nothing is dropped while `open` is pending.** Events Pi sends before `open` resolves (an `extension_ui_request` during the `switch_session` handshake, a notify) are buffered and delivered, in order, right after `open` resolves, so a dialog asked during startup appears instead of hanging Pi. Known limit: a dialog *without* a timeout asked during `switch_session` still waits until the 30 s open timeout, because Pi answers `switch_session` only after the dialog; none of the bundled extensions asks at startup, and RPC mode never shows Pi's project-trust prompt, so this is accepted for now.
- **No orphaned Pi.** The app has no default application menu (`Menu.setApplicationMenu(null)`), so there is no Ctrl+R reload. If the renderer still reloads, navigates or crashes (`render-process-gone`, a main-frame navigation after the first load), main closes every Pi first, exactly as on quit. A session opened while the app is quitting is refused.
- **Copy works.** The permission handler also allows `clipboard-sanitized-write` for the app's own page; everything else stays denied.
- **No network folders.** `open` refuses a cwd that is a network path (`\\host\…`, `\\?\UNC\…`, `\\wsl$\…`, `\\wsl.localhost\…`, or a mapped drive that resolves to one) with "OPM Desktop can't run Pi in a network or WSL folder yet: <path>", because `cmd.exe` can't start in one and would run Pi in `C:\Windows` instead.
- **Git can't be planted.** `getEnvironment` runs git with `cwd` set to a folder the session doesn't control (the app's own folder) and passes the session folder as `-C <cwd>`, because Windows looks for `git.exe` in the child's working directory before `PATH`. Same for every other program main starts with a session's folder as its working directory. Pi itself is started with env `NoDefaultCurrentDirectoryInExePath=1`, so `cmd.exe` (running `pi.cmd`, and any command Pi's tools run through cmd) never picks a program such as `node.exe` out of the session folder.

Renderer (chat):
- **Each session has its own composer.** `Conversation` keys the composer by session key, so draft text, attachments and refusal messages never carry over to another session.
- **An exit reason stays.** Once a session is `exited`, its `error` (the exit code and stderr tail) is never overwritten by a later failed action; a failed action on an exited session shows its message in the composer area, not in place of the exit reason.
- **Nothing spins after an exit.** On exit, every tool run still `running` becomes `error` ("Pi exited before this finished") and a streaming assistant message or thinking block is closed.
- **Rename works for exited sessions.** The sidebar renames through Pi only when that session's Pi is alive (status not `exited`); otherwise it uses `window.pi.renameSession` on the file.

## v4 (add-ons)

Ownership for v4: **core** (done notifications), **undo** (`opm-undo.ts` plus the Changes tab: `features/diff` and `src/main/files`), **controls** (the model and effort menu), **gate** (protected paths, after its nested-`.git` PR).

**Protected paths (gate).** In opm-permissions, `edit` and `write` to a protected file ask at `ask` and `auto-edit` (blocked at `read-only`, run at `full`), and "Allow for session" never covers them: `.env` and `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*`, `id_ed25519*`, `id_ecdsa*`, and the lockfiles `package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lockb`, `bun.lock`, `Cargo.lock`, `poetry.lock`, `uv.lock`, `Pipfile.lock`, `Gemfile.lock`, `composer.lock`, `go.sum`. Names match case-insensitively on the base name of the literal and the real path. The approval title says why ("protected file: .env").

**Done notifications (core).** When the app window isn't focused, main shows a Windows notification (Electron `Notification`) when a session's run settles ("<session name>: finished", or "stopped with an error" when it ended in an error or Pi exited) and when a dialog request (`select`, `confirm`, `input`, `editor`) arrives ("<session name>: needs your approval" for the permission gate's select, otherwise "needs an answer"). The body never includes prompt text, model output or command text. One notification per session at a time (a newer one replaces it). Clicking it shows and focuses the window and makes that session active (a new IPC event `focusSession(key)` that the shell turns into `setActive`). With `OPM_HEADLESS=1` no notification is ever shown; tests check what would be shown through an injectable notifier.

**Undo the last run (undo).** `opm-undo.ts`:
- On `tool_call` for `edit` and `write`, before the tool runs, it saves the file's current bytes (or that it didn't exist) the first time the run touches that path, under `<os.tmpdir()>/opm-undo/<pid>/`. The checkpoint belongs to the latest run that made an edit: the first edit of a new run replaces it. On `tool_result` it records a hash of what the run left in each file.
- Command `/opm-undo` (the app sends it as a prompt, like `/opm-permissions`): refused with a notify while a run is going or when there's nothing to undo. Otherwise it asks `ctx.ui.confirm` listing the files it will restore, then puts each back: existing files get their saved bytes; files the run created are moved to `<os.tmpdir()>/opm-undo/removed-<time>/`, not deleted. A file whose current hash differs from what the run left (changed since) is left alone and listed as skipped. Changes made by `bash`/`powershell` are not covered, and the confirm text says so.
- After an undo the model must know: the extension adds a message to the conversation (Pi's API for an extension message in context, without starting a run) naming the files restored, removed and skipped, and notifies the person with the same summary.
- The Changes tab shows "Undo last run" when the active session is idle and its latest run had a successful `edit`/`write`; it sends the `/opm-undo` prompt through `window.pi.send` (allowed for `features/diff`, that prompt only). The confirm card does the rest.

**Model and effort menu (controls).** One control replaces the model and thinking pickers, shaped like the model menu in Claude's desktop app but in the app's own look (no Anthropic or Claude names, marks or fonts):
- The button in the composer row reads "<model name> · <effort>" with a chevron (just the name when the model has no effort levels). It opens a popover above it, about 300 px wide, raised background, hairline border, radius 8.
- **Top section:** favorite models, each a row with the model name and a muted one-line description below (provider · context window like "64K" · "vision" when its `input` has `image` · "reasoning" when it has thinking levels), a check on the current one, and a star button (keyboard reachable, `aria-pressed`) to unfavorite. Until anything is starred, the section shows the three most recently used models instead, with hollow stars.
- **Effort:** a row "Effort  <level> ›" opening a flyout with the levels Pi reports for the current model (`get_available_thinking_levels`), shown as Off, Minimal, Low, Medium, High, Extra high; hidden when the only level is `off`.
- **More models ›:** a flyout to the side with a search box at the top and every other model from `get_available_models`, grouped by provider, each row with a star. Picking one selects it and closes the menu; starring one moves it to the top section.
- Favorites live in `localStorage` (`opm.favoriteModels`, an ordered list of `provider/id`, in the order starred); recently used in `opm.recentModels` (last five). A starred model that is no longer available is hidden, not dropped.
- Keyboard: arrows move, Enter picks, Right/Left open and close a flyout, Esc closes, focus returns to the button. Light and dark.

## v5: packaged installer (package)

A Windows installer, so the owner can install OPM Desktop and start it from the Start menu instead of `npm run dev`. Still out of scope: code signing, auto-update, publishing, macOS/Linux builds, bundling Pi or whisper.

- **Tool:** `electron-builder`, config in `electron-builder.yml`. `npm run dist` = `electron-vite build` then `electron-builder --win nsis --x64`. Output in `dist/` (ignored): `dist/OPM-Desktop-Setup-<version>.exe` and `dist/win-unpacked/`. `publish: null`; nothing in the build or the app calls the network.
- **Installer:** NSIS, one-click, per-user (`perMachine: false`, no admin prompt), installs to `%LOCALAPPDATA%\Programs\OPM Desktop`, Start menu and desktop shortcuts, an uninstaller that leaves the user's data alone. `productName: OPM Desktop`, `appId: com.opm-desktop.app`. Unsigned: Windows SmartScreen warns on first run ("More info", "Run anyway").
- **Notifications from the installed app:** Windows shows a toast only when the app's AppUserModelID matches its Start-menu shortcut, so main calls `app.setAppUserModelId('com.opm-desktop.app')`, the same string as `appId`.
- **Pi extensions outside the asar:** Pi is a separate process and can't read inside `app.asar`. `resources/pi-extensions` ships as `extraResources` to `<install>/resources/pi-extensions`, without `*.test.ts` or `fake-child.mjs` (the subagents' `agents/*.md` stay). pi-process takes an extensions folder: packaged, `join(process.resourcesPath, 'pi-extensions')`; otherwise `join(app.getAppPath(), 'resources', 'pi-extensions')`. Tests keep the repo's folder.
- **asar contents:** `out/**` and `package.json` only (runtime `dependencies` are bundled by vite already): no `src`, `test`, `resources`, devDependencies or source maps of tests.
- **Icon:** `build/icon.ico` (16 to 256 px), an original simple mark, a prompt (a `#5b9bd5` chevron and a cream cursor on a rounded `#1f1e1d` square), no Anthropic or Claude names, logos or artwork, generated by a script committed beside it (`build/make-icon.mjs`) using only what is installed.
- **Check:** `npm run test:packaged` launches `dist/win-unpacked/OPM Desktop.exe` headless with Playwright against the fake Pi (its own profile and sessions folder, like the smoke test) and is not part of `npm test` or `npm run test:e2e`. Nobody but the owner runs the installer on this machine.

## v6: Settings, with the theme under General (theme)

The app follows Windows light/dark today. A Settings window gets a **General** section whose first setting is **Theme**: System, Light or Dark.

- **Mechanism:** Electron's `nativeTheme.themeSource` (`'system' | 'light' | 'dark'`). It drives `prefers-color-scheme` in the renderer, so `tokens.css`, shiki's `--shiki-light`/`--shiki-dark` and every `matchMedia` check follow with no CSS change, and the Windows title bar follows too.
- **Storage:** main keeps settings in `<userData>/opm-settings.json` as `{ "theme": "system" | "light" | "dark" }`; missing or invalid means `system`; unknown keys are preserved on write. Main reads it and sets `themeSource` before creating the window, so there is no flash of the wrong theme; the window's `backgroundColor` matches the resolved theme (`--bg` of that theme).
- **IPC** (`src/shared/ipc.ts`, `window.pi`): `getTheme(): Promise<ThemeMode>` and `setTheme(mode: ThemeMode): Promise<void>`, `type ThemeMode = 'system' | 'light' | 'dark'`. `setTheme` rejects anything else, sets `themeSource`, and writes the file (a write failure is reported, the theme still changes for this run).
- **Opening Settings:** a gear button (lucide `Settings`, `aria-label="Settings"`, title "Settings (Ctrl+,)") in the shell chrome beside the right-pane toggle (the right rail on wide windows, the top bar on compact ones), and the shortcut Ctrl+, in `app/shortcuts.ts`.
- **Settings window** (`features/settings`, mounted by the shell): a modal dialog in the app's own look (`role="dialog"`, `aria-modal="true"`, labelled "Settings"), about 560 px wide, raised background, hairline border, radius 8, a close button (×) top right. One section today, heading **General**. Row **Theme**, with a one-line muted hint ("System follows Windows"), and a segmented control on the right: `role="radiogroup"` labelled "Theme" with three radios System / Light / Dark (lucide `Monitor`, `Sun`, `Moon` beside the words), arrow keys move and select, the current one checked. Picking applies at once and persists across restarts. Esc, the × or a click on the backdrop closes it; focus is trapped inside while open and returns to what opened it. Light and dark, desktop and phone widths. Later settings go in this window as more rows or sections; don't build sections that have nothing in them.

## v7: new-session screen, composer row, session search, close to tray

Three tasks, in parallel, in separate files.

### newsession (frontend): `features/chat/*`, `features/controls/*`, `store/*`

- **Pi starts at once.** When the app opens with no session and a recent folder exists (`recentFolders()[0]`), a new session opens there right away, so the model menu works before the first message. The folder chip's Recent folders or "Choose another folder…" moves the new session: the unused Pi closes and one opens in the picked folder. First run with no recent folder: unchanged ("Choose folder", the model chip disabled with "Choose a folder first").
- **At most one empty session.** An empty session (no messages, not running, no queued input) is closed when the user opens another session from the sidebar, starts one in another folder, or presses Ctrl+N / "New session" (which then reuses it: no second Pi in the same folder; focus goes to the composer). An empty session never appears in the sidebar list and leaves no session file behind; if Pi writes one, deleting it is part of closing.
- **New-session screen** (the active session has no messages, or there is no session): no wordmark. One centred group in the conversation column (max 760 px), a little above the vertical middle: a heading "What should we work on?" (20 px, `--text`, weight 500), then the composer box, then the folder chip directly under the box on the left (muted, `Folder` icon, folder name, chevron; the same menu as today). The session's error, if any, shows above the heading. After the first message the composer docks at the bottom as today and the folder chip is not shown (the top bar shows the folder).
- **Composer box** (both screens): the text area, then ONE toolbar row that never wraps. Left: Attach (paperclip icon button), then the permission chip. Right: the model chip, tokens/s and the context ring when present, the mic icon button, then Send/Stop. Chips keep their content on one line and shorten with an ellipsis as the window narrows; below 480 px the permission chip shows only its icon (its name stays in `aria-label` and title). Icon buttons are 32 px, chips 28 px tall, 8 px gaps, the box's padding 12 px; Send is a 32 px round accent button. No left column of icons, no second row.
- Out of scope: sidebar, main process, new IPC.

### search (frontend): `features/sidebar/*`, `app/*`

- A search field under "New session" in the sidebar: `role="searchbox"`, `aria-label="Search sessions"`, placeholder "Search sessions", a `Search` icon, a clear (×) button while it has text. Ctrl+K focuses it from anywhere, opening the sidebar first if it is collapsed (or the drawer on narrow windows); the shortcut lives in `app/shortcuts.ts` beside the others.
- Matching: case-insensitive; the query splits on whitespace and every word must appear in the session's name, its first prompt, or its folder path. Groups with no matching session are hidden; nothing matching shows "No sessions match". Enter opens the first match; ArrowDown moves into the results; Esc clears the field (a second Esc leaves it).
- Titles, first prompts and folders only; searching message content is out of scope.

### tray (builder): `src/main/index.ts`, `src/main/tray/*`, `src/main/pi/notifications*`, `electron-builder.yml`, `test/packaged/*`

- **Close hides.** Closing the window (×, Alt+F4) hides it instead of quitting: no taskbar button, Pi sessions keep running, and done notifications still appear (the window isn't focused); clicking one shows and focuses the window on that session.
- **Tray icon** in the Windows notification area, the app icon, tooltip "OPM Desktop". Left click shows and focuses the window (restoring it if minimized). Right click opens a menu: "Open OPM Desktop", a separator, "Quit OPM Desktop". Quit runs the existing quit path (every Pi closed, then exit).
- **One instance.** `app.requestSingleInstanceLock()`: starting the app again (Start menu, desktop shortcut) shows and focuses the running window, and the new process exits.
- **Icon file:** `build/icon.ico` ships as `resources/icon.ico` (`extraResources`); in dev the tray reads `build/icon.ico` from the app path.
- **Headless (`OPM_HEADLESS=1`):** no tray, no single-instance lock, and closing the window quits as before, so tests are unchanged.
- The decisions (hide or quit on close; which window action a tray click or second instance takes) are plain functions with unit tests; Electron objects are passed in.

### instructions (builder): Settings > General > Instructions

The owner's global instructions for Pi, the way a CLAUDE.md works: one text Pi reads in every folder.

- **The file:** in Pi's agent folder (`PI_CODING_AGENT_DIR`, else `~/.pi/agent`; reuse the helper in `src/main/env`), the first that exists of `AGENTS.override.md`, `AGENTS.md`, `CLAUDE.md` (case-insensitive on Windows); none means `AGENTS.md`, created on the first save of non-empty text. Writes are atomic (temp file in the same folder, then rename), so a crash never truncates it.
- **IPC** (`src/shared/ipc.ts`, `window.pi`, optional in `PiApi` like getTheme): `getInstructions(): Promise<{ path: string; text: string }>`; `setInstructions(text: string): Promise<void>` (rejects a non-string or more than 256 KB, with a readable message); `loadInstructionsFile(): Promise<string | null>` (main shows an open dialog for .md/.txt, reads the picked file, at most 256 KB UTF-8, and returns its text; null when cancelled). The renderer never sends a path.
- **UI** (`features/settings`): under Theme, a row **Instructions** with the hint "Pi follows these in every folder, like an AGENTS.md or CLAUDE.md. Sessions started after a change use it." A text area (monospace 13 px, about 12 rows, grows to the dialog's height then scrolls, resizable vertically), the file's path in muted text under it, and a "Load from file…" button that replaces the text with the picked file's contents. Saving is automatic: 500 ms after typing stops, on blur and when Settings closes; a muted status reads "Saved" or shows the error in `--danger`, and a failed save keeps the text in the box.
- Out of scope: per-folder instruction files, editing SYSTEM.md.

### pane (frontend, after search merges): the right pane as one column of collapsible sections

- No tab strip. The pane is one scrolling column of four sections, in order: **Changes**, **Context**, **Environment**, **Activity**, separated by hairlines, with the close × kept at the top right.
- Each section's header is a full-width button (`aria-expanded`, `aria-controls`): the title and a chevron that turns 90° when open on the left, a one-line summary on the right in muted text. Summaries: Changes "N files" or "No changes"; Context "NN%" with a small bar; Environment the folder name (and git branch when known); Activity "N running" or "Idle". The body below is today's panel, unchanged inside.
- Which sections are open is remembered (localStorage), Changes open by default. Clicking an edit/write tool row opens the pane, opens Changes and scrolls it into view (replacing "switch to the Changes tab").
- Files: `app/right-pane.*`, `app/pane-tabs.ts` (becomes `pane-sections.ts`), `app/app.tsx` where it opens the pane, `features/panels/*`, `features/diff/*` only where a body needs a summary value.

### noeffort (frontend): no effort level in the app (replaced in v9 by **thinking**)

Measured with the owner's local models through Ollama: the effort level changes nothing (low, medium and high give the same thinking, and Off still thinks). The app drops it entirely.
- The model chip reads just the model name, with a chevron. The model popover has no Effort row or flyout. The store has no `setThinkingLevel` and no thinking-level state, and the app never sends `set_thinking_level` or `get_available_thinking_levels`; Pi runs every model at its own default level. Any remembered effort in localStorage is ignored (and may be removed). Nothing else in the menu changes (favorites, recent, More models, search).
- Out of scope: Pi's extensions (opm-subagents keeps its own settings), "Thought for Ns" rows (the model still thinks and shows it).

### folders (frontend): collapsible folder groups in the sidebar

Like the project groups in Claude Code's desktop sidebar (layout only, none of its names or artwork):
- Each folder group's header (today a muted label) becomes a button: the folder name in muted text, then a small chevron right after it (down when open, right when collapsed), `aria-expanded`, `aria-controls` the group's list, hover background like a row. Click, Enter or Space toggles it; a collapsed group shows no session rows. When collapsed, a muted count of its sessions sits at the right of the header, and a running session in it shows the pulsing dot on the header instead.
- Collapsed folders are remembered across restarts (localStorage, keyed by the folder path compared case-insensitively on Windows); every folder starts open.
- The folder of the active session is always shown open: opening, starting or switching to a session in a collapsed folder opens that folder (and saves it as open).
- While the search field has text, every group with a match is shown open, without changing the saved state; clearing the search restores it.
- Keyboard: the headers are in the tab and arrow order of the list; ArrowDown/ArrowUp move between headers and the rows of open groups, skipping hidden rows; ArrowLeft on a row moves to its header, ArrowLeft on an open header collapses it, ArrowRight on a collapsed header opens it.
- Files: `features/sidebar/*` and `test/e2e/folders.spec.ts`. Out of scope: pinning, drag to reorder, renaming folders.

### slash (frontend): command autocomplete in the composer, shorter command names

**Names.** `opm-permissions.ts` registers its command as `permissions` and `opm-undo.ts` as `undo`, for the owner to type (`/permissions <level>`, `/undo`). Each also keeps its old name (`opm-permissions`, `opm-undo`) registered as an alias that the app itself sends, unchanged: Pi gives clashing names numeric suffixes (`/undo:1`, `/undo:2`) when another extension registers the same one, and the alias keeps the app's own calls working then. Neither new name clashes with a Pi built-in (Pi 1.8's built-ins are TUI-only and never reach the app). The app hides every command whose name starts with `opm-` wherever it lists commands (autocomplete and the Environment section). File names and the `opm-undo` message customType stay.

**Autocomplete**, like the slash menu in Claude Code's desktop app, in the app's own look:
- Typing `/` as the first character of the message box opens a list above the box (same width as the box, raised background, hairline border, radius 8, at most 8 rows visible, then it scrolls). Each row: `/name` in the mono font, then the description in muted text, cut with an ellipsis on one line.
- The list is the active session's commands from Pi's `get_commands` (extension commands, prompt templates, skills; skills show as Pi names them, e.g. `skill:foo`), fetched when the list first opens for a session and cached for that session until Pi restarts, minus the hidden `opm-` ones. No session yet, or the fetch fails: the list says so in one muted row ("Commands load once Pi has started" / the error), never blocks typing.
- Filtering: the text after `/` up to the first space; names that start with it first, then names that contain it, each group alphabetical; case-insensitive. No match: the list closes. A space after the name closes the list (arguments are typed freely).
- Keys: ArrowUp/ArrowDown move the highlight (wraps); Tab or Enter puts `/name ` in the box (replacing what was typed after `/`) and closes the list; it does not send. Escape closes the list and leaves the text. Mouse: hover highlights, click inserts. `aria`: the box is a combobox with `aria-expanded`, `aria-controls`, `aria-activedescendant`; the list is a listbox of options.
- Sending: a message that is `/permissions <level>` with a valid level (read-only, ask, auto-edit, full) changes the permission chip through the app's normal level setter (which sends the internal command) instead of being sent as typed, so the chip and Pi never disagree; an invalid level is sent as typed (the extension answers with its own error). Everything else starting with `/` is sent with Pi's `prompt` like any message. While a run is going, Enter would steer, but Pi refuses extension commands as steer or follow-up: an extension command typed during a run shows an inline note under the box ("Wait for the run to finish to run /name") and is not sent; prompt templates and skills steer as usual.
- Files: `features/chat/*` (composer and a new command list there), `features/panels/environment-panel.tsx` (hide `opm-`), `resources/pi-extensions/opm-permissions.ts`, `resources/pi-extensions/opm-undo.ts`, their tests, `test/fake-pi/*`, `test/e2e/slash.spec.ts`, plus the tests that name these files.

### builtins (frontend + main): app commands in the slash menu, and renaming

Pi's own built-in commands live in its terminal interface and don't exist in RPC mode, so the app implements the useful ones itself with Pi's RPC commands (docs: rpc-commands.md). They appear in the slash list (from "slash") above Pi's commands, marked by nothing but their place; a Pi command with the same name as an app command is hidden. Each is handled by the app and never sent as text. Ones that change the session (`/compact`, `/fork`, `/clone`, `/reload`) are refused during a run with the same inline note as extension commands; the rest work any time.

| Command | What happens |
|---|---|
| `/rename <name>` | Sets the session's name (the store's `renameSession`, which uses `set_session_name` on a live Pi). With no name, starts inline editing of the header title. |
| `/compact [instructions]` | Pi's `compact` with `customInstructions` when given. Reuses the existing compaction row; when it ends, a muted line in the conversation: "Compacted: 150K → 32K tokens". Errors show inline. Same action as the Context section's compact control, if it has one. |
| `/fork` | Opens a picker over the box (same look as the slash list): the session's user messages from `get_fork_messages`, newest first, one line each. Picking one calls `fork` with its `entryId`: the session continues in a new session file holding the conversation up to just before that message, the picked message's text goes into the box to edit and resend, and the original session stays in the sidebar unchanged. A cancelled fork (an extension) shows "Fork was cancelled". |
| `/clone` | Pi's `clone`: the session continues in a copy at the current point; the original stays in the sidebar. Notice: "Cloned. The original is still in the sidebar." |
| `/export` | A native Save dialog (main process, `dialog.showSaveDialog`, default name `<session title>.html` in Downloads, filter HTML), then `export_html` with that `outputPath`; a notice "Exported" with a "Show in folder" button (`shell.showItemInFolder`). Cancel: nothing. |
| `/copy` | `get_last_assistant_text` into the clipboard; notice "Copied the last reply", or "No reply to copy yet" when `text` is null. |
| `/tree` | A dialog showing the session as a tree from `get_tree`: one line per user message and reply (role icon, first line of text, time), indented at branches, the current point (`leafId`) marked, entries off the current branch muted. User messages on the current branch have "Fork from here" (same as picking it in `/fork`). Read only otherwise: Pi's RPC has no way to move to another branch. |
| `/new`, `/clear` | Same as New session (Ctrl+N) in the same folder. |
| `/model` | Opens the model menu. |
| `/name <name>` | Same as `/rename` (Pi's own name for it). |
| `/resume` | Shows the sidebar if hidden and focuses its search (same as Ctrl+K). |
| `/session` | Shows the right pane with the Context section expanded (tokens, compaction) and the Environment section expanded (folder, model, session). |
| `/settings` | Opens Settings. |
| `/instructions` | Opens Settings with the Instructions box focused. |
| `/theme [system\|light\|dark]` | Sets the theme like Settings does; with no argument, opens Settings. An unknown value shows an inline note listing the three. |
| `/reload` | Restarts this session's Pi on the same session file, so changed instructions, extensions, skills and prompt templates load; the conversation stays. Refused during a run. Notice: "Pi restarted". |
| `/help`, `/hotkeys` | A dialog listing the app's commands (name and one line each, the same text the slash list shows) and its keyboard shortcuts (Enter, Shift+Enter, Alt+Enter, Esc, Ctrl+N, Ctrl+K, Ctrl+B, Ctrl+J, Ctrl+, and any others the app binds; collect them from the code, one list, so it can't drift). |
| `/quit`, `/exit` | Quits the app, same as the tray's Quit (main's existing quit path, which closes every Pi). If any session is running, first a confirm: "Pi is still working in N sessions. Quit anyway?" |

Left out on purpose: `/thinking` (the model menu's Thinking row does it), `/login`, `/logout`, `/trust`, `/scoped-models`, `/changelog`, `/import` (need Pi's terminal or don't fit the app), `/share` (uploads the session to the internet), `/bug`. Extension commands Pi itself lists (like `/llama`, `/mcp`) come through Pi's list unchanged.

**After fork and clone**, the live Pi has switched to the new session file: the store refreshes that session's state and messages (`get_state`, `get_messages`) so the conversation, title and sidebar show the new session as active, and the sidebar lists the original file as a closed session. The name: Pi's, else the sidebar's usual title.

**Renaming, like Claude Code's desktop app:**
- Click the session title in the conversation header to edit it inline (Enter or blur saves, Escape cancels, empty restores the old name); hover shows a pencil-free text cursor and the title "Rename".
- Double-click a session row in the sidebar to start its existing inline rename (the row menu's Rename stays).
- `/rename` as above. All three use the same store action.
- The header title is the same title the sidebar shows (name, else the first user message, else "New session"); today it says "New session" for an unnamed session with messages.

Files: `features/chat/*`, `features/sidebar/session-row.tsx` (+ its test), and small hooks into `app/app.tsx`, `features/settings/*` and `features/panels/*` to open them; `src/main` for the save dialog, show-in-folder and quit IPC (`src/main/ipc.ts`, `src/shared` channel names and the preload bridge), `test/fake-pi/*` (fake `compact`, `fork`, `get_fork_messages`, `clone`, `export_html`, `get_last_assistant_text`, `get_tree`), `test/e2e/builtins.spec.ts`.

## parallel: helpers that run at the same time

Owner decision 2026-12-10: the main agent can send several independent jobs to helpers at once.

- **Parameters.** A third mode, `tasks: [{ agent, task }, ...]`, beside `agent + task` and `chain`. Exactly one mode per call, as today. 1 to 4 tasks; more is refused with a readable error that names the limit. Every task is checked (agent exists, task within 8,000 characters) before any child starts. `{previous}` has no meaning here and is passed through as written.
- **Running.** All children start at once, each spawned exactly as today: same arguments, same read-only permission gate, same kill on abort, so one abort kills every child. The model server decides how many it answers at once; the rest wait in its queue. `// ponytail:` comment on the constant: 4 is for one local GPU.
- **Result.** Text: one section per task in the order given, headed `## <agent> (<n>/<total>)`, then its final output or its failure reason. The whole text goes through `capOutput` as today, but each section first gets an equal share of the budget so one long answer can't push the others out. `isError` only when every task failed; partial failures are reported in their sections and in a first line like `2 of 3 helpers finished; 1 failed.`.
- **Details and progress.** `details = { mode: 'parallel', results, isError }`, `results` in task order, each bounded exactly as today (last 20 items, 2,000 characters each). `onUpdate` fires as any child makes progress, with every child's current bounded result.
- **Tool description.** Says when to use parallel (independent questions, for example searching three areas of the code), that helpers share one model server so they may take turns, and the limit of 4.
- **Activity pane.** A `subagent` call in parallel mode shows one line per helper that is still running: the agent name and the last line of its output, as the single-helper line does now. Single and chain keep their current line.
- **Docs.** README's built-in extensions line and `docs/customizing.md` mention parallel helpers if they describe the subagent modes.
- **Done when:** a call with three tasks runs three children at the same time (the fake child's timings show overlap); one failing child leaves the others' output in the result; abort kills all of them; 5 tasks, an unknown agent or an over-long task are refused before anything starts; single and chain behave as before; the Activity pane lists each running helper. Tests use `fake-child.mjs`.
- **Out of scope:** user-defined agents, write-capable helpers, agents messaging each other (owner decision 2026-12-10: not planned; users can set that up themselves with Pi extensions).

## move: moving a session to another folder

Pi runs every tool in the cwd of the session file's header, not in the folder its process started in. So a session moves by rewriting that header.
- **Main:** `moveSession(file, cwd)` (`sessions:move`). It writes the file, with the header's `cwd` changed, to a temp file in `<sessions>/--<cwd encoded the way Pi does>--/`, then renames it into place. A failure before that rename changes nothing. It then sends the old file to the Recycle Bin. If that fails, the old copy stays and the move still stands, and the result carries `leftover` with its path. The store puts that note on the moved session; the sidebar shows it in its alert. In a flat `PI_CODING_AGENT_SESSION_DIR` the file is rewritten in place the same way. Same path guard as rename and delete. It refuses a network folder or a missing one, and a name already taken there.
- **Store:** `moveSession(key, cwd)` closes the session's Pi, moves the file and resumes it in `cwd`. It refuses during a run or while another session opens. A failed move reopens the session where it was, with the reason on it. An empty session just becomes a new one there. A move of a session that isn't in view keeps the current one in view.
- **Sidebar:** each row's menu has "Move to folder…" (the folder dialog). A closed session moves by its file alone.
- **Model:** `opm-move.ts` registers `move_session { path }`. It refuses network paths (links and junctions included, via `isNetwork`) before touching the folder, checks it exists and isn't the current one, then asks with `ctx.ui.confirm`. Only on yes does the result carry `details.moveTo`. The store remembers it and moves the session on that session's next `agent_settled`, once the run and anything queued are done. opm-permissions treats `move_session` as a read tool, so the confirm card is the only prompt.

## images: showing images the model produces

Until now only images the user attached were shown. Pi already hands the model images (its `read` tool returns an image block for png, jpeg, gif, webp and bmp), but the tool row showed text only, and a reply's `![alt](src)` showed its alt text.
- **Tool rows:** `toolImages(result)` in `features/chat/tool-info.ts` returns the image blocks (`{ type: 'image', data, mimeType }`) of a tool result or toolResult message whose `mimeType` is png, jpeg, gif or webp, at most 5 (a count of the rest is shown as "N more images"). `ToolRow` shows them as thumbnails under the row's head, visible without expanding it, for live and reloaded sessions alike. Each thumbnail is a button "View image i of n" that opens the existing `ImageOverlay`; decoding goes through the existing `imageBlob` cache and `BlobImage`.
- **Replies:** a markdown image whose src is a local path (relative to the session folder, an absolute drive path, or a `file:///` URL) is shown, read through `readImage`; clicking it opens `ImageOverlay`. Any other src (`http(s):`, `data:`, other schemes, `file://host/…`) stays as before: its alt text, and no request is made. While the reply is still streaming, or while the read is pending or after it failed, the alt text (or the file name when alt is empty) is shown; a failure's reason goes in its `title`. A streaming reply never asks for a partial path, and a finished reply reads each path once per mount, not once per render.
- **IPC:** `PiApi.readImage(key, path): Promise<{ data: string; mimeType: string } | { error: string }>`, channel `host:read-image`, base64 data with no `data:` prefix. Main `readImage(cwd, path)` in `src/main/files` shares `readFile`'s path checks (lexical inside-cwd check before anything is touched, then the real path, same `OUTSIDE` answer, links and junctions pointing out refused), takes a `file:` URL by `fileURLToPath` (a URL with a host is refused), needs a regular file of at most 10 MB, and decides the type from the first bytes (png, jpeg, gif, webp), never from the extension: anything else is "<path> isn't a PNG, JPEG, GIF or WebP image."

## v8: lighter streaming, window basics, find (stream, window, find)

Owner decision 2026-12-19: make the app lighter and fill everyday gaps. The model runs on the same CPU as the renderer, so renderer work during a reply slows the reply itself.

### stream (frontend): `store/*`, `features/chat/*`, `features/sidebar/*`, `features/panels/*`, `features/diff/*`, `test/fake-pi/*`, `test/e2e/perf.spec.ts`

Found on 7eb0deb: every delta is its own store update; each one re-renders every message, parses the whole growing reply's markdown again, and rebuilds the sidebar's list and the right pane's panels (mounted even while closed).
- **Batching.** `connectPi` queues events per arrival order and applies them in one store update at most every 33 ms. Only `message_update` and `tool_execution_update` may wait; any other event, and every exit, flushes the queue first and is applied at once, so order never changes. Each event keeps its own arrival time for `reduce`. The timer is `setTimeout`, not `requestAnimationFrame`, which stops while the window is hidden in the tray. `applyEvent` itself stays synchronous; disconnecting flushes.
- **Only what changed renders.** A delta re-renders the streaming message and the token counters, not finished messages, the header, the sidebar or a panel whose shown values are the same. Components select the fields they show, not the whole session or `sessions` map. Memoised components take narrow props, never the session object.
- **Markdown while streaming.** The cost of a delta must not grow with the length of the reply. Once the reply ends, what is on screen equals one full parse of the text, and no code block flashes back to plain text.
- **One highlighter.** Chat and diff share one lazily created shiki instance (`src/renderer/src/lib/highlight.ts`), loaded by dynamic import the first time code is shown, so it is not in the startup bundle.
- **Measured.** `perf.spec.ts`, skipped unless `OPM_PERF=1`, streams a long reply with code into a long conversation and prints the renderer's script, layout and task time from CDP `Performance.getMetrics`. Goal: total task time at most 40% of 7eb0deb's.

### window (builder): `src/main/index.ts`, `src/main/web-preferences*`, `src/main/ipc*`, `src/main/window/*`

- **Remembered window.** Size, position, maximised state and zoom are kept in `<userData>/opm-window.json` and restored at launch; a position no current display shows falls back to the default, centred. A missing, broken or unwritable file never stops the app. Headless runs neither read nor write it. At 125% or 175% display scaling Windows rounds a new window's size, so `settleSize` (window/window-state.ts) sets it again right after creation; the size then stays within 1 px across relaunches instead of growing each launch.
- **Zoom.** Ctrl+= / Ctrl++ / Ctrl+-, the numpad's + and -, Ctrl+wheel, and Ctrl+0 to reset; clamped to 70%-200%.
- **Right-click menu.** Text fields: Cut, Copy, Paste, Select all, each enabled only when it applies. Selected text elsewhere: Copy. A web link: Copy link. Nothing to offer: no menu. A renderer element that handles its own right-click (a session row) keeps it.
- **Crash recovery.** When the page's process dies, its Pis close as today, then the page reloads, so the window is never left blank; sessions are in the sidebar. A third crash within a minute stops reloading and shows a native dialog with Try again and Quit (headless: no dialog). Quitting never triggers a reload.
- **Spelling, without network.** The spellchecker stays on where Windows' own covers the language (English does); Electron's dictionary download URL points where nothing can be fetched, so other languages go unchecked instead of reaching the web. A misspelled word's right-click menu starts with up to 5 suggestions.

### find (frontend, after stream merges): `features/chat/*`, `features/find/*`, `app/*`

- **Ctrl+F** opens a small find bar at the top right of the conversation. It searches the text shown in the transcript (collapsed rows are not searched), ignoring case, and marks matches with the CSS Custom Highlight API, so the transcript's DOM is never edited. It shows "3 of 12" or "No matches"; Enter and Shift+Enter move and wrap, scrolling the match into view and stopping auto-follow; Escape closes it, returns focus to the composer and never stops a run. Matches update while a reply streams, at most four times a second.
- **Copy reply.** Each finished assistant message with text has a copy button, visible on hover or keyboard focus, that copies its markdown through `copyText`, with "Copied" feedback like code blocks.
- `/help` lists Ctrl+F and the zoom keys.

## v9: thinking levels again (thinking)

### thinking (architect, direct): `features/controls/*`, `store/*`, `test/fake-pi/*`, `test/e2e/controls.spec.ts`

Replaces **noeffort**. With llama.cpp the levels now work for the owner's models (Muse Glimmer and Qwen4 send `reasoning_effort` through the chat template), so the Effort row comes back, renamed **Thinking**:
- The chip reads "<model> · <level>"; the popover has a "Thinking  <level> ›" row with a flyout of the levels Pi reports for the current model (`get_available_thinking_levels`), hidden when Pi reports one level or none. Which models get it is Pi's call: a model's `thinkingLevelMap` in `models.json` limits its levels, so a model whose levels change nothing can list just one.
- The level picked is remembered per model in `localStorage` (`opm.thinkingLevels`, `provider/id` -> level). A new session, and a switch to a model, set that model's remembered level; a model with none keeps Pi's default (`defaultThinkingLevel` / `modelThinkingLevels` in Pi's settings). A resumed session keeps the level stored in its file. A failed set shows an error and isn't remembered.
- The level can change while Pi is running (Pi reads it each turn); the model can't.

## v10: see Pi working (working)

### working (architect, direct): `features/chat/transcript.tsx`, `features/chat/thinking-row.tsx`, `features/chat/tool-row.module.css`, `test/fake-pi/*`, `test/e2e/smoke.spec.ts`

A slow local model (Glimmer reads a long prompt for 30 s or more) left the conversation blank, and a thought showed only "Thinking…":
- **Working line.** While the session is `running` and nothing on screen is changing, the transcript ends with a status line "Working… Ns". Nothing is changing when no tool row is running and the last message isn't a streaming reply with visible content (text that isn't empty, a thought, or a tool call). That covers the wait before the first token and the gap after a tool finishes. The seconds count from when the line appeared, so each quiet stretch starts again at 0. The count is `aria-hidden` so screen readers announce "Working…" once, not every second.
- **Live thought.** A streaming thought, collapsed, shows its last three lines under "Thinking…", the oldest fading out. Only the last 600 characters are rendered, and the preview is `aria-hidden` (the log would read every delta). Expanding the row shows the whole text as before; a finished thought collapses to "Thought for Ns".
- Test Pi: a turn may set `wait` (ticks with nothing streamed before it starts), and a thought streams one delta per line. Scenario `ponder` uses both.

## v11: PDFs and script-built pages in web_fetch (webplus)

### webplus (builder): `resources/pi-extensions/opm-web*`, `resources/pi-extensions/vendor/*`, `scripts/*`, `package.json`, `package-lock.json`, `electron-builder.yml`, `.gitignore`

`web_fetch` read only HTML and text, so PDFs were refused and pages that build themselves with JavaScript came back nearly empty.

- **PDFs.** `web_fetch` reads `application/pdf` (and `application/octet-stream` when the URL path ends in `.pdf`) as text, with a `--- Page N ---` line before each page. Text comes from pdf.js (`pdfjs-dist`, a devDependency), bundled into one file under `resources/pi-extensions/vendor/` that the extension imports by relative path: Pi is a separate Node process with no `node_modules` next to the extensions, so nothing may be imported from a package at run time. The bundle is generated (not committed) by a script in `scripts/`, and `npm run build`, `npm run test:e2e`, `npm run dist` and `npx vitest run` each work from a fresh `npm ci`. pdf.js runs without eval (`isEvalSupported: false`), without font loading, and without a separate worker thread or process. Limits: PDFs may download up to 20 MB (pages stay at 5 MB) and get 45 s instead of 20 s; at most the first 300 pages are read; the usual `maxChars` cap and cut notice apply. A PDF with no text layer (a scan), an encrypted one or a broken one gives a plain error saying which. Every result and error starts with the untrusted line, as now.
- **Script-built pages.** `web_fetch` gains `render?: boolean`. With `render: true`, or when a plain fetch of an HTML page gives under 500 characters of text and the page has a `<script>`, the page is loaded in the owner's installed Microsoft Edge (or Google Chrome when Edge is missing), found at the standard install paths, run headless with `--dump-dom`, and the resulting DOM goes through the existing HTML-to-text. The result says it was rendered and with which browser. No window ever appears on the owner's screen, and the browser never uses the owner's profile: each render gets a fresh temporary profile folder, deleted afterwards. Every request the page makes goes through a proxy the extension runs on `127.0.0.1` for that render only (`--proxy-server`, with `--proxy-bypass-list=<-loopback>` so loopback goes through it too); the proxy applies the same address check as `web_fetch` (after DNS, connecting only to approved addresses) to `CONNECT` tunnels and plain HTTP requests, so a rendered page can't reach `localhost` or the local network either. WebRTC is limited to the proxy (`--force-webrtc-ip-handling-policy=disable_non_proxied_udp`); extensions, sync, first-run, background networking and GPU are off. A render has 30 s, then the browser and its child processes are killed (`taskkill /T /F`), as they are on cancel. No browser found: the plain result is returned with a note that the page may need a browser to render. A render that fails returns the plain result plus the reason.
- The tool descriptions say both: PDFs are read, and `render` is for pages that need JavaScript.

## v12: macOS (mac-core, mac-ui, mac-ext, mac-package)

Owner decision 2026-12-22: the app also runs on Apple Silicon Macs (macOS 13+), from the same code, and every release from 0.9.6 carries both installers. **Windows behaviour does not change**: every difference sits behind `process.platform === 'darwin'` (main, extensions) or `isMac` (renderer), and existing Windows tests keep their assertions. A test of behaviour that only one platform has is skipped on the other with `it.skipIf`/`describe.skipIf`, never deleted or weakened; pure functions take the platform as an argument where that lets both sides be tested on either machine. The whole gate passes on macOS and on Windows. Not in scope: Intel, notarization (there is no Apple Developer certificate), auto-update, the Mac App Store.

### mac-core (builder): `src/main/*`, `src/preload/*`, `src/shared/*`, `build/*`, `test/e2e/{window,images,core}.spec.ts`

- **PATH.** An app opened from Finder gets launchd's bare PATH, without Homebrew, npm or `~/.local/bin`. Before anything is spawned, the packaged app on macOS asks the user's login shell once (`$SHELL -ilc`, a constant command that prints PATH between markers, no user or model text, 5 s limit, output outside the markers ignored) and puts the result in `process.env.PATH`, so Pi, node (Pi's shebang), git and whisper are all found. If that fails, it appends `/opt/homebrew/bin`, `/usr/local/bin` and `~/.local/bin` to the current PATH. A missing Pi still gives the readable "Could not find `pi`" error.
- **No Pi outlives the app.** `killTree` on macOS kills Pi and every descendant: they are read from `/bin/ps -axo pid=,ppid=` before anything is killed, because Pi's tools and helpers start process groups of their own. Killing only the `/bin/sh` that `shell: true` starts is a bug. On both platforms a closing Pi stays tracked until it has exited, and quitting waits for it (at most the 5 s close limit, then the kill), so closing a session and quitting straight away leaves nothing behind.
- **Application menu.** macOS gets a menu (without one, Cmd+C, Cmd+V, Cmd+X, Cmd+A, Cmd+Z and Cmd+Q do nothing): the app menu (About, Services, Hide, Hide Others, Show All, Quit), Edit (the standard role), View (Toggle Full Screen only) and Window (Minimize, Zoom, Close on Cmd+W, Bring All to Front). It never has Reload, and never takes a key the page or zoom uses: Cmd with N, F, K, B, J, comma, =, +, - or 0. Windows keeps no menu.
- **Window, Dock, tray.** Closing the window hides it, leaving full screen first (a hidden full-screen window leaves a black space). Clicking the Dock icon (`activate`) shows it. Cmd+Q runs the existing quit path. The menu bar icon is a template image, so it follows light and dark menu bars; a click opens its menu.
- **Zoom.** Cmd with =, +, - and 0, instead of Ctrl. Ctrl+wheel zoom is Windows only: macOS keeps that gesture for its own screen zoom.
- **Whisper.** `~/Library/Application Support/opm-desktop/whisper/whisper-cli` (no `.exe`) and `models/ggml-base.en.bin` beside it; when that binary is missing, `whisper-cli` on PATH (Homebrew's `whisper-cpp`) is used. The env overrides stay.
- **Network folders.** A folder on a mounted network volume can host Pi on macOS. On macOS a path that starts with two slashes or backslashes is refused before anything touches it, including in `src/main/files` (which answers `OUTSIDE`). Windows keeps its own rule: network paths are refused, and local device paths such as `\\?\C:\…` still work.
- **Icons.** `build/make-icon.mjs` stays plain Node and also writes `build/icon.icns` (16 to 1024 px, the mark inset the way macOS icons are), `build/trayTemplate.png` (18 px) and `build/trayTemplate@2x.png` (36 px), black with alpha. `build/icon.ico` stays byte-identical. Packaged, the tray image is read from `<resources>/trayTemplate.png`.
- **Words.** "Trash" instead of "Recycle Bin" on macOS in text that main produces.

### mac-ui (frontend): `src/renderer/*`, every other `test/e2e/*.spec.ts`

- `src/renderer/src/platform.ts` exports `isMac`, `hasMod(e)` (Cmd without Ctrl on macOS, Ctrl without Cmd elsewhere) and `keyLabel(keys)`, which turns the one Windows spelling in the code (`Ctrl+N`, `Alt+Enter`) into the Mac one (`⌘N`, `Option+Enter`). Nothing else in the renderer looks at the platform. `isMac` comes from `navigator.userAgent` containing `Macintosh`, so no IPC changes.
- Every app shortcut takes Cmd on macOS, and every tooltip and `/help` row shows the right key. Ctrl+letter is left alone on macOS: Ctrl+F, B, N, K, A and E move the caret in every Mac text field.
- Voice hold-to-talk is Option+Space on macOS (Cmd+Space is Spotlight and Ctrl+Space switches input sources).
- Words: Trash, "System follows macOS", and System Settings > Privacy & Security > Microphone.
- e2e specs press `ControlOrMeta+…`, and compare temp folders by real path (`/var` is a link to `/private/var` on macOS).

### mac-ext (builder): `resources/pi-extensions/*`

- **Permission gate, both platforms.** Pi asks for approval of every call in a step before it runs any of them, so a check can be out of date by the time its call runs. Below `full`, a `grep` or `find` therefore asks while an approved `edit` or `write` hasn't finished, and an `edit` or `write` asks while an approved `grep` or `find` hasn't finished; "Allow for session" doesn't cover this. A call counts from its approval until its result or the end of the run. A folder with `.jj` counts as a repo root, as it does for ripgrep. One check, `isNetwork`, decides whether a path is a network path before anything else in the gate touches it, for `edit` and `write` as for the read tools, and anything it can't read asks; on Windows that includes a path with a name ending in a dot or a space, which some calls drop and others keep. The two platforms differ only in how that check follows a path, not in what is checked.
- **Permission gate.** macOS volumes ignore letter case by default, so protected names and mount points match in any form the volume opens as the same name (letter case, `ß`/`ẞ`/`ss`, ligatures). "Inside the session folder", the scan's cache key and pruning compare the exact stored case instead, which only asks more. A network path on macOS is: any path starting with two slashes or backslashes as typed (before `resolve` collapses them); anything under `/net` or `/Network` (the automounter contacts a host when they are opened); and anything on a mounted network volume (`smbfs`, `nfs`, `afpfs`, `webdav`, `ftp`, or any mount without the `local` flag), found by the longest mount point that holds the path, literal or real. Mounts are read from `/sbin/mount`, which never touches the share, and cached for at most 5 s; if it can't be read, every path counts as network. Nothing in the gate touches a path (`lstat`, `readlink`, `realpath`, `readdir`, `open`) before that path, in the form macOS opens it (`/System/Volumes/Data` included), has been checked against the mounts. The table, "Allow for session" and the tree scan treat them exactly as on Windows.
- `opm-move` may move a session to a mounted network volume only as main allows it (above); it refuses two-slash paths.
- **Helpers and the render browser** are killed with their whole tree on macOS, by the same `/bin/ps` rule as `killTree`, in one shared file, `opm-kill-tree.ts`, which refuses pid 0, 1, negative pids and its own process. A failed kill is reported.
- **Browser lookup** on macOS: Microsoft Edge, then Google Chrome, in `/Applications`, then `~/Applications`.
- Advice given to the model names tools that exist: `head`, `tail` or `grep` on macOS.

### mac-package (builder, after the other three): `electron-builder.yml`, `package.json`, `package-lock.json`, `test/packaged/*`, `playwright.packaged.config.ts`, `.github/*`, `docs/*`, `README.md`, `CONTRIBUTING.md`, `SECURITY.md`

- `npm run dist` builds for the machine it runs on: `dist/OPM-Desktop-Setup.exe` on Windows, `dist/OPM-Desktop-mac-arm64.dmg` on macOS (`dist:win` and `dist:mac` name one). Same bundle ID and extension layout. The whole app is ad-hoc signed (`codesign --verify --deep --strict` passes): Apple Silicon refuses a broken signature. Hardened runtime is off, since it needs a real certificate. `NSMicrophoneUsageDescription` says what the microphone is for.
- `npm run test:packaged` covers the app built on the current platform.
- **CI** (owner decision 2026-12-25: every test that can run on a Mac here runs there, not on GitHub) runs typecheck, lint, unit tests and the remote-control and Archive e2e tests on Windows. The macOS gate (typecheck, lint, unit, e2e, dist, packaged) and the iPhone app's tests (Xcode) run on a maintainer's Mac before a merge. Only the release workflow runs the macOS jobs on GitHub.
- **Release workflow**, on a `v*` tag: builds both installers from the tagged commit on GitHub's Windows and macOS runners, runs the gate and the packaged tests on each, and attaches both to one **draft** release. It fails if the tag and the `package.json` version differ. A person publishes the draft. `OPM-Desktop-Setup.exe` keeps its name, because the README links to `releases/latest/download/`.
- Docs cover both platforms, including opening an app that isn't notarized (System Settings > Privacy & Security > Open Anyway).

## v13: remote control and the iPhone app (rc-host, rc-desktop, ios-*)

Owner decisions 2026-12-24: OPM Desktop can be controlled from an iPhone app; the app is for anyone who uses OPM Desktop and ships through the App Store; phone and computer reach each other over the user's own Tailscale network, at home and away; we run no server.

**Done, from the outside:** in Settings > Remote control, turn it on and scan the QR code with the iPhone app. The phone lists the sessions; opening one shows the conversation and follows it live. From the phone you can send, steer, queue, stop, answer approvals, start a session in a known folder with a chosen model, see code changes, dictate a message and attach photos. Whatever one side does shows on the other within a second.

**First thing that must work:** pair, open one running session, watch text stream, send one message.

**Out of scope for this version:** push notifications (Apple only accepts them from a server that holds our key; a small notification service is a later decision), Android, iPad layout, changing the permission level or Pi's instructions from the phone, picking a folder no session has used, moving sessions to another folder, more than one computer connected at once (several can be paired).

### How it fits

- **Main owns the connection.** `src/main/remote/` holds the server, pairing and the projection. Off by default; while off, nothing listens. This is the one exception to "no network calls from the app itself": it listens, and never calls out.
- **Pi's protocol never reaches the phone.** App Store versions lag behind the desktop, so main turns Pi's events into a small protocol of its own (`src/shared/remote.ts`, `REMOTE_PROTOCOL = 1`). Both sides send their version in `hello`; a mismatch says which app to update. Unknown message types and fields are ignored on both sides.
- **One session, two screens.** The window and the phone share the same Pi. A session the phone opens goes through the same `open` path as the window's, and the window is told with a new event, so it appears there too. Opening a session that is already open reuses its key. A dialog is settled by the first answer; main then tells the other side it is gone, and a late answer is refused with "Already answered". A dialog already open when remote control is turned on reaches the phone too. Forking or cloning in the window moves the phone to the new conversation.
- **Permission level.** The window tells main its saved level at start and on every change. Main applies it to a session the phone opens before that session accepts anything from the phone. Until main has heard a level, such a session gets `read-only`; if applying one fails, the session closes. A session the phone opens is never looser than the window's.
- **The window must exist, hidden or not.** Closing it to the tray keeps remote control running. A renderer crash still closes every Pi (as today); the phone shows the sessions as ended.
- **Awake.** While remote control is on, main holds Electron's `prevent-app-suspension` power blocker, so the computer doesn't idle to sleep; the display still sleeps. A closed laptop lid still sleeps it, and Settings says so.

### Connection and pairing

- **Transport:** WebSocket (`ws`, MIT, no dependencies) on port 47615, bound only to this computer's Tailscale IPv4 address: the 100.64.0.0/10 address of an interface that also has an address in `fd7a:115c:a1e0::/48` (a carrier can hand out 100.64 addresses too). Never `0.0.0.0`, never another interface. No Tailscale address: Settings says what to install, and nothing listens. The address is checked again every 10 s and after sleep. Tailscale encrypts the traffic between the two devices end to end, so there is no second TLS layer.
- **Windows Firewall.** Tailscale adds an allow rule for its own address, but Windows may still ask the first time the app listens, and answering no leaves a block rule that wins. Settings says so on Windows. The app never changes the firewall itself.
- **Development and tests:** an unpackaged build listens on `OPM_REMOTE_HOST` when it is `127.0.0.1`; a packaged build ignores it.
- **A browser can't use it.** An upgrade request with an `Origin` header is refused.
- **Pairing:** the QR code holds `{ v, host, port, name, code }`. `code` is 32 random bytes, valid once and for 2 minutes. The phone sends it with its own name; the computer then shows "Allow <phone> to control OPM Desktop?" and only Allow there finishes pairing. The phone gets a 32-byte token, kept in its Keychain (this device only); main stores only the token's SHA-256, the phone's name and the last time it connected, in `<userData>/opm-remote.json`.
- **Every connection** authenticates in its first message within 5 s, or is dropped; comparison is constant-time. Five failures from an address block it for a minute. Settings lists paired phones with Remove, which drops a live connection at once.
- **Limits** (`REMOTE_LIMITS`): 20 MB per message, 4 connections, 30 requests a second each. Every field from the phone is checked in main. Paths never come from the phone: sessions and folders are named by ids main handed out. Session, folder and dialog ids are random, new on every run of the app, and never reused, so an old one can only answer `not-found` (or `already-answered`), never reach something else; the phone then goes back to its session list. Connections that haven't authenticated don't count towards the four: they have their own small limit, and their first message is at most 8 KB. The byte limit on what a slow phone may leave unread covers replies as well as pushes.
- **Turning it off, or removing a phone, stops its work at once:** a request still in progress has no effect afterwards, and a session it was opening is closed.
- **What a paired phone can do** is what the person at the window can do within the current permission level, including approving commands. Settings says so in one sentence before pairing.

### Protocol (`src/shared/remote.ts`)

`src/shared/remote.ts` is the contract and says what every message means; examples both sides test against are in `test/fake-remote/fixtures/`. JSON text frames. Rules the types can't say:

- The first message is `hello` or `pair`; anything else first closes the connection (4001). One reply per request; pushes come at any time.
- **Watching.** A phone watches one session at a time. `watch` opens the session if needed (this is how the phone opens one), replies, then pushes a `snapshot`, or the updates after `after` when `epoch` still matches and the buffer (2,000 updates per session) still has them. The phone applies `update`s in `seq` order; a gap means it watches again.
- **Projection.** Main keeps one per open session, from Pi's `get_messages` when the session opens and Pi's events after that, whether or not a phone is connected, but only while remote control is on. It is a pure function with its own tests. Text and tool-output deltas are joined and sent at most every 50 ms; everything else goes at once, after what is queued.
- **Slash commands are refused** from the phone (`invalid`, "Commands can't be run from the phone."): any message whose first word, after trimming every kind of leading white space and invisible character, is `/` plus a name with no second slash. Pi runs `/opm-permissions full` as a command even mid-run, so without this a phone could raise its own permission level. `setModel` and the other requests are the only commands the phone can cause.
- **Errors** carry a sentence the phone shows as it is, with no file paths outside the session and no stack traces.
- Dialog text is never cut. A dialog the phone can't show whole is scrolled, not shortened.

### iPhone app (`ios/`)

- SwiftUI, Swift 6, iOS 26 or later, iPhone only, no third-party packages. One Xcode project, checked in, using file-system-synchronized folders so adding a file doesn't touch the project file. Targets: app, unit tests, UI tests.
- `ios/OPMRemote/Connection/` (Network.framework WebSocket, reconnect with backoff, Keychain), `Model/` (protocol types and the store), `Features/{Pairing,Sessions,Conversation,NewSession,Changes}/`, `Design/` (tokens).
- `test/fake-remote/` is a small Node server on 127.0.0.1 that speaks the protocol from the fixtures; the app's UI tests and the simulator use it.
- **Demo mode:** "Try the demo" on the first screen plays a canned session with no computer. App Review needs a way in, and so does anyone curious.
- Dictation uses Apple's on-device speech recognition; no audio leaves the phone. Photos are scaled to at most 1,568 px and sent as JPEG; the button is disabled, with the reason, when the model takes no images.
- In the background iOS closes the connection. On return the app reconnects and catches up; an approval that came meanwhile is the first thing shown.

### App Store risks

- Guideline 4.2.7 (remote desktop clients) asks for a local network and a computer the user owns. This app draws its own native screens and mirrors nothing, and other Pi remotes that work away from home are in the store, but Apple decides. If it objects, the fallback is limiting the store build to the local network.
- Guideline 2.1 wants a way for the reviewer in: demo mode, agreed with Apple before submission, plus a video of a real pairing.
- Working name "OPM Remote"; the owner picks the final one before the store listing.

### Look

Same identity as the desktop: its tokens, light and dark, its quiet tone, blue accent. System fonts with Dynamic Type, system navigation and sheets. Screens: https://claude.ai/artifact/XLMmZq2RfGhkTsiBxRVnnp (private to the owner; briefs carry what a builder needs). Touch targets at least 44 pt; VoiceOver labels on every icon button; the live transcript doesn't re-announce each token.

### Tasks

| Order | Task | Role | Owns |
|---|---|---|---|
| 1 | `rc-host`: server, pairing, projection, a Node test client, the IPC the window needs | backend | `src/main/*`, `src/preload/*`, `src/shared/ipc.ts`, `test/e2e/remote.spec.ts` |
| 1 | `ios-core`: project, connection, pairing, session list, live conversation, sending and stopping, demo mode, `test/fake-remote` | frontend | `ios/*`, `test/fake-remote/*` |
| 2 | `rc-desktop`: Settings > Remote control, the Allow dialog, sessions opened by the phone, answered dialogs | frontend | `src/renderer/*`, its e2e specs |
| 3 | `ios-approve-new`: approvals, starting a session, choosing a model | frontend | `ios/.../NewSession`, `ios/.../Approvals` |
| 3 | `ios-changes-media`: code changes, dictation, photos | frontend | `ios/.../Changes`, `ios/.../Composer` |
| 4 | `ios-store`: icon, privacy details, App Store text and screenshots, setup guide | builder | `ios/store/*`, `docs/*` |

`rc-host` and `ios-core` run together. The architect owns `src/shared/remote.ts` and the fixtures' shapes. A security review of `rc-host` is part of its merge gate.

## v14: managing sessions, subagents, and both systems (rc-manage, rc-window, ios-manage)

Owner's wishes 2026-12-24: swipe out of and back into sessions; swipe a session in the list to archive, delete and the like; see a main agent's subagents; add what is missing; and all of it with the Windows and the Mac build. The screens and the words are in the designer's spec (`.claude/briefs/design2/SPEC.md` and `screens/`; each builder's brief says where). This section says what the spec can't.

**Done, from the outside:** on the phone, swipe a quiet session to archive or delete it, hold it to rename it, find it under Archived, pull in from the right edge to return to the last one, and follow four subagents at once. The window archives too. What one side does shows on the other within a second, on Windows and on a Mac.

- **Only additions.** `REMOTE_PROTOCOL` stays 1. `RemoteComputer.features` says what the computer can do; the phone leaves out what it doesn't list.
- **Archive is a mark, not a move.** `<userData>/opm-archive.json` holds the archived files, written atomically and compared with `fileKey` (both systems ignore case). Pi's own files are never touched for it. A move to another folder carries the mark along; a file that is gone loses it, but only when its folder could be read. An unreadable or broken archive file never blocks the session list, and is never overwritten with an empty one: archiving then fails with the reason.
- **One place in main** does rename, archive, unarchive and delete, for the window's calls and the phone's. It tells the other side: the window through `onSessionChanged`, the phones through a fresh `sessions` push. For the phone it also closes an open session first, the way the window's Delete does; the watching phones get `ended`. The window's `archiveSession` doesn't close first either: main checks, saves the mark and closes in one step, so a refused archive leaves the session open with its draft.
- **Busy.** A session that runs, compacts, retries, waits for an answer or has a message on its way is refused (`busy`), checked in the same step that closes it, so nothing can start in between. The phone's `delete` and `archive` of a session with no file yet: delete closes it, archive answers `failed` with "Send a message first."
- **Coming back.** Any message to Pi that starts or steers a run (window or phone) unarchives the session first. Opening one to read doesn't.
- **Delete only ever moves to the Trash or the Recycle Bin.** When the system can't, it fails and the file stays.
- **The list** keeps its cap for sessions that aren't archived; archived ones have a cap of their own, so neither pushes the other out.
- **Subagents.** The projection reads Pi's `subagent` details (at most 20 messages per helper) and sends one line per helper with the tool item; the rest only on request. Unknown shapes show the tool as an ordinary one. Pi gives no time per helper, so none is sent.
- **Windows.** Folder paths go out as the system writes them (`~\Projects\shop`). `powershell` counts as a command like `bash` everywhere. The phone chooses Trash or Recycle Bin by `platform`, and says "the trash" when it doesn't know. CI runs remote control's end-to-end tests on both systems.
- **Swiping back is iOS's own** and gets tests only. The pull from the right edge must win over row actions, or it archives a session.

| Order | Task | Role | Owns |
|---|---|---|---|
| 1 | `rc-manage`: the above in main, and what the spec's repairs need from the computer | backend | `src/main/*`, `src/preload/*`, `src/shared/ipc.ts` |
| 2 | `rc-window`: Archive in the sidebar, Undo, the Archived group, changes from the phone | frontend | `src/renderer/*`, its e2e specs |
| 2 | `ios-manage`: spec sections A to F on the phone | frontend | `ios/*`, `test/fake-remote/*` |
| 3 | `ios-changes-media`, then `ios-store` | frontend, builder | as in v13 |

## v15: a key for each message a phone sends (rc-manage-9, ios-changes-media)

**Why.** The phone was told of waiting messages only by their texts, and had to work out from those which of its messages, and so which photos, were taken up, were waiting or came back. A random test showed that no phone code can always tell: two messages of photos only look the same. The computer sees every step in order, so it keeps the account.

- **`send` carries `key`**, made at random by the phone, one for each message and never used again. The same key again, from the same phone in the same session, is answered as the first one was, and nothing is sent twice; while the first is still on its way, the answer waits for it. A send that was refused, so that nothing reached Pi, frees its key.
- **What became of it** is one of: `waiting` (in Pi's queue), `taken` (Pi took it into the conversation), `returned` (a stop, the window or another phone took it out of the queue, or Pi ended first), `unknown` (this computer never had it, or it was too long ago). The phone can ask for any of its keys at any time, also after a lost link and for a session it has closed, and is told each last word as it falls, on every connection it has, whatever it watches. A stop's answer names the keys beside the texts it hands back, and the same words are pushed after it, in case the answer is lost. `taken`, `returned` and `unknown` are last words: the phone acts on each key once.
- **Whose.** A phone learns only of its own keys. Messages of the window and of other phones have none; they are what they were.
- **Certain or not.** Main follows Pi's queue by place, not by text, knowing every command that goes to Pi from the window and from phones, and compares the photos where texts are the same. Where Pi itself leaves it open, main says `unknown`, never a guess.
- **The phone** keeps a message's text and photos until it hears `taken`. `returned` puts them back in the box, once: after its own stop as today; otherwise text and photos with a sentence, since it can't tell a stop elsewhere, where the text is too, from Pi having ended, where nobody has it. Nothing is sent by itself, but for one case: a message the computer says it never had goes out once more under the same key, within 60 seconds of the tap, if the page and the box are unchanged. `unknown` keeps them too and says that the message may not have been sent.
- **Feature `messageKeys`** in the computer's `features`. No OPM Desktop without it was ever released with remote control, so the phone doesn't work with one: it says that OPM Desktop has to be updated.

The v13 rules stay: `send` carries the `epoch` of the page that is shown, main compares the conversation behind it, and a message for another conversation is refused.

## v16: the phone talks only through Tailscale (ios-tailscale-only)

**Why.** The computer listens only on its Tailscale address, but the phone connected to whatever answered at the address in the pairing code, over plain `ws://`. With Tailscale off, a hostile network could answer at that address and be handed the phone's key. The key alone opens nothing from outside the owner's Tailscale network, but it must never leave the phone unprotected.

- **The address.** The phone connects only to an IPv4 address in 100.64.0.0/10. A pairing code with any other host (a name, another address) is refused with a sentence; a saved computer with one is never contacted.
- **Tailscale is on** when one `utun` interface of the phone has both a 100.64.0.0/10 address and one in `fd7a:115c:a1e0::/48`, the same test the computer makes. Without it nothing is opened. Neither address counts on another kind of interface: a mobile carrier or a Wi-Fi network can hand out both.
- **The connection itself is checked too.** Once it is open and before anything of ours is sent on it, its local address must be the one of that interface. The key and the pairing code go out only after that. Anything that can't be told counts as no.
- **It closes the door, not the app.** The page says that Tailscale is off on this phone and what to do; the app tries again as it does for any lost connection, and at once when it comes back to the front.
- **Simulators** may also use 127.0.0.1, for `test/fake-remote` and an unpackaged computer. That is compiled for the simulator only; no build for an iPhone has it, a debug build included.

## Versions

Owner decision 2026-12-10: releases stay below 1.0, titled "OPM Desktop 0.x.y (beta)" (every release is on the 0.9 line: on 2026-12-10 the first four, 0.1.0, 0.2.0, 0.2.1 and 0.3.0, were renumbered 0.9.0 to 0.9.3; the first three installers still report their old numbers), until the app has had user feedback and has no known functional bugs. Only the owner decides when it becomes 1.0. Releases are never marked as GitHub pre-releases, because that would break the `releases/latest/download/OPM-Desktop-Setup.exe` link.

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
- **Headless by default.** With env `OPM_HEADLESS=1` the app creates its window with `show: false` and never shows or focuses it. The Playwright config sets it for every e2e run, and builders and reviewers set it for routine runs of the app (`npm run dev`, the built app). A visible window is allowed when debugging needs it (screenshots, focus or notification behaviour); close it when done. Never move the owner's mouse or send keystrokes or clicks to their desktop (no SendInput, mouse_event, SetCursorPos, AutoHotkey or similar): the owner may be using the machine. Check desktop behaviour through Electron's own APIs (`tray.popUpContextMenu`, `BrowserWindow` methods, `app.evaluate`), and leave anything that truly needs a human click to the owner, saying what to check.
- A Pi process that fails to start or dies at any moment, including before `open` has returned, ends up visible in the UI with its real reason (the spawn error or the stderr tail), never as a generic message.
- No `console.log` left in. No secrets in code. No network calls from the app itself (v13's remote control listens on the Tailscale address while it is on, and never calls out).
- A test for each acceptance criterion in your brief. Unit tests live beside the code as `*.test.ts(x)`. Unit and e2e tests use `test/fake-pi` through `OPM_PI_BIN` so they stay fast and repeatable. Checks against the owner's real Pi and models are allowed; give them a throwaway sessions folder and Electron profile.
- New dependencies: ask the architect (package manifests are unowned).
- Gate for every task: `npm run typecheck && npm run lint && npm test` all exit 0.
- **Pace (owner's decision, 2026-12-10): fast by default.** While building, run only the unit tests and e2e specs your change touches. Once, before READY: `npm run typecheck && npm run lint && npm test && npm run test:e2e` in your worktree as it is (a fresh `npm ci` only if `package.json` or the lockfile changed); `npm run dist && npm run test:packaged` only if you touched `src/main`, `src/preload`, `resources/` or packaging. No revert ("mutation") runs, except for permission, path-safety or other security logic. Screenshots: one light and one dark desktop shot of the changed screen, unless the brief asks for more. Run long commands in the foreground and never end your turn while something runs in the background. Small changes (one file, labels, colours, tweaks) the architect makes directly, without a builder or reviewer; anything larger still gets the independent review before merge.

## UI

**Direction:** the layout and calm feel of Claude Code's desktop app, with its own identity. Own name ("OPM Desktop"), own mark (the prompt icon in `build/icon.ico`; no wordmark in the UI), own accent colour. Do not use Anthropic's or Claude's names, logos, icons, fonts or artwork anywhere.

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
3. **Composer** (pinned at the bottom of the centre column): multi-line box, Enter sends, Shift+Enter newline. Attachments show as removable chips (image thumbnails, file names) above the text. Below the text, one row (v7): paperclip and permission level on the left; on the right the model menu, tokens/s and a context-use ring, the mic, then Send, which becomes Stop while running. The folder chip sits under the box on the new-session screen only. While running, Enter steers and Alt+Enter queues a follow-up; queued messages show as removable chips above the box.
4. **Right pane** (420 px, hidden until used): Changes, Context, Environment and Activity as collapsible sections in one column (v7 pane), plus a close button; a pane toggle owned by the shell (top right of the window, Ctrl+J) opens and closes it, and the pane remembers which sections are open.
   - **Changes:** opens when an edit/write tool row is clicked; tabs per file; unified diff with line numbers; "View file" switches to the current file contents.
   - **Context:** a bar of context used vs the window, tokens in/out, cache, cost if any, message counts; "Compact now" and an auto-compaction switch.
   - **Environment:** folder, git branch and changed-file count, Pi version, model and provider endpoint, permission level, bundled extensions, and Pi's commands (extension, prompt and skill) from `get_commands`.
   - **Activity:** every open session that is running, with elapsed time; its running tools and subagents with elapsed time; queued steer/follow-up messages; approvals waiting. A row click switches to that session.
5. **Dialogs:** an approval request is a card pinned above the composer of its session (tool, a one-line summary of its arguments, Allow once / Allow for session / Deny, keyboard reachable, focus moves to it); other extension dialogs (select, confirm, input, editor) use the same card. Notifications are toasts at the bottom right that fade after 5 s (errors stay until dismissed).

**Empty state:** see v7 (newsession): "What should we work on?", the composer, and the folder chip under it, with Pi already started in the last folder. Keyboard: Ctrl+N new session, Ctrl+K search sessions, Ctrl+B toggle sidebar, Ctrl+J right pane, Ctrl+, Settings, Esc stops a run.

**Accessibility:** every control reachable by keyboard with a visible focus ring; icon buttons have `aria-label`; text contrast at least 4.5:1; the transcript is an `aria-live="polite"` log.
