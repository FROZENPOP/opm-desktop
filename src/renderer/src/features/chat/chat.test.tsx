// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssistantMessage, PiApi } from '../../../../shared/ipc'
import { emptySession, usePiStore, type SessionState, type UiMessage } from '../../store'
import { Conversation } from '.'
import { drafts, type Draft } from './drafts'
import { argSummary, clip, outputText } from './tool-info'

// argSummary runs once per ToolRow render, so its calls count renders.
vi.mock('./tool-info', async (orig) => {
  const m = await orig<typeof import('./tool-info')>()
  return { ...m, argSummary: vi.fn(m.argSummary) }
})

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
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
const user = (text: string): UiMessage => ({ role: 'user', content: text, timestamp: 1 })

const actions = {
  prompt: vi.fn(async (_k: string, _t: string): Promise<boolean> => true),
  steer: vi.fn(async (_k: string, _t: string): Promise<boolean> => true),
  followUp: vi.fn(async (_k: string, _t: string): Promise<boolean> => true),
  abort: vi.fn(async (_k: string): Promise<Draft[]> => []),
  removeQueued: vi.fn(async (_k: string, _kind: string, _i: number, _t: string): Promise<Draft[]> => []),
  openDiff: vi.fn()
}

function show(patch: Partial<SessionState> = {}): void {
  act(() => usePiStore.setState({ sessions: { k: { ...emptySession('k', 'C:\\work'), ...patch } }, activeKey: 'k', error: undefined }))
}
const setSession = (patch: Partial<SessionState>): void =>
  act(() => usePiStore.setState((st) => ({ sessions: { k: { ...st.sessions.k, ...patch } } })))

beforeEach(() => {
  Object.values(actions).forEach((f) => f.mockClear())
  drafts.clear()
  usePiStore.setState({ ...actions, sessions: {}, activeKey: undefined, error: undefined })
  render(<Conversation controls={<span>controls</span>} />)
})
afterEach(cleanup)

describe('transcript', () => {
  it('1. renders markdown elements, and raw HTML only as text', () => {
    const md = '# Title\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nUse `x()` now.\n\n```ts\nconst a = 1\n```\n\n<script>alert(1)</script> <img src=x onerror="alert(2)">\n\nSee <b>bold</b> [docs](https://example.com) [bad](javascript:alert(3))'
    show({ messages: [user('hi'), assistant([{ type: 'text', text: md }])] })
    const log = screen.getByRole('log')
    expect(within(log).getByRole('heading', { name: 'Title' })).toBeInTheDocument()
    expect(within(log).getAllByRole('listitem')).toHaveLength(2)
    expect(within(log).getByRole('table')).toBeInTheDocument()
    expect(within(log).getByText('x()').tagName).toBe('CODE')
    expect(within(log).getByText('const a = 1')).toBeInTheDocument()
    expect(within(log).getByRole('button', { name: 'Copy code' })).toBeInTheDocument()
    expect(log.querySelector('script, img, b')).toBeNull()
    expect(log).toHaveTextContent('See <b>bold</b> docs')
    expect(log).toHaveTextContent('<script>alert(1)</script>')
    expect(log).toHaveTextContent('<img src=x onerror="alert(2)">')
    expect(within(log).getByRole('link', { name: 'docs' })).toHaveAttribute('target', '_blank')
    expect(within(log).queryByRole('link', { name: 'bad' })).toBeNull()
  })

  it('2. thinking is collapsed, shows its duration, and expands on click, Enter and Space', async () => {
    show({
      messages: [assistant([{ type: 'thinking', thinking: 'deep thought' }])],
      thinkingTimes: { '1000:0': { start: 0, end: 3200 } }
    })
    const row = screen.getByRole('button', { name: /Thought for 3s/ })
    expect(row).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('deep thought')).toBeNull()
    await userEvent.click(row)
    expect(screen.getByText('deep thought')).toBeInTheDocument()
    await userEvent.click(row)
    row.focus()
    await userEvent.keyboard('{Enter}')
    expect(row).toHaveAttribute('aria-expanded', 'true')
    await userEvent.keyboard(' ')
    expect(row).toHaveAttribute('aria-expanded', 'false')
  })

  it('2. a streaming thinking block says Thinking…', () => {
    show({ messages: [assistant([{ type: 'thinking', thinking: 'hm' }], { stopReason: 'pending' })], status: 'running' })
    expect(screen.getByRole('button', { name: /Thinking…/ })).toBeInTheDocument()
  })

  it('a streaming thought shows its latest text while collapsed, not when expanded or finished', async () => {
    const long = Array.from({ length: 200 }, (_, i) => `step ${i}`).join('\n')
    show({ messages: [assistant([{ type: 'thinking', thinking: long }], { stopReason: 'pending' })], status: 'running' })
    const live = screen.getByTestId('thinking-live')
    expect(live).toHaveTextContent('step 199')
    expect(live).not.toHaveTextContent('step 0 ') // only the tail is rendered
    expect(live).toHaveAttribute('aria-hidden')
    await userEvent.click(screen.getByRole('button', { name: /Thinking…/ }))
    expect(screen.queryByTestId('thinking-live')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /Thinking…/ }))
    setSession({ messages: [assistant([{ type: 'thinking', thinking: long }, { type: 'text', text: 'Done' }])], status: 'idle' })
    expect(screen.queryByTestId('thinking-live')).not.toBeInTheDocument()
  })

  it('Working… shows while Pi is busy and nothing is streaming, and counts seconds', () => {
    vi.useFakeTimers()
    try {
      show({ messages: [user('hi')], status: 'running' })
      expect(screen.getByTestId('working')).toHaveTextContent(/^Working…$/)
      act(() => vi.advanceTimersByTime(3000))
      expect(screen.getByTestId('working')).toHaveTextContent('Working… 3s')
      // The reply started but has no text yet: still working.
      setSession({ messages: [user('hi'), assistant([{ type: 'text', text: '' }], { stopReason: 'pending' })] })
      expect(screen.getByTestId('working')).toBeInTheDocument()
      // Text, a thought or a tool call streaming is visible progress.
      setSession({ messages: [user('hi'), assistant([{ type: 'text', text: 'Hel' }], { stopReason: 'pending' })] })
      expect(screen.queryByTestId('working')).not.toBeInTheDocument()
      setSession({ messages: [user('hi'), assistant([{ type: 'thinking', thinking: '' }], { stopReason: 'pending' })] })
      expect(screen.queryByTestId('working')).not.toBeInTheDocument()
      // A running tool shows on its own row; once it finishes Pi is quiet again, and the count restarts.
      const call = { type: 'toolCall' as const, id: 'c1', name: 'bash', arguments: { command: 'ls' } }
      setSession({
        messages: [user('hi'), assistant([call], { stopReason: 'toolUse' })],
        tools: { c1: { toolCallId: 'c1', toolName: 'bash', args: call.arguments, state: 'running' } }
      })
      expect(screen.queryByTestId('working')).not.toBeInTheDocument()
      setSession({
        messages: [
          user('hi'),
          assistant([call], { stopReason: 'toolUse' }),
          { role: 'toolResult', toolCallId: 'c1', toolName: 'bash', content: [{ type: 'text', text: 'a' }], isError: false, timestamp: 2 }
        ],
        tools: { c1: { toolCallId: 'c1', toolName: 'bash', args: call.arguments, state: 'done' } }
      })
      expect(screen.getByTestId('working')).toHaveTextContent(/^Working…$/)
      // The final reply ended but Pi hasn't settled yet: no flash of the line.
      setSession({ messages: [user('hi'), assistant([{ type: 'text', text: 'All done.' }])] })
      expect(screen.queryByTestId('working')).not.toBeInTheDocument()
      setSession({ status: 'idle' })
      expect(screen.queryByTestId('working')).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('3. a tool row shows name, summary, status and live output, then the error state', async () => {
    const call = { type: 'toolCall' as const, id: 'c1', name: 'bash', arguments: { command: 'npm test' } }
    show({
      status: 'running',
      messages: [assistant([call], { stopReason: 'toolUse' })],
      tools: { c1: { toolCallId: 'c1', toolName: 'bash', args: call.arguments, state: 'running', partialResult: { content: [{ type: 'text', text: 'line 1' }] } } }
    })
    const row = screen.getByRole('button', { name: /bash/ })
    expect(row).toHaveTextContent('npm test')
    expect(within(row).getByRole('img', { name: 'Running' })).toBeInTheDocument()
    await userEvent.click(row)
    expect(screen.getByTestId('tool-output')).toHaveTextContent('line 1')
    setSession({
      tools: { c1: { toolCallId: 'c1', toolName: 'bash', args: call.arguments, state: 'error', isError: true, durationMs: 1500, result: { content: [{ type: 'text', text: 'boom' }] } } }
    })
    expect(within(row).getByRole('img', { name: 'Error' })).toBeInTheDocument()
    expect(row).toHaveTextContent('1.5 s')
    expect(screen.getByTestId('tool-output')).toHaveTextContent('boom')
  })

  it('an expanded row shows the head of a huge output, and Show all shows the rest', async () => {
    const big = Array.from({ length: 5000 }, (_, i) => `line ${i + 1}`).join('\n')
    const call = { type: 'toolCall' as const, id: 'w1', name: 'write', arguments: { path: 'big.txt', content: big } }
    show({
      messages: [assistant([call])],
      tools: { w1: { toolCallId: 'w1', toolName: 'write', args: call.arguments, state: 'done', result: { content: [{ type: 'text', text: big }] } } }
    })
    await userEvent.click(screen.getByRole('button', { name: /write/ }))
    const out = screen.getByTestId('tool-output')
    expect(out).toHaveTextContent('line 100')
    expect(out).not.toHaveTextContent('line 101')
    const more = out.nextElementSibling as HTMLElement
    expect(more).toHaveTextContent('Show all (4,900 more lines)')
    await userEvent.click(more)
    expect(out).toHaveTextContent('line 5000')
  })

  it('a streamed text delta does not re-render a finished tool row', () => {
    const call = { type: 'toolCall' as const, id: 'b1', name: 'bash', arguments: { command: 'ls' } }
    show({
      messages: [assistant([call])],
      tools: { b1: { toolCallId: 'b1', toolName: 'bash', args: call.arguments, state: 'done', result: { content: [{ type: 'text', text: 'ok' }] } } }
    })
    const ev = (e: object): void => act(() => usePiStore.getState().applyEvent('k', { type: 'message_update', usage, assistantMessageEvent: e } as never))
    act(() => usePiStore.getState().applyEvent('k', { type: 'message_start', message: assistant([]) }))
    ev({ type: 'text_start', contentIndex: 0 })
    const renders = vi.mocked(argSummary)
    renders.mockClear()
    ev({ type: 'text_delta', contentIndex: 0, delta: 'Streaming now' })
    expect(screen.getByRole('log')).toHaveTextContent('Streaming now')
    expect(renders).not.toHaveBeenCalled()
  })

  it('message_end keeps the reply text nodes, the selection and the focused Copy button', () => {
    show({ messages: [user('q')], status: 'running' })
    const text = 'First paragraph to select.\n\n```ts\nconst a = 1\n```\n\nLast words'
    act(() => usePiStore.getState().applyEvent('k', { type: 'message_start', message: assistant([], { stopReason: 'pending' }) }))
    const ev = (e: object): void => act(() => usePiStore.getState().applyEvent('k', { type: 'message_update', usage, assistantMessageEvent: e } as never))
    ev({ type: 'text_start', contentIndex: 0 })
    ev({ type: 'text_delta', contentIndex: 0, delta: text })
    const log = screen.getByRole('log')
    const p = within(log).getByText('First paragraph to select.')
    const copy = within(log).getByRole('button', { name: 'Copy code' })
    copy.focus() // first: jsdom (unlike a browser) collapses the selection when a button takes focus
    const selection = window.getSelection()!
    selection.selectAllChildren(p)
    act(() => usePiStore.getState().applyEvent('k', { type: 'message_end', message: assistant([{ type: 'text', text: text + '.' }]) }))
    expect(log).toHaveTextContent('Last words.')
    expect(within(log).getByText('First paragraph to select.')).toBe(p)
    expect(selection.toString()).toBe('First paragraph to select.')
    expect(document.activeElement).toBe(copy)
  })

  it('clip keeps at most N lines and M characters', () => {
    expect(clip('a\nb\nc', 2)).toEqual({ text: 'a\nb', more: '1 more line' })
    expect(clip('a\nb', 2)).toEqual({ text: 'a\nb', more: '' })
    expect(clip('a\nb\n', 2)).toEqual({ text: 'a\nb\n', more: '' }) // a trailing newline is not a hidden line
    expect(clip('x'.repeat(600_000), 100, 10_000)).toEqual({ text: 'x'.repeat(10_000), more: '577 KB more' }) // one long JSON line
    expect(clip('abc\nd', 10, 2)).toEqual({ text: 'ab', more: '1 KB more' })
  })

  it('3. summaries and output text for known and unknown tools', () => {
    expect(argSummary('bash', { command: 'ls -la\nmore' })).toBe('ls -la')
    expect(argSummary('read', { path: 'src/a.ts' })).toBe('src/a.ts')
    expect(argSummary('mystery', { n: 1, q: 'hello' })).toBe('hello')
    expect(argSummary('mystery', null)).toBe('')
    expect(outputText({ content: [{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }] })).toBe('a\nb')
  })

  it('4. follows at the bottom, stops when scrolled up, and Jump to latest returns', async () => {
    show({ messages: [user('one')] })
    const scroller = screen.getByRole('log').parentElement as HTMLElement
    let top = 0
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => 1000 })
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, get: () => 200 })
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => (top = v) })
    setSession({ messages: [user('one'), user('two')] })
    expect(top).toBe(1000)
    top = 100
    fireEvent.scroll(scroller)
    setSession({ messages: [user('one'), user('two'), user('three')] })
    expect(top).toBe(100)
    await userEvent.click(screen.getByRole('button', { name: 'Jump to latest' }))
    expect(top).toBe(1000)
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).toBeNull()
  })

  it('content that grows below a following view (a highlight landing) keeps it following', () => {
    show({ messages: [user('one')] })
    const scroller = screen.getByRole('log').parentElement as HTMLElement
    let top = 0
    let height = 1000
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => height })
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, get: () => 200 })
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => (top = Math.min(v, height - 200)) })
    setSession({ messages: [user('one'), user('two')] })
    expect(top).toBe(800)
    height = 1040 // grew 40 px with no store update; the scroll event of the last scroll arrives after
    fireEvent.scroll(scroller)
    expect(top).toBe(840)
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).toBeNull()
    top = 700 // the user scrolls up: following stops
    fireEvent.scroll(scroller)
    expect(screen.getByRole('button', { name: 'Jump to latest' })).toBeInTheDocument()
  })

  it('9. clicking an edit or write row opens the diff; other rows do not', async () => {
    show({
      messages: [
        assistant([
          { type: 'toolCall', id: 'e1', name: 'edit', arguments: { path: 'a.ts' } },
          { type: 'toolCall', id: 'w1', name: 'write', arguments: { path: 'b.ts' } },
          { type: 'toolCall', id: 'r1', name: 'read', arguments: { path: 'c.ts' } }
        ])
      ]
    })
    await userEvent.click(screen.getByRole('button', { name: /edit/ }))
    await userEvent.click(screen.getByRole('button', { name: /write/ }))
    await userEvent.click(screen.getByRole('button', { name: /read/ }))
    expect(actions.openDiff.mock.calls).toEqual([['e1'], ['w1']])
  })
})

describe('composer', () => {
  const box = (): HTMLElement => screen.getByRole('combobox', { name: 'Message' })

  it('5. idle: Enter sends, Shift+Enter is a newline, whitespace sends nothing', async () => {
    show()
    await userEvent.type(box(), '   {Enter}')
    expect(actions.prompt).not.toHaveBeenCalled()
    await userEvent.clear(box())
    await userEvent.type(box(), 'a{Shift>}{Enter}{/Shift}b')
    expect(box()).toHaveValue('a\nb')
    await userEvent.type(box(), '{Enter}')
    expect(actions.prompt).toHaveBeenCalledWith('k', 'a\nb', [])
    expect(box()).toHaveValue('')
  })

  it('5. running: Enter steers, Alt+Enter follows up, Esc and Stop abort', async () => {
    show({ status: 'running' })
    await userEvent.type(box(), 'left{Enter}')
    expect(actions.steer).toHaveBeenCalledWith('k', 'left', [], { text: 'left', attachments: [] })
    await userEvent.type(box(), 'later{Alt>}{Enter}{/Alt}')
    expect(actions.followUp).toHaveBeenCalledWith('k', 'later', [], { text: 'later', attachments: [] })
    expect(actions.prompt).not.toHaveBeenCalled()
    await userEvent.keyboard('{Escape}')
    expect(actions.abort).toHaveBeenCalledTimes(1)
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(actions.abort).toHaveBeenCalledTimes(2)
  })

  it('Stop puts the cleared queue back into the draft, one per line', async () => {
    show({ status: 'running' })
    actions.abort.mockResolvedValueOnce([{ text: 'go left', attachments: [] }, { text: 'then tests', attachments: [] }])
    await userEvent.type(box(), 'half typed')
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(box()).toHaveValue('half typed\ngo left\nthen tests')
  })

  it('a rejected steer or follow-up puts its text back', async () => {
    show({ status: 'running' })
    actions.steer.mockResolvedValueOnce(false)
    await userEvent.type(box(), 'go left{Enter}')
    expect(box()).toHaveValue('go left')
    await userEvent.clear(box())
    actions.followUp.mockResolvedValueOnce(false)
    await userEvent.type(box(), 'then docs{Alt>}{Enter}{/Alt}')
    expect(box()).toHaveValue('then docs')
  })

  it('a rejected prompt puts its text back', async () => {
    show()
    actions.prompt.mockResolvedValueOnce(false)
    await userEvent.type(box(), 'try this{Enter}')
    expect(box()).toHaveValue('try this')
  })

  it('texts removeQueued could not re-queue go back into the draft', async () => {
    show({ status: 'running', queue: { steering: ['a', 'b'], followUp: [] } })
    actions.removeQueued.mockResolvedValueOnce([{ text: 'b', attachments: [] }])
    await userEvent.click(screen.getByRole('button', { name: 'Remove queued message: a' }))
    expect(box()).toHaveValue('b')
  })

  it('6. queue chips reflect the queue and removing one calls removeQueued for it', async () => {
    show({ status: 'running', queue: { steering: ['go left'], followUp: ['then tests', 'then docs'] } })
    const list = screen.getByRole('list', { name: 'Queued messages' })
    expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Steergo left',
      'Follow-upthen tests',
      'Follow-upthen docs'
    ])
    await userEvent.click(screen.getByRole('button', { name: 'Remove queued message: then docs' }))
    expect(actions.removeQueued).toHaveBeenCalledWith('k', 'followUp', 1, 'then docs')
    setSession({ queue: { steering: [], followUp: [] } })
    expect(screen.queryByRole('list', { name: 'Queued messages' })).toBeNull()
  })

  it('7. stats render tokens/s and the context ring, and hide when unknown', () => {
    show()
    expect(screen.queryByTestId('tps')).toBeNull()
    expect(screen.queryByRole('img', { name: /Context/ })).toBeNull()
    setSession({ tokensPerSecond: 42.25, usage: { input: 1000, output: 24, contextWindow: 32768 } })
    expect(screen.getByTestId('tps')).toHaveTextContent('42.3 tok/s')
    expect(screen.getByRole('img', { name: 'Context: 1,024 of 32,768 tokens (3%)' })).toBeInTheDocument()
  })
})

describe('states', () => {
  it('shows the new-session screen: no wordmark, the heading, then the composer', () => {
    expect(document.body).not.toHaveTextContent(/OPM/)
    const heading = screen.getByRole('heading', { name: 'What should we work on?' })
    const box = screen.getByRole('combobox', { name: 'Message' })
    expect(box).toBeDisabled()
    expect(heading.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('unsent text is reported to the store and survives switching sessions and back', async () => {
    const setDraft = vi.fn()
    usePiStore.setState({ setDraft })
    show()
    const u = userEvent.setup()
    await u.type(screen.getByRole('combobox', { name: 'Message' }), 'half a thought')
    expect(setDraft).toHaveBeenLastCalledWith('k', true)
    act(() =>
      usePiStore.setState((st) => ({ sessions: { ...st.sessions, k2: emptySession('k2', 'C:\\other') }, activeKey: 'k2' }))
    )
    expect(screen.getByRole('combobox', { name: 'Message' })).toHaveValue('')
    act(() => usePiStore.setState({ activeKey: 'k' }))
    const box = screen.getByRole('combobox', { name: 'Message' })
    expect(box).toHaveValue('half a thought')
    await u.clear(box)
    expect(setDraft).toHaveBeenLastCalledWith('k', false)
  })

  it('a new or reused session puts focus in the composer', () => {
    show()
    const box = screen.getByRole('combobox', { name: 'Message' })
    expect(box).not.toHaveFocus()
    act(() => usePiStore.setState((s) => ({ composerFocus: s.composerFocus + 1 })))
    expect(box).toHaveFocus()
  })

  it('8. an exited process shows its stderr tail', () => {
    show({ messages: [user('hi')], status: 'exited', error: 'Pi exited (code 1).\nmodel not found' })
    expect(screen.getByRole('alert')).toHaveTextContent('model not found')
    expect(screen.getByRole('combobox', { name: 'Message' })).toBeDisabled()
  })

  it('8. a failed send shows its error', async () => {
    const send = vi.fn(async () => ({ ok: false as const, error: 'Agent is streaming' }))
    vi.stubGlobal('window', Object.assign(window, { pi: { send } as unknown as PiApi }))
    const { prompt } = usePiStore.getInitialState()
    act(() => usePiStore.setState({ prompt }))
    show({ messages: [user('hi')] })
    await userEvent.type(screen.getByRole('combobox', { name: 'Message' }), 'again{Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent('Agent is streaming')
  })

  it('shows compacting and retrying status lines', () => {
    show({ messages: [user('hi')], status: 'compacting' })
    expect(screen.getByRole('status')).toHaveTextContent('Compacting')
    setSession({ status: 'retrying' })
    expect(screen.getByRole('status')).toHaveTextContent('Retrying')
  })
})
