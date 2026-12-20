import type { AssistantBlock, AssistantMessage, ExitInfo, KnownPiEvent, PiEvent, Usage } from '../../../shared/ipc'
import { thinkingKey, type SessionState, type StreamingToolCallBlock, type UiMessage } from './types'

type UpdateEvent = Extract<KnownPiEvent, { type: 'message_update' }>['assistantMessageEvent']

function withUsage(state: SessionState, usage: Usage | undefined): SessionState['usage'] {
  if (!usage) return state.usage
  return { input: usage.input, output: usage.output, contextWindow: state.usage?.contextWindow }
}

/** Rebuild one content block of the streaming assistant message from a delta event. */
function applyBlock(content: AssistantBlock[], e: UpdateEvent): AssistantBlock[] {
  if (!('contentIndex' in e)) return content
  const i = e.contentIndex
  const cur = content[i]
  let next: AssistantBlock | undefined
  switch (e.type) {
    case 'text_start':
      next = { type: 'text', text: '' }
      break
    case 'text_delta':
      next = { type: 'text', text: (cur?.type === 'text' ? cur.text : '') + e.delta }
      break
    case 'text_end':
      next = { type: 'text', text: e.content }
      break
    case 'thinking_start':
      next = { type: 'thinking', thinking: '' }
      break
    case 'thinking_delta':
      next = { type: 'thinking', thinking: (cur?.type === 'thinking' ? cur.thinking : '') + e.delta }
      break
    case 'thinking_end':
      next = { type: 'thinking', thinking: e.content }
      break
    case 'toolcall_start': {
      const block: StreamingToolCallBlock = { type: 'toolCall', id: e.id, name: e.toolName, arguments: {}, partialArgs: '' }
      next = block
      break
    }
    case 'toolcall_delta': {
      if (cur?.type !== 'toolCall') return content
      const prev: StreamingToolCallBlock = cur
      const block: StreamingToolCallBlock = { ...prev, partialArgs: (prev.partialArgs ?? '') + e.delta }
      next = block
      break
    }
    case 'toolcall_end':
      next = e.toolCall
      break
  }
  if (!next) return content
  const out = content.slice()
  out[i] = next
  return out
}

function replaceLast(messages: UiMessage[], m: UiMessage): UiMessage[] {
  return [...messages.slice(0, -1), m]
}

/**
 * The only place Pi events become state. Pure: `now` (ms) is the time the event arrived, supplied by the caller.
 * Unknown or irrelevant events return the same state object.
 */
export function reduce(state: SessionState, event: PiEvent, now: number): SessionState {
  const e = event as KnownPiEvent
  const live = (status: SessionState['status']): SessionState['status'] =>
    state.status === 'exited' ? 'exited' : status
  switch (e.type) {
    case 'agent_start':
      return { ...state, status: live('running'), error: undefined, compaction: undefined }
    case 'agent_settled':
      return { ...state, status: live('idle') }

    case 'message_start':
      return { ...state, messages: [...state.messages, e.message] }
    case 'message_update': {
      const last = state.messages.at(-1)
      if (last?.role !== 'assistant') return state
      const ev = e.assistantMessageEvent
      const message: AssistantMessage = { ...last, content: applyBlock(last.content, ev) }
      let thinkingTimes = state.thinkingTimes
      if (ev.type === 'thinking_start' || ev.type === 'thinking_end') {
        const k = thinkingKey(last.timestamp, ev.contentIndex)
        const start = ev.type === 'thinking_start' ? now : (thinkingTimes?.[k]?.start ?? now)
        thinkingTimes = { ...thinkingTimes, [k]: ev.type === 'thinking_start' ? { start } : { start, end: now } }
      }
      return { ...state, messages: replaceLast(state.messages, message), usage: withUsage(state, e.usage), thinkingTimes }
    }
    case 'message_end': {
      const last = state.messages.at(-1)
      const messages = last?.role === e.message.role ? replaceLast(state.messages, e.message) : [...state.messages, e.message]
      if (e.message.role !== 'assistant') return { ...state, messages }
      const seconds = (now - e.message.timestamp) / 1000
      const output = e.message.usage.output
      return {
        ...state,
        messages,
        usage: withUsage(state, e.message.usage),
        tokensPerSecond: output > 0 && seconds > 0 ? output / seconds : state.tokensPerSecond,
        error: e.message.stopReason === 'error' ? (e.message.errorMessage ?? 'The model returned an error.') : state.error
      }
    }

    case 'tool_execution_start':
      return {
        ...state,
        tools: {
          ...state.tools,
          [e.toolCallId]: { toolCallId: e.toolCallId, toolName: e.toolName, args: e.args, state: 'running' }
        }
      }
    case 'tool_execution_update': {
      const run = state.tools[e.toolCallId] ?? { toolCallId: e.toolCallId, toolName: e.toolName, args: e.args, state: 'running' }
      return { ...state, tools: { ...state.tools, [e.toolCallId]: { ...run, partialResult: e.partialResult } } }
    }
    case 'tool_execution_end': {
      const run = state.tools[e.toolCallId] ?? { toolCallId: e.toolCallId, toolName: e.toolName, args: undefined, state: 'running' }
      return {
        ...state,
        tools: {
          ...state.tools,
          [e.toolCallId]: {
            ...run,
            result: e.result,
            isError: e.isError,
            durationMs: e.durationMs,
            state: e.isError ? 'error' : 'done'
          }
        }
      }
    }

    case 'queue_update':
      return { ...state, queue: { steering: [...e.steering], followUp: [...e.followUp] } }
    case 'session_info_changed':
      return { ...state, name: e.name }
    case 'thinking_level_changed':
      return { ...state, thinkingLevel: e.level }

    case 'compaction_start':
      return { ...state, status: live('compacting') }
    case 'compaction_end':
      return {
        ...state,
        // Manual compaction runs outside a run; automatic compaction is followed by more work or agent_settled.
        status: live(e.reason === 'manual' && !e.willRetry ? 'idle' : 'running'),
        error: e.errorMessage ?? state.error,
        compaction: e.result ? { before: e.result.tokensBefore, after: e.result.estimatedTokensAfter } : state.compaction
      }

    case 'auto_retry_start':
      return { ...state, status: live('retrying') }
    case 'auto_retry_end':
      return { ...state, status: live('running'), error: e.success ? state.error : (e.finalError ?? 'Retry failed.') }

    default:
      return state
  }
}

const EXITED_MID_RUN = 'Pi exited before this finished'

/**
 * A session whose Pi exited: `error` says why (code and stderr tail). Nothing is left spinning: running tool runs
 * become errors, and a streaming assistant message and its open thinking blocks are closed at `now`.
 */
export function reduceExit(state: SessionState, info: ExitInfo, now: number): SessionState {
  const tail = info.stderrTail.trim()
  const error = `Pi exited (code ${info.code ?? 'none'}).` + (tail ? `\n${tail}` : '')
  // The output so far stays, followed by the reason.
  const ended = (partial: unknown): unknown => ({
    content: [
      ...(typeof partial === 'object' && partial !== null && 'content' in partial && Array.isArray(partial.content)
        ? partial.content
        : []),
      { type: 'text', text: EXITED_MID_RUN }
    ]
  })
  const tools = Object.fromEntries(
    Object.entries(state.tools).map(([id, run]) => [
      id,
      run.state === 'running' ? { ...run, state: 'error' as const, isError: true, result: ended(run.partialResult) } : run
    ])
  )
  let { messages, thinkingTimes } = state
  const last = messages.at(-1)
  if (last?.role === 'assistant' && last.stopReason === 'pending') {
    messages = replaceLast(messages, { ...last, stopReason: 'error', errorMessage: EXITED_MID_RUN })
    thinkingTimes =
      thinkingTimes &&
      Object.fromEntries(Object.entries(thinkingTimes).map(([k, t]) => [k, t.end === undefined ? { ...t, end: now } : t]))
  }
  return { ...state, status: 'exited', error, tools, messages, thinkingTimes }
}
