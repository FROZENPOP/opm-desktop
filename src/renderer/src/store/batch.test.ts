import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ExitInfo, PiApi, PiEvent, SessionKey } from '../../../shared/ipc'
import { BATCH_MS, connectPi, emptySession, usePiStore } from '.'

// connectPi's batching: deltas wait up to BATCH_MS and land in one store update; anything else applies the queue
// first and itself at once; arrival times and order are kept; nothing is lost on exit or disconnect.

let emit: (k: SessionKey, e: PiEvent) => void = () => {}
let exit: (k: SessionKey, info: ExitInfo) => void = () => {}
const pi = {
  onEvent: (cb: typeof emit) => {
    emit = cb
    return () => (emit = () => {})
  },
  onExit: (cb: typeof exit) => {
    exit = cb
    return () => (exit = () => {})
  }
} as unknown as PiApi

const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
const assistant = { role: 'assistant', content: [], api: 'x', provider: 'x', model: 'x', usage, stopReason: 'pending', timestamp: 1 }
const start = (k: SessionKey): void => emit(k, { type: 'message_start', message: assistant } as PiEvent)
const delta = (k: SessionKey, ev: object): void => emit(k, { type: 'message_update', usage, assistantMessageEvent: ev } as PiEvent)
const text = (k: SessionKey, d: string): void => delta(k, { type: 'text_delta', contentIndex: 0, delta: d })
const shown = (k: SessionKey): unknown => {
  const m = usePiStore.getState().sessions[k].messages.at(-1)
  return m?.role === 'assistant' ? m.content[0] : undefined
}

let updates = 0
let unsub = (): void => {}
let off = (): void => {}
beforeEach(() => {
  vi.useFakeTimers()
  usePiStore.setState({ sessions: { a: emptySession('a', 'C:/a'), b: emptySession('b', 'C:/b') } })
  off = connectPi(pi)
  start('a')
  start('b')
  updates = 0
  unsub = usePiStore.subscribe(() => updates++)
})
afterEach(() => {
  unsub()
  off()
  vi.useRealTimers()
})

it('deltas wait at most BATCH_MS and land in one store update', () => {
  delta('a', { type: 'text_start', contentIndex: 0 })
  text('a', 'Hel')
  vi.advanceTimersByTime(BATCH_MS - 1)
  text('a', 'lo')
  expect(updates).toBe(0)
  vi.advanceTimersByTime(1) // BATCH_MS after the first delta, not the last
  expect(updates).toBe(1)
  expect(shown('a')).toEqual({ type: 'text', text: 'Hello' })
  vi.advanceTimersByTime(BATCH_MS * 3)
  expect(updates).toBe(1)
})

it('two sessions streaming at once share one update and each gets its own text', () => {
  delta('a', { type: 'text_start', contentIndex: 0 })
  delta('b', { type: 'text_start', contentIndex: 0 })
  for (const w of ['one ', 'two ']) {
    text('a', `a-${w}`)
    text('b', `b-${w}`)
  }
  vi.advanceTimersByTime(BATCH_MS)
  expect(updates).toBe(1)
  expect(shown('a')).toEqual({ type: 'text', text: 'a-one a-two ' })
  expect(shown('b')).toEqual({ type: 'text', text: 'b-one b-two ' })
})

it('any other event applies the queue first and itself at once, in order', () => {
  delta('a', { type: 'text_start', contentIndex: 0 })
  text('a', 'partial')
  emit('b', { type: 'agent_start' }) // another session's event flushes too: order is global
  expect(updates).toBe(1)
  expect(shown('a')).toEqual({ type: 'text', text: 'partial' })
  expect(usePiStore.getState().sessions.b.status).toBe('running')
  text('a', ' more')
  const done = { ...assistant, content: [{ type: 'text', text: 'final' }], stopReason: 'stop' }
  emit('a', { type: 'message_end', message: done } as PiEvent)
  expect(shown('a')).toEqual({ type: 'text', text: 'final' }) // the end wins over the delta queued before it
  vi.advanceTimersByTime(BATCH_MS)
  expect(updates).toBe(2) // nothing left for the timer
})

it('each event keeps its own arrival time', () => {
  const t0 = Date.now()
  delta('a', { type: 'thinking_start', contentIndex: 0 })
  vi.advanceTimersByTime(10)
  delta('a', { type: 'thinking_end', contentIndex: 0, content: 'hmm' })
  vi.advanceTimersByTime(BATCH_MS)
  expect(Object.values(usePiStore.getState().sessions.a.thinkingTimes ?? {})).toEqual([{ start: t0, end: t0 + 10 }])
})

it('tool updates are batched too', () => {
  emit('a', { type: 'tool_execution_start', toolCallId: 't', toolName: 'bash', args: {} } as PiEvent)
  updates = 0
  for (const n of [1, 2, 3]) emit('a', { type: 'tool_execution_update', toolCallId: 't', toolName: 'bash', args: {}, partialResult: n } as PiEvent)
  expect(updates).toBe(0)
  vi.advanceTimersByTime(BATCH_MS)
  expect(updates).toBe(1)
  expect(usePiStore.getState().sessions.a.tools.t.partialResult).toBe(3)
})

it('an exit mid-queue applies the queued deltas first, then the exit', () => {
  delta('a', { type: 'text_start', contentIndex: 0 })
  text('a', 'so far')
  text('b', 'ignored') // b has no text block yet: still applied in order, harmlessly
  exit('a', { code: 1, stderrTail: 'boom' })
  const s = usePiStore.getState().sessions.a
  expect(s.status).toBe('exited')
  expect(shown('a')).toEqual({ type: 'text', text: 'so far' })
  expect(s.messages.at(-1)).toMatchObject({ stopReason: 'error' })
  vi.advanceTimersByTime(BATCH_MS)
  expect(usePiStore.getState().sessions.a.status).toBe('exited')
})

it('a malformed event shows in the session error, and the rest of the batch and the flushing event still apply', () => {
  emit('a', { type: 'agent_start' }) // running; nothing queued yet
  delta('a', { type: 'text_start', contentIndex: 0 })
  text('a', 'before')
  emit('a', { type: 'message_update', usage } as PiEvent) // no assistantMessageEvent: reduce throws
  text('a', ' after')
  emit('a', { type: 'agent_settled' }) // flushes
  const s = usePiStore.getState().sessions.a
  expect(shown('a')).toEqual({ type: 'text', text: 'before after' })
  expect(s.status).toBe('idle')
  expect(s.error).toMatch(/^Couldn't apply Pi's message_update event: /)
})

it('a malformed event before an exit still lets the exit apply', () => {
  emit('a', { type: 'agent_start' })
  emit('a', { type: 'message_update', usage } as PiEvent)
  exit('a', { code: 1, stderrTail: 'boom' })
  expect(usePiStore.getState().sessions.a.status).toBe('exited')
})

it('disconnecting applies what is queued, and the timer adds nothing after', () => {
  delta('a', { type: 'text_start', contentIndex: 0 })
  text('a', 'last words')
  off()
  expect(shown('a')).toEqual({ type: 'text', text: 'last words' })
  const n = updates
  vi.advanceTimersByTime(BATCH_MS)
  expect(updates).toBe(n)
})
