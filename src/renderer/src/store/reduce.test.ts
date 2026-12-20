import { describe, expect, it } from 'vitest'
import type { AssistantMessage, PiEvent, Usage } from '../../../shared/ipc'
import { reduce, reduceExit } from './reduce'
import { emptySession, type SessionState } from './types'

const usage = (output = 0): Usage => ({
  input: 10,
  output,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 10 + output,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
})

const assistant = (content: AssistantMessage['content'], extra: Partial<AssistantMessage> = {}): AssistantMessage => ({
  role: 'assistant',
  content,
  api: 'fake',
  provider: 'fake',
  model: 'm',
  usage: usage(),
  stopReason: 'pending',
  timestamp: 1000,
  ...extra
})

const update = (assistantMessageEvent: object, output = 0): PiEvent => ({
  type: 'message_update',
  usage: usage(output),
  assistantMessageEvent
})

const run = (events: PiEvent[], start: SessionState = emptySession('k', 'C:\\work')): SessionState =>
  events.reduce((s, e) => reduce(s, e, 3000), start)

describe('reduce', () => {
  it('agent_start / agent_settled toggle running', () => {
    const s = run([{ type: 'agent_start' }])
    expect(s.status).toBe('running')
    expect(run([{ type: 'agent_settled', aborted: false }], s).status).toBe('idle')
  })

  it('never leaves exited', () => {
    const exited = { ...emptySession('k', '.'), status: 'exited' as const }
    expect(run([{ type: 'agent_start' }], exited).status).toBe('exited')
  })

  it('rebuilds a streamed message, then replaces it with text_end and message_end', () => {
    const start: PiEvent = { type: 'message_start', message: assistant([]) }
    let s = run([
      start,
      update({ type: 'thinking_start', contentIndex: 0 }),
      update({ type: 'thinking_delta', contentIndex: 0, delta: 'hmm ' }),
      update({ type: 'thinking_delta', contentIndex: 0, delta: 'ok' }),
      update({ type: 'text_start', contentIndex: 1 }),
      update({ type: 'text_delta', contentIndex: 1, delta: 'Hel' }),
      update({ type: 'text_delta', contentIndex: 1, delta: 'lo' }, 2)
    ])
    expect(s.messages).toHaveLength(1)
    expect((s.messages[0] as AssistantMessage).content).toEqual([
      { type: 'thinking', thinking: 'hmm ok' },
      { type: 'text', text: 'Hello' }
    ])
    expect(s.usage).toEqual({ input: 10, output: 2, contextWindow: undefined })

    s = run([update({ type: 'text_end', contentIndex: 1, content: 'Hello!' })], s)
    expect((s.messages[0] as AssistantMessage).content[1]).toEqual({ type: 'text', text: 'Hello!' })

    const final = assistant([{ type: 'text', text: 'Final.' }], { stopReason: 'stop', usage: usage(4) })
    s = run([{ type: 'message_end', message: final }], s)
    expect(s.messages).toEqual([final])
    expect(s.tokensPerSecond).toBe(2) // 4 tokens over (3000 - 1000) ms
  })

  it('rebuilds a tool-call block by contentIndex', () => {
    const toolCall = { type: 'toolCall' as const, id: 'call_1', name: 'bash', arguments: { command: 'ls' } }
    let s = run([
      { type: 'message_start', message: assistant([]) },
      update({ type: 'toolcall_start', contentIndex: 0, id: 'call_1', toolName: 'bash' }),
      update({ type: 'toolcall_delta', contentIndex: 0, delta: '{"command":' }),
      update({ type: 'toolcall_delta', contentIndex: 0, delta: '"ls"}' })
    ])
    expect((s.messages[0] as AssistantMessage).content[0]).toMatchObject({ id: 'call_1', partialArgs: '{"command":"ls"}' })
    s = run([update({ type: 'toolcall_end', contentIndex: 0, toolCall })], s)
    expect((s.messages[0] as AssistantMessage).content[0]).toEqual(toolCall)
  })

  it('appends user messages and replaces them on message_end', () => {
    const user = { role: 'user' as const, content: 'hi', timestamp: 1 }
    const s = run([
      { type: 'message_start', message: user },
      { type: 'message_end', message: user }
    ])
    expect(s.messages).toEqual([user])
  })

  it('records an assistant error', () => {
    const s = run([{ type: 'message_end', message: assistant([], { stopReason: 'error', errorMessage: 'boom' }) }])
    expect(s.error).toBe('boom')
  })

  it('correlates tool execution by toolCallId', () => {
    const s = run([
      { type: 'tool_execution_start', toolCallId: 'a', toolName: 'bash', args: { command: 'ls' } },
      { type: 'tool_execution_start', toolCallId: 'b', toolName: 'read', args: { path: 'x' } },
      { type: 'tool_execution_update', toolCallId: 'a', toolName: 'bash', args: {}, partialResult: 'part' },
      { type: 'tool_execution_end', toolCallId: 'b', toolName: 'read', result: 'err', isError: true, durationMs: 5 },
      { type: 'tool_execution_end', toolCallId: 'a', toolName: 'bash', result: 'done', isError: false, durationMs: 9 }
    ])
    expect(s.tools.a).toEqual({
      toolCallId: 'a',
      toolName: 'bash',
      args: { command: 'ls' },
      partialResult: 'part',
      result: 'done',
      isError: false,
      durationMs: 9,
      state: 'done'
    })
    expect(s.tools.b).toMatchObject({ args: { path: 'x' }, state: 'error', durationMs: 5 })
  })

  it('queue_update replaces the queue', () => {
    const s = run([{ type: 'queue_update', steering: ['a'], followUp: ['b', 'c'] }])
    expect(s.queue).toEqual({ steering: ['a'], followUp: ['b', 'c'] })
  })

  it('session_info_changed and thinking_level_changed', () => {
    const s = run([
      { type: 'session_info_changed', name: 'work' },
      { type: 'thinking_level_changed', level: 'high' }
    ])
    expect(s.name).toBe('work')
    expect(s.thinkingLevel).toBe('high')
    expect(run([{ type: 'session_info_changed', name: undefined }], s).name).toBeUndefined()
  })

  it('compaction_start / compaction_end', () => {
    const s = run([{ type: 'compaction_start', reason: 'manual' }])
    expect(s.status).toBe('compacting')
    const end = { type: 'compaction_end', result: undefined, aborted: false, willRetry: false } as const
    expect(run([{ ...end, reason: 'manual' }], s).status).toBe('idle')
    expect(run([{ ...end, reason: 'threshold' }], s).status).toBe('running')
    expect(run([{ ...end, reason: 'manual', errorMessage: 'no' }], s).error).toBe('no')
  })

  it('compaction_end with a result keeps its token counts until the next run starts', () => {
    const result = { summary: 's', firstKeptEntryId: 'e', tokensBefore: 150000, estimatedTokensAfter: 32000, details: {} }
    const s = run([{ type: 'compaction_start', reason: 'manual' }, { type: 'compaction_end', reason: 'manual', result, aborted: false, willRetry: false }])
    expect(s.compaction).toEqual({ before: 150000, after: 32000 })
    expect(run([{ type: 'agent_start' }], s).compaction).toBeUndefined()
  })

  it('auto_retry_start / auto_retry_end', () => {
    const s = run([{ type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 10, errorMessage: '529' }])
    expect(s.status).toBe('retrying')
    expect(run([{ type: 'auto_retry_end', success: true, attempt: 2 }], s)).toMatchObject({ status: 'running' })
    expect(run([{ type: 'auto_retry_end', success: false, attempt: 3, finalError: 'gave up' }], s).error).toBe('gave up')
  })

  it('leaves state unchanged (same reference) for unknown and irrelevant events', () => {
    const s = emptySession('k', '.')
    expect(reduce(s, { type: 'something_new', x: 1 }, 0)).toBe(s)
    expect(reduce(s, { type: 'turn_start' }, 0)).toBe(s)
    expect(reduce(s, update({ type: 'text_delta', contentIndex: 0, delta: 'x' }), 0)).toBe(s) // no assistant message yet
  })

  it('records when a thinking block starts and ends', () => {
    const start: PiEvent = { type: 'message_start', message: assistant([]) }
    let s = reduce(emptySession('k', '.'), start, 1000)
    s = reduce(s, update({ type: 'thinking_start', contentIndex: 0 }), 1500)
    expect(s.thinkingTimes).toEqual({ '1000:0': { start: 1500 } })
    s = reduce(s, update({ type: 'thinking_end', contentIndex: 0, content: 'x' }), 4000)
    expect(s.thinkingTimes).toEqual({ '1000:0': { start: 1500, end: 4000 } })
  })
})

describe('reduceExit', () => {
  it('keeps the exit reason, and leaves no tool running and no message or thinking streaming', () => {
    const s = run([
      { type: 'agent_start' },
      { type: 'message_start', message: assistant([]) },
      { type: 'tool_execution_start', toolCallId: 'done', toolName: 'ls', args: {} },
      { type: 'tool_execution_end', toolCallId: 'done', toolName: 'ls', result: 'a', isError: false, durationMs: 5 },
      { type: 'tool_execution_start', toolCallId: 'live', toolName: 'bash', args: { command: 'npm run build' } },
      {
        type: 'tool_execution_update',
        toolCallId: 'live',
        toolName: 'bash',
        args: {},
        partialResult: { content: [{ type: 'text', text: 'step 1' }] }
      },
      { type: 'tool_execution_start', toolCallId: 'quiet', toolName: 'ls', args: {} },
      update({ type: 'thinking_start', contentIndex: 0 })
    ])
    const out = reduceExit(s, { code: 3, stderrTail: 'out of memory\n' }, 5000)
    expect(out.status).toBe('exited')
    expect(out.error).toBe('Pi exited (code 3).\nout of memory')
    expect(out.tools.done).toEqual(s.tools.done)
    const reason = { type: 'text', text: 'Pi exited before this finished' }
    expect(out.tools.live).toMatchObject({
      state: 'error',
      isError: true,
      result: { content: [{ type: 'text', text: 'step 1' }, reason] }
    })
    expect(out.tools.quiet).toMatchObject({ state: 'error', result: { content: [reason] } })
    expect(Object.values(out.tools).some((t) => t.state === 'running')).toBe(false)
    expect(out.messages.at(-1)).toMatchObject({ role: 'assistant', stopReason: 'error' })
    expect(out.thinkingTimes).toEqual({ '1000:0': { start: 3000, end: 5000 } })
  })

  it('leaves finished messages alone', () => {
    const done = assistant([{ type: 'text', text: 'hi' }], { stopReason: 'stop' })
    const s = run([{ type: 'message_start', message: done }])
    expect(reduceExit(s, { code: null, stderrTail: '' }, 5000)).toMatchObject({
      messages: [done],
      error: 'Pi exited (code none).'
    })
  })
})
