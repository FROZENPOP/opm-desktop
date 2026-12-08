// IPC contract between renderer and main. Types only, plus channel names.
import type { JsonAgentSessionEvent } from '@earendil-works/pi-coding-agent'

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
  readFile: 'host:read-file'
} as const

// Message shapes, derived from the event type so only the declared package is imported.
export type AgentMessage = Extract<KnownPiEvent, { type: 'message_end' }>['message']
export type AssistantMessage = Extract<AgentMessage, { role: 'assistant' }>
export type AssistantBlock = AssistantMessage['content'][number]
export type Usage = AssistantMessage['usage']
