// IPC contract between renderer and main. Types only, plus channel names.
import type { JsonAgentSessionEvent, RpcExtensionUIRequest } from '@earendil-works/pi-coding-agent'

export type SessionKey = string

export type RpcResult<T> = { ok: true; data: T } | { ok: false; error: string }

/** Every event Pi documents. Records it does not (extension UI, extension_error) arrive as UnknownPiEvent. */
export type KnownPiEvent = JsonAgentSessionEvent
export type UnknownPiEvent = { type: string; [k: string]: unknown }
export type PiEvent = KnownPiEvent | UnknownPiEvent

export interface SessionSummary {
  /** Put away (v14): shown under Archived. Absent when not. */
  archived?: true
  file: string
  id: string
  cwd: string
  name?: string
  firstPrompt?: string
  updatedAt: number
  /** How its last run ended, when not normally, as far as the file tells (v14). */
  ended?: 'stopped' | 'failed'
}

/** Sessions that loaded, plus how many files or folders hit an I/O error (malformed or empty files are skipped, not counted). */
export interface SessionList {
  sessions: SessionSummary[]
  unreadable: number
}

/** A moved session's new file, and `leftover` when its old file couldn't go to the Recycle Bin. */
export interface MoveResult {
  file: string
  leftover?: string
}

/** What to tell the user about a move whose old copy stayed behind. `trash`: what the system calls it ("Trash" on macOS). */
export const leftoverNote = (path: string, trash = 'Recycle Bin'): string =>
  `Moved, but the old copy couldn't go to the ${trash}, so this session also shows in its old folder: ${path}`

export interface ExitInfo {
  code: number | null
  stderrTail: string
}

export interface OpenOptions {
  cwd: string
  sessionFile?: string
}

export type RpcCommandInput = { type: string; [k: string]: unknown }

/**
 * Pi's extension UI requests (docs/rpc-extension-ui.md); they arrive through onEvent. Narrow on `method`. On a question
 * (select, confirm, input, editor) `cwd` is the folder it comes from, by main: for an approval the very one that
 * opm-permissions checks against. null, or missing: not known.
 */
export type ExtensionUiRequest = RpcExtensionUIRequest & { cwd?: string | null }

/** The renderer's answer to a dialog request (select, confirm, input, editor). */
export type ExtensionUiResponse =
  | { id: string; value: string } // select, input, editor
  | { id: string; confirmed: boolean } // confirm
  | { id: string; cancelled: true } // any dialog

/** `reason` says what to install and where. */
export type VoiceStatus = { ready: true } | { ready: false; reason: string }

export interface EnvironmentInfo {
  cwd: string
  /** Absent when cwd is not a git work tree. */
  git?: { branch: string; changedFiles: number }
  piVersion?: string
  /** From ~/.pi/agent/models.json, never keys or headers. */
  providers: { name: string; baseUrl?: string; api?: string; models: string[] }[]
}

/** Electron's nativeTheme.themeSource. */
export type ThemeMode = 'system' | 'light' | 'dark'

/** The levels `/opm-permissions` takes (resources/pi-extensions/opm-permissions.ts). */
export const PERMISSION_LEVELS = ['read-only', 'ask', 'auto-edit', 'full'] as const
export type PermissionLevel = (typeof PERMISSION_LEVELS)[number]

/** Remote control (ARCHITECTURE.md v13), as Settings > Remote control shows it. */
export type RemoteHostState =
  | { status: 'off' }
  /** Listening on the Tailscale address. */
  | { status: 'on'; host: string; port: number }
  /** On, but this computer has no Tailscale address, so nothing listens. */
  | { status: 'no-tailscale' }
  /** On, but another program holds the port; tried again every 10 s. */
  | { status: 'port-in-use'; port: number }
  /** On, but listening failed for another reason, a phrase such as "permission denied (EACCES)"; tried again too. */
  | { status: 'failed'; host: string; port: number; reason: string }

export interface RemotePhoneInfo {
  id: string
  name: string
  pairedAt: number
  lastConnected?: number
  connected: boolean
}

export interface RemoteInfo {
  state: RemoteHostState
  phones: RemotePhoneInfo[]
  /** The name the phone shows for this computer. */
  computerName: string
  /**
   * The last change (a phone removed, on or off) holds, but couldn't be saved, and why: "no space left on device
   * (ENOSPC)". Until this goes, quitting would bring back what was saved before; saving is tried again on its own.
   */
  unsaved?: string
}

/** A pairing code to show as a QR code: `qr` is the JSON text of a PairingCode (src/shared/remote.ts). */
export interface RemotePairingCode {
  qr: string
  expiresAt: number
}

/** A phone that scanned the code and waits for Allow. */
export interface RemotePairRequest {
  id: string
  phone: string
}

/** A session the phone opened, for the window to adopt (it went through the window's own open path). */
export interface RemoteOpenedSession {
  key: SessionKey
  cwd: string
  sessionFile?: string
}

/** `key` when it was open here. For 'archived' and 'deleted' main has already closed its Pi: drop it, don't close it. */
export interface SessionChange {
  file: string
  key?: SessionKey
  what: 'renamed' | 'archived' | 'unarchived' | 'deleted'
  /** With 'renamed'. */
  name?: string
  /** With 'renamed' and a key, and without a name: Pi went on in another conversation, `file`, and the open session runs
   * in this folder now, which may be the same as before. null when the folder isn't known: then nothing may name the one
   * before. Comes before any question Pi asks from there. */
  cwd?: string | null
}

export interface PiApi {
  open(opts: OpenOptions): Promise<{ key: SessionKey }>
  close(key: SessionKey): Promise<void>
  /** `on`: the file of the conversation that is shown. A message (prompt, steer, follow_up) is refused when Pi went on in
   * another one. */
  send<T = unknown>(key: SessionKey, command: RpcCommandInput, on?: string): Promise<RpcResult<T>>
  onEvent(cb: (key: SessionKey, event: PiEvent) => void): () => void
  onExit(cb: (key: SessionKey, info: ExitInfo) => void): () => void
  listSessions(): Promise<SessionList>
  renameSession(file: string, name: string): Promise<void>
  deleteSession(file: string): Promise<void>
  /** Puts a session away or brings it back (v14). An open one is archived as it is, without closing it first: main
   * checks that it isn't busy, saves that it is archived and closes its Pi, in one step. When this rejects, the session
   * is still open and not archived. Optional like getTheme. */
  archiveSession?(file: string, archived: boolean): Promise<void>
  /** A session's file changed without the window asking: from a phone, or a message that brought it back. Also when the
   * window's own archive or delete closed a session that was still open: this comes instead of onExit. */
  onSessionChanged?(cb: (change: SessionChange) => void): () => void
  /** Points a closed session at another folder (see main's moveSession). */
  moveSession(file: string, cwd: string): Promise<MoveResult>
  pickFolder(): Promise<string | null>
  readFile(key: SessionKey, path: string): Promise<{ text: string } | { error: string }>
  /** An image inside the session folder (relative, absolute or file: URL); base64 data without a data: prefix. */
  readImage(key: SessionKey, path: string): Promise<{ data: string; mimeType: string } | { error: string }>
  /** Writes one extension_ui_response line to that session's Pi. */
  respondExtensionUi(key: SessionKey, response: ExtensionUiResponse): Promise<void>
  voiceStatus(): Promise<VoiceStatus>
  /** 16 kHz mono PCM16 WAV, at most 10 MB. */
  transcribe(wav: ArrayBuffer): Promise<{ text: string } | { error: string }>
  getEnvironment(key: SessionKey): Promise<EnvironmentInfo | { error: string }>
  /** A done notification was clicked: the shell makes that session active. Preload always provides it; optional so
   * test mocks of PiApi needn't. */
  onFocusSession?(cb: (key: SessionKey) => void): () => void
  /** The theme in effect (stored in <userData>/opm-settings.json). Preload always provides getTheme and setTheme;
   * optional so test mocks of PiApi needn't. */
  getTheme?(): Promise<ThemeMode>
  /** Applies at once and persists; rejects anything else, or a failed write (the theme still changes). */
  setTheme?(mode: ThemeMode): Promise<void>
  /** Pi's global instructions file in its agent folder (AGENTS.override.md, AGENTS.md or CLAUDE.md, the first that
   * exists; else the AGENTS.md a save will create) and its text ('' when none). Optional like getTheme. */
  getInstructions?(): Promise<{ path: string; text: string }>
  /** Saves atomically; rejects a non-string or more than MAX_INSTRUCTIONS_BYTES. Empty text with no file creates none. */
  setInstructions?(text: string): Promise<void>
  /** Main's open dialog for a .md/.txt file; its text (at most MAX_INSTRUCTIONS_BYTES of UTF-8), or null if cancelled. */
  loadInstructionsFile?(): Promise<string | null>
  /** Main's Save dialog for an HTML export, starting at `<name>.html` in Downloads; the chosen path, or null if
   * cancelled. Optional like getTheme (as are the three below). */
  saveHtmlDialog?(name: string): Promise<string | null>
  /** Shows an exported .html file in Explorer. */
  showInFolder?(path: string): Promise<void>
  /** Puts text on the clipboard. */
  copyText?(text: string): Promise<void>
  /** Quits the app the tray's way: every Pi closes first. */
  quit?(): Promise<void>
  /** Remote control's state and paired phones. Preload always provides the remote calls below; optional like getTheme. */
  getRemote?(): Promise<RemoteInfo>
  /** Hears every change of the state or the phones (connected or not included). */
  onRemote?(cb: (info: RemoteInfo) => void): () => void
  /** Turns remote control on or off; remembered across restarts. Resolves to the new state. */
  setRemote?(on: boolean): Promise<RemoteInfo>
  /** A new pairing code (one use, 2 minutes), replacing the last. Rejects while nothing listens. */
  remotePairingCode?(): Promise<RemotePairingCode>
  /**
   * The window's saved permission level, at start and on every change, whether remote control is on or off. A session
   * the phone opens gets it before the phone can use it; until main has heard a level, such a session is read-only.
   */
  setRemoteLevel?(level: PermissionLevel): Promise<void>
  /** A phone asks to pair: show "Allow <phone> to control OPM Desktop?" and answer with answerRemotePair. */
  onRemotePairRequest?(cb: (req: RemotePairRequest) => void): () => void
  /** That request is over (answered, timed out after 2 minutes, or the phone went away): close its dialog. */
  onRemotePairEnded?(cb: (id: string) => void): () => void
  answerRemotePair?(id: string, allow: boolean): Promise<void>
  /** Unpairs a phone and drops its connection at once. */
  removeRemotePhone?(id: string): Promise<void>
  /** The phone opened a session: add it to the store like one the window opened (its events follow). */
  onRemoteOpened?(cb: (session: RemoteOpenedSession) => void): () => void
  /** A dialog of this session was answered on the phone: remove its card. A late answer from the window is refused with
   * "Already answered". */
  onDialogSettled?(cb: (key: SessionKey, id: string) => void): () => void
  /** The phone chose a model for this session (Pi doesn't announce it): `model` is Pi's set_model answer. */
  onRemoteModel?(cb: (key: SessionKey, model: unknown) => void): () => void
}

export const Channels = {
  open: 'pi:open',
  close: 'pi:close',
  send: 'pi:send',
  event: 'pi:event',
  exit: 'pi:exit',
  listSessions: 'sessions:list',
  renameSession: 'sessions:rename',
  deleteSession: 'sessions:delete',
  archiveSession: 'sessions:archive',
  sessionChanged: 'sessions:changed',
  moveSession: 'sessions:move',
  pickFolder: 'host:pick-folder',
  readFile: 'host:read-file',
  readImage: 'host:read-image',
  respondExtensionUi: 'pi:respond-extension-ui',
  voiceStatus: 'voice:status',
  transcribe: 'voice:transcribe',
  getEnvironment: 'host:environment',
  focusSession: 'host:focus-session',
  getTheme: 'settings:get-theme',
  setTheme: 'settings:set-theme',
  getInstructions: 'settings:get-instructions',
  setInstructions: 'settings:set-instructions',
  loadInstructionsFile: 'settings:load-instructions-file',
  saveHtmlDialog: 'host:save-html-dialog',
  showInFolder: 'host:show-in-folder',
  copyText: 'host:copy-text',
  quit: 'host:quit',
  getRemote: 'remote:get',
  remoteChanged: 'remote:changed',
  setRemote: 'remote:set',
  remotePairingCode: 'remote:pairing-code',
  remotePairRequest: 'remote:pair-request',
  remotePairEnded: 'remote:pair-ended',
  answerRemotePair: 'remote:answer-pair',
  removeRemotePhone: 'remote:remove-phone',
  remoteOpened: 'remote:opened',
  dialogSettled: 'remote:dialog-settled',
  remoteModel: 'remote:model',
  setRemoteLevel: 'remote:level'
} as const

export const MAX_WAV_BYTES = 10 * 1024 * 1024
export const MAX_INSTRUCTIONS_BYTES = 256 * 1024

// Message shapes, derived from the event type so only the declared package is imported.
export type AgentMessage = Extract<KnownPiEvent, { type: 'message_end' }>['message']
export type AssistantMessage = Extract<AgentMessage, { role: 'assistant' }>
export type AssistantBlock = AssistantMessage['content'][number]
export type Usage = AssistantMessage['usage']
