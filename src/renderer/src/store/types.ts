import type { AgentMessage, AssistantBlock, SessionKey } from '../../../shared/ipc'

export type UiMessage = AgentMessage
export type ToolCallBlock = Extract<AssistantBlock, { type: 'toolCall' }>
/** A tool-call block while it streams: `partialArgs` holds the raw argument JSON received so far. */
export type StreamingToolCallBlock = ToolCallBlock & { partialArgs?: string }

/** An image as Pi takes it in prompt/steer/follow_up `images`: base64 without a data: prefix. */
export interface ImageContent {
  type: 'image'
  data: string
  mimeType: string
}

export type ModelInput = 'text' | 'image'

export interface ToolRun {
  toolCallId: string
  toolName: string
  args: unknown
  partialResult?: unknown
  result?: unknown
  isError?: boolean
  durationMs?: number
  state: 'running' | 'done' | 'error'
}

export type SessionStatus = 'idle' | 'running' | 'compacting' | 'retrying' | 'exited'

export interface SessionState {
  key: SessionKey
  /** The folder Pi runs in; undefined while that isn't known (see UNKNOWN_FOLDER). */
  cwd?: string
  sessionFile?: string
  /** How many times its Pi went on in another conversation by itself. What is typed belongs to one of them. */
  switches?: number
  /** The phone opened it (remote control), so the window's defaults for a new session don't apply. */
  fromPhone?: true
  name?: string
  status: SessionStatus
  messages: UiMessage[]
  tools: Record<string, ToolRun>
  queue: { steering: string[]; followUp: string[] }
  /** A message waits in this window for a Fork or Clone, or for the permission level: it isn't sent yet, and Stop gives it back. */
  holding?: true
  /** `input` from Pi's model info; absent when Pi didn't say. */
  model?: { provider: string; id: string; input?: ModelInput[] }
  thinkingLevel?: string
  usage?: { input: number; output: number; contextWindow?: number }
  tokensPerSecond?: number
  error?: string
  /** Why the latest action on an exited session failed; `error` keeps the exit reason. Shown by the composer. */
  actionError?: string
  /** toolCallId of the edit/write shown in the right pane; set by openDiff, cleared by closeDiff. */
  diffTarget?: string
  /** The latest compaction's token counts (Pi's estimate after), shown as one line until the next run starts. */
  compaction?: { before: number; after?: number }
  /** Thinking block timings, keyed by thinkingKey(message timestamp, contentIndex). */
  thinkingTimes?: Record<string, { start: number; end?: number }>
}

/** In place of a folder's name. Never the last one known: a command could be running somewhere else. */
export const UNKNOWN_FOLDER = 'Folder not known'

export const thinkingKey = (timestamp: number, contentIndex: number): string => `${timestamp}:${contentIndex}`

export function emptySession(key: SessionKey, cwd: string | undefined, sessionFile?: string): SessionState {
  return {
    key,
    cwd,
    sessionFile,
    status: 'idle',
    messages: [],
    tools: {},
    queue: { steering: [], followUp: [] }
  }
}
