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
  pickFolder(): Promise<string | null>
  readFile(key: SessionKey, path: string): Promise<{ text: string } | { error: string }>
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
  pickFolder: 'host:pick-folder',
  readFile: 'host:read-file',
  respondExtensionUi: 'pi:respond-extension-ui',
  voiceStatus: 'voice:status',
  transcribe: 'voice:transcribe',
  getEnvironment: 'host:environment',
  focusSession: 'host:focus-session',
  getTheme: 'settings:get-theme',
  setTheme: 'settings:set-theme'
} as const

export const MAX_WAV_BYTES = 10 * 1024 * 1024

// Message shapes, derived from the event type so only the declared package is imported.
export type AgentMessage = Extract<KnownPiEvent, { type: 'message_end' }>['message']
export type AssistantMessage = Extract<AgentMessage, { role: 'assistant' }>
export type AssistantBlock = AssistantMessage['content'][number]
export type Usage = AssistantMessage['usage']
