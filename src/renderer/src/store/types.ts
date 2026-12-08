import type { AgentMessage, AssistantBlock, SessionKey } from '../../../shared/ipc'

export type UiMessage = AgentMessage
export type ToolCallBlock = Extract<AssistantBlock, { type: 'toolCall' }>
/** A tool-call block while it streams: `partialArgs` holds the raw argument JSON received so far. */
export type StreamingToolCallBlock = ToolCallBlock & { partialArgs?: string }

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
  cwd: string
  sessionFile?: string
  name?: string
  status: SessionStatus
  messages: UiMessage[]
  tools: Record<string, ToolRun>
  queue: { steering: string[]; followUp: string[] }
  model?: { provider: string; id: string }
  thinkingLevel?: string
  usage?: { input: number; output: number; contextWindow?: number }
  tokensPerSecond?: number
  error?: string
  /** toolCallId of the edit/write shown in the right pane; set by openDiff, cleared by closeDiff. */
  diffTarget?: string
  /** Thinking block timings, keyed by thinkingKey(message timestamp, contentIndex). */
  thinkingTimes?: Record<string, { start: number; end?: number }>
}

export const thinkingKey = (timestamp: number, contentIndex: number): string => `${timestamp}:${contentIndex}`

export function emptySession(key: SessionKey, cwd: string, sessionFile?: string): SessionState {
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
