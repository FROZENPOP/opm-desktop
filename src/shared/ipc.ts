// IPC contract between renderer and main. Types only, plus channel names.
import type { JsonAgentSessionEvent, RpcExtensionUIRequest } from '@earendil-works/pi-coding-agent'

export type SessionKey = string

export type RpcResult<T> = { ok: true; data: T } | { ok: false; error: string }

/** Every event Pi documents. Records it does not (extension UI, extension_error) arrive as UnknownPiEvent. */
export type KnownPiEvent = JsonAgentSessionEvent
export type UnknownPiEvent = { type: string; [k: string]: unknown }
export type PiEvent = KnownPiEvent | UnknownPiEvent

export interface SessionSummary {
  file: string
  id: string
  cwd: string
  name?: string
  firstPrompt?: string
  updatedAt: number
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

/** Pi's extension UI requests (docs/rpc-extension-ui.md); they arrive through onEvent. Narrow on `method`. */
export type ExtensionUiRequest = RpcExtensionUIRequest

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

export interface PiApi {
  open(opts: OpenOptions): Promise<{ key: SessionKey }>
  close(key: SessionKey): Promise<void>
  send<T = unknown>(key: SessionKey, command: RpcCommandInput): Promise<RpcResult<T>>
  onEvent(cb: (key: SessionKey, event: PiEvent) => void): () => void
  onExit(cb: (key: SessionKey, info: ExitInfo) => void): () => void
  listSessions(): Promise<SessionList>
  renameSession(file: string, name: string): Promise<void>
  deleteSession(file: string): Promise<void>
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
  quit: 'host:quit'
} as const

export const MAX_WAV_BYTES = 10 * 1024 * 1024
export const MAX_INSTRUCTIONS_BYTES = 256 * 1024

// Message shapes, derived from the event type so only the declared package is imported.
export type AgentMessage = Extract<KnownPiEvent, { type: 'message_end' }>['message']
export type AssistantMessage = Extract<AgentMessage, { role: 'assistant' }>
export type AssistantBlock = AssistantMessage['content'][number]
export type Usage = AssistantMessage['usage']
