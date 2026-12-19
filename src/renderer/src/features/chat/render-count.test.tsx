// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { Profiler } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AssistantMessage, PiApi, PiEvent, RpcCommandInput } from '../../../../shared/ipc'
import { emptySession, usePiStore, type UiMessage } from '../../store'
import { DiffPane } from '../diff'
import { ActivityPanel, ContextPanel, EnvironmentPanel } from '../panels'
import { Sidebar } from '../sidebar'
import { Conversation } from '.'

// What a streaming delta re-renders: only the streaming message (and the token counters), never a finished
// message, the header, a sidebar row or a right-pane panel whose shown values are the same.

const counts = vi.hoisted(() => ({ markdown: [] as string[], bubbles: 0, conversation: 0 }))
// Markdown is memoised by text, so a plain stand-in counts every MessageView render of a text block.
vi.mock('./markdown', () => ({
  Markdown: ({ text }: { text: string }) => {
    counts.markdown.push(text)
    return <div>{text}</div>
  }
}))
vi.mock('./user-bubble', () => ({
  UserBubble: ({ content }: { content: unknown }) => {
    counts.bubbles++
    return <div>{String(content)}</div>
  }
}))
// The notice stack renders on every Conversation render, which is also when the header renders.
vi.mock('./notice-stack', () => ({
  NoticeStack: () => {
    counts.conversation++
    return null
  }
}))

const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
const assistant = (content: AssistantMessage['content'], extra: Partial<AssistantMessage> = {}): AssistantMessage => ({
  role: 'assistant',
  content,
  api: 'fake',
  provider: 'fake',
  model: 'm',
  usage,
  stopReason: 'stop',
  timestamp: 1000,
  ...extra
})

const STATS = {
  sessionId: 's',
  userMessages: 24,
  assistantMessages: 26,
  toolCalls: 1,
  toolResults: 1,
  totalMessages: 51,
  tokens: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, total: 150 },
  cost: 0,
  contextUsage: { tokens: 150, contextWindow: 1000, percent: 15 }
}

const profiled: Record<string, number> = {}
const onRender = (id: string): void => {
  profiled[id] = (profiled[id] ?? 0) + 1
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setInterval'] }) // the Activity clock
  window.pi = {
    send: vi.fn(async (_k: string, cmd: RpcCommandInput) =>
      cmd.type === 'get_session_stats'
        ? { ok: true, data: STATS }
        : { ok: true, data: { commands: [], autoCompactionEnabled: true } }
    ),
    getEnvironment: vi.fn(async () => ({ cwd: 'C:\\work', git: { branch: 'main', changedFiles: 0 }, piVersion: '1', providers: [] })),
    listSessions: vi.fn(async () => ({
      sessions: [{ file: 'C:\\s\\a.jsonl', cwd: 'C:\\work', id: 'a', name: 'Streaming one', firstPrompt: 'q', updatedAt: Date.now() }],
      unreadable: 0
    }))
  } as unknown as PiApi

  // 50 finished messages (questions, answers, and an edit with its result), then a reply streaming.
  const edit = { type: 'toolCall' as const, id: 'e1', name: 'edit', arguments: { path: 'C:\\work\\a.ts', oldText: 'a', newText: 'b' } }
  const messages: UiMessage[] = []
  for (let n = 0; n < 24; n++) {
    messages.push({ role: 'user', content: `Question ${n}`, timestamp: n })
    messages.push(assistant([{ type: 'text', text: `Answer ${n}` }]))
  }
  messages.push(assistant([edit], { stopReason: 'toolUse' }))
  messages.push({ role: 'toolResult', toolCallId: 'e1', toolName: 'edit', content: [{ type: 'text', text: 'ok' }], details: { diff: '-a\n+b' }, isError: false, timestamp: 99 })
  messages.push(assistant([{ type: 'text', text: 'Streaming' }], { stopReason: 'pending', timestamp: 2000 }))
  usePiStore.setState({
    sessions: { k: { ...emptySession('k', 'C:\\work', 'C:\\s\\a.jsonl'), name: 'Streaming one', status: 'running', messages, diffTarget: 'e1' } },
    activeKey: 'k',
    error: undefined
  })

  render(
    <>
      <Profiler id="sidebar" onRender={onRender}>
        <Sidebar />
      </Profiler>
      <Conversation controls={null} />
      <Profiler id="diff" onRender={onRender}>
        <DiffPane />
      </Profiler>
      <Profiler id="activity" onRender={onRender}>
        <ActivityPanel pendingApprovals={{}} />
      </Profiler>
      <Profiler id="context" onRender={onRender}>
        <ContextPanel />
      </Profiler>
      <Profiler id="environment" onRender={onRender}>
        <EnvironmentPanel />
      </Profiler>
    </>
  )
  for (let i = 0; i < 5; i++) await act(async () => {}) // the sidebar's list and the panels' fetches land
  expect(screen.getAllByRole('button', { name: /Streaming one/ })).toHaveLength(2) // the sidebar row and the Activity row
  counts.markdown = []
  counts.bubbles = 0
  counts.conversation = 0
  for (const k of Object.keys(profiled)) delete profiled[k]
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const delta = (d: string): void =>
  act(() =>
    usePiStore.getState().applyEvent('k', { type: 'message_update', usage, assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: d } } as PiEvent)
  )

it('a delta re-renders only the streaming message', () => {
  for (const d of [' one', ' two', ' three']) delta(d)
  expect(screen.getByRole('log')).toHaveTextContent('Streaming one two three')
  expect(counts.markdown).toEqual(['Streaming one', 'Streaming one two', 'Streaming one two three'])
  expect(counts.bubbles).toBe(0)
  expect(counts.conversation).toBe(0) // header and composer
  expect(profiled).toEqual({}) // sidebar, Changes, Activity, Context, Environment
})

it('a panel whose shown values change does re-render', () => {
  act(() => usePiStore.getState().applyEvent('k', { type: 'queue_update', steering: ['wait'], followUp: [] } as PiEvent))
  expect(profiled.activity).toBeGreaterThan(0)
  expect(counts.markdown).toEqual([]) // and the transcript doesn't
  act(() => usePiStore.getState().applyEvent('k', { type: 'agent_settled' } as PiEvent))
  expect(profiled.sidebar).toBeGreaterThan(0) // the running dot goes
})
