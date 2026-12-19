// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AssistantMessage } from '../../../../shared/ipc'
import { emptySession, usePiStore, type UiMessage } from '../../store'
import { handleShellKey } from '../../app/shortcuts'
import { Transcript } from '../chat/transcript'
import { findRanges } from './find-matches'
import { REFRESH_MS } from './find-bar'
import { requestFind } from './find-request'

vi.mock('./find-matches', async (orig) => {
  const real = await orig<typeof import('./find-matches')>()
  return { ...real, findRanges: vi.fn(real.findRanges) }
})

// jsdom has no layout and no Custom Highlight API: zero rects, a scrollBy that records, and a registry.
const registry = new Map<string, Set<Range>>()
class FakeHighlight extends Set<Range> {
  priority = 0
  constructor(...ranges: Range[]) {
    super(ranges)
  }
}
const observers = { made: 0, live: 0 }
const RealObserver = globalThis.MutationObserver
class CountingObserver extends RealObserver {
  constructor(cb: MutationCallback) {
    super(cb)
    observers.made++
  }
  observe(target: Node, options?: MutationObserverInit): void {
    observers.live++
    super.observe(target, options)
  }
  disconnect(): void {
    observers.live--
    super.disconnect()
  }
}

const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
const assistant = (content: AssistantMessage['content'], extra: Partial<AssistantMessage> = {}): AssistantMessage => ({
  role: 'assistant',
  content,
  api: 'fake',
  provider: 'fake',
  model: 'm',
  usage,
  stopReason: 'stop',
  timestamp: 1,
  ...extra
})

const set = (messages: UiMessage[], status: 'idle' | 'running' = 'idle'): void =>
  usePiStore.setState({
    sessions: {
      k: { ...emptySession('k', 'C:\\w'), status, messages },
      k2: { ...emptySession('k2', 'C:\\w'), messages: [{ role: 'user', content: 'other needle', timestamp: 1 }] }
    },
    activeKey: 'k'
  })

const ctrlF = (extra: KeyboardEventInit = {}): KeyboardEvent => {
  const e = new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, cancelable: true, ...extra })
  act(() => handleShellKey(e, () => {}, () => {}))
  return e
}
const field = (): HTMLInputElement => screen.getByRole('textbox', { name: 'Find' })
const type = (text: string): void => void act(() => void fireEvent.change(field(), { target: { value: text } }))
const count = (): string => screen.getByRole('search').querySelector('[role="status"]')!.textContent ?? ''

beforeEach(() => {
  registry.clear()
  observers.made = 0
  observers.live = 0
  vi.stubGlobal('CSS', { highlights: registry })
  vi.stubGlobal('Highlight', FakeHighlight)
  vi.stubGlobal('MutationObserver', CountingObserver)
  Range.prototype.getBoundingClientRect = () => new DOMRect()
  Element.prototype.scrollBy = vi.fn()
  vi.mocked(findRanges).mockClear()
  set([
    { role: 'user', content: 'Where is the needle?', timestamp: 1 },
    assistant([
      { type: 'thinking', thinking: 'a hidden needle' },
      { type: 'text', text: 'The **Needle** is here, a needle.' },
      { type: 'toolCall', id: 't1', name: 'bash', arguments: { command: 'echo needle' } }
    ])
  ])
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const mount = (): void => {
  render(
    <>
      <Transcript sessionKey="k" />
      <textarea aria-label="Message" />
    </>
  )
}

it('closed, it costs nothing; Ctrl+F opens it focused, again refocuses and selects; Shift or Alt does not', () => {
  mount()
  expect(screen.queryByRole('search')).toBeNull()
  expect(observers.made).toBe(0)
  ctrlF({ shiftKey: true })
  ctrlF({ altKey: true })
  expect(screen.queryByRole('search')).toBeNull()
  expect(ctrlF().defaultPrevented).toBe(true)
  expect(field()).toHaveFocus()
  type('needle')
  act(() => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }).focus())
  ctrlF()
  expect(field()).toHaveFocus()
  expect([field().selectionStart, field().selectionEnd]).toEqual([0, 6])
})

it('with no conversation on screen, Ctrl+F does nothing', () => {
  expect(() => requestFind()).not.toThrow()
  render(<textarea aria-label="Message" />)
  ctrlF()
  expect(screen.queryByRole('search')).toBeNull()
})

it('matches visible text across markup, ignoring case, and marks them with the current one distinct', () => {
  mount()
  ctrlF()
  type('needle')
  // The question and the reply's two; not the collapsed thinking or the tool row's button.
  expect(count()).toBe('1 of 3')
  expect([...registry.get('find-match')!].map(String)).toEqual(['needle', 'Needle', 'needle'])
  expect([...registry.get('find-current')!].map(String)).toEqual(['needle'])
  expect((registry.get('find-current') as FakeHighlight).priority).toBe(1)
  type('needle is here')
  expect(count()).toBe('1 of 1')
  type('zzz')
  expect(count()).toBe('No matches')
  expect(registry.size).toBe(0)
})

it('Enter and Shift+Enter move and wrap, and stop auto-follow', () => {
  mount()
  ctrlF()
  type('needle')
  expect(screen.queryByRole('button', { name: /Jump to latest/ })).toBeNull()
  const key = (shiftKey = false): void => void act(() => void fireEvent.keyDown(field(), { key: 'Enter', shiftKey }))
  key()
  expect(count()).toBe('2 of 3')
  expect([...registry.get('find-current')!][0]).toBe([...registry.get('find-match')!][1])
  expect(screen.getByRole('button', { name: /Jump to latest/ })).toBeInTheDocument()
  key()
  key()
  expect(count()).toBe('1 of 3')
  key(true)
  expect(count()).toBe('3 of 3')
})

it('Escape anywhere in the bar closes it, clears the marks, focuses the composer and never reaches the window', () => {
  set(usePiStore.getState().sessions.k.messages, 'running')
  mount()
  for (const target of [() => field(), () => screen.getByRole('button', { name: 'Next match' })]) {
    ctrlF()
    type('needle')
    expect(registry.size).toBe(2)
    const onWindow = vi.fn()
    window.addEventListener('keydown', onWindow)
    const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    act(() => void target().dispatchEvent(e))
    window.removeEventListener('keydown', onWindow)
    expect(onWindow).not.toHaveBeenCalled() // the composer's Esc never sees it, so the run goes on
    expect(e.defaultPrevented).toBe(true)
    expect(screen.queryByRole('search')).toBeNull()
    expect(registry.size).toBe(0)
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveFocus()
    expect(observers.live).toBe(0)
  }
})

it('switching session closes it', () => {
  const { rerender } = render(<Transcript sessionKey="k" />)
  ctrlF()
  type('needle')
  rerender(<Transcript sessionKey="k2" />)
  expect(screen.queryByRole('search')).toBeNull()
  expect(registry.size).toBe(0)
})

it('while text streams in, searches again at most four times a second, keeping the current match; closed, no timer', async () => {
  vi.useFakeTimers()
  mount()
  ctrlF()
  type('needle')
  act(() => void fireEvent.keyDown(field(), { key: 'Enter' }))
  expect(count()).toBe('2 of 3')
  vi.mocked(findRanges).mockClear()
  const base = usePiStore.getState().sessions.k.messages
  // A reply streaming for one second, a delta every 20 ms, each adding a needle.
  let text = ''
  for (let t = 0; t < 1000; t += 20) {
    text += ' needle'
    set([...base, assistant([{ type: 'text', text }], { stopReason: 'pending', timestamp: 2 })], 'running')
    await act(async () => void vi.advanceTimersByTime(20))
  }
  await act(async () => void vi.advanceTimersByTime(REFRESH_MS))
  expect(vi.mocked(findRanges).mock.calls.length).toBeGreaterThan(0)
  expect(vi.mocked(findRanges).mock.calls.length).toBeLessThanOrEqual(5) // 1 s plus the last window
  expect(count()).toBe(`2 of ${3 + 50}`) // still the reply's first needle
  // A delta lands just before closing: its pending search is cancelled, and later deltas cost nothing.
  set([...base, assistant([{ type: 'text', text: text + ' more' }], { stopReason: 'pending', timestamp: 2 })], 'running')
  await act(async () => {})
  act(() => void fireEvent.keyDown(field(), { key: 'Escape' }))
  expect(observers.live).toBe(0)
  vi.mocked(findRanges).mockClear()
  set([...base, assistant([{ type: 'text', text: text + ' more needle' }], { stopReason: 'pending', timestamp: 2 })], 'running')
  await act(async () => void vi.advanceTimersByTime(2000))
  expect(findRanges).not.toHaveBeenCalled()
})

const enter = (): void => void act(() => void fireEvent.keyDown(field(), { key: 'Enter' }))
const pause = (ms: number): Promise<void> => act(async () => void (await new Promise((r) => setTimeout(r, ms))))
const reply = (text: string, stopReason: AssistantMessage['stopReason'] = 'pending'): AssistantMessage =>
  assistant([{ type: 'text', text }], { stopReason, timestamp: 2 })
const Q: UiMessage = { role: 'user', content: 'q', timestamp: 1 }

it('the current match stays the same one when its text node is rewritten by a delta', async () => {
  set([Q, reply('needle one needle two needle three')], 'running')
  mount()
  ctrlF()
  type('needle')
  enter()
  enter()
  expect(count()).toBe('3 of 3')
  set([Q, reply('needle one needle two needle three and more')], 'running')
  await pause(REFRESH_MS + 100)
  expect(count()).toBe('3 of 3')
  set([Q, reply('needle one needle two needle three and more needle')], 'running')
  await pause(REFRESH_MS + 100)
  expect(count()).toBe('3 of 4')
})

it('the current match stays the same one when a streaming code block is highlighted again', async () => {
  const code = '```js\nconst needle = 1\nfoo(needle)\nbar(needle)\n'
  set([Q, reply(code)], 'running')
  mount()
  await vi.waitFor(() => expect(document.querySelector('.shiki')).not.toBeNull(), { timeout: 8000 })
  ctrlF()
  type('needle')
  enter()
  enter()
  expect(count()).toBe('3 of 3')
  const before = document.querySelector('.shiki')
  set([Q, reply(code + 'baz()\n')], 'running')
  const seen = [count()]
  for (let i = 0; i < 20; i++) {
    await pause(50)
    if (seen.at(-1) !== count()) seen.push(count())
  }
  expect(document.querySelector('.shiki')).not.toBe(before) // the highlighter swapped the HTML
  expect(seen).toEqual(['3 of 3'])
}, 15000)

it('the current match stays the same one when the reply settles to a full parse', async () => {
  const text = 'needle one needle two [x][r] needle three\n\npara needle\n\n[r]: http://a.b'
  set([Q, reply(text)], 'running')
  mount()
  ctrlF()
  type('needle')
  enter()
  enter()
  enter()
  expect(count()).toBe('4 of 4')
  set([Q, reply(text, 'stop')])
  await pause(REFRESH_MS + 100)
  expect(screen.getByRole('link', { name: 'x' })).toBeInTheDocument() // settled: the reference resolved
  expect(count()).toBe('4 of 4')
})

it('stops at 1,000 matches ("1,000+"), adds ranges one by one, and reads little layout to find the first in view', () => {
  vi.stubGlobal(
    'Highlight',
    class extends FakeHighlight {
      constructor(...ranges: Range[]) {
        if (ranges.length > 100) throw new RangeError('Maximum call stack size exceeded')
        super(...ranges)
      }
    }
  )
  set([Q, assistant([{ type: 'text', text: 'needle '.repeat(1500) }])])
  mount()
  let reads = 0
  Range.prototype.getBoundingClientRect = () => {
    reads++
    return new DOMRect(0, -100, 10, 10) // every match above the view
  }
  ctrlF()
  type('needle')
  expect(count()).toBe('1 of 1,000+')
  expect(registry.get('find-match')!.size).toBe(1000)
  expect(reads).toBeLessThanOrEqual(20)
  act(() => set([Q, assistant([{ type: 'text', text: 'needle '.repeat(1000) }])]))
  type('needl')
  expect(count()).toBe('1 of 1,000')
})

it('code-block language labels and button labels do not match', () => {
  set([Q, assistant([{ type: 'text', text: '```\nabc\n```' }])])
  mount()
  ctrlF()
  type('text')
  expect(count()).toBe('No matches')
})

it('an Escape during IME composition never reaches the window and leaves the bar open', () => {
  set(usePiStore.getState().sessions.k.messages, 'running')
  mount()
  ctrlF()
  const onWindow = vi.fn()
  window.addEventListener('keydown', onWindow)
  act(() => void fireEvent.keyDown(field(), { key: 'Escape', isComposing: true }))
  window.removeEventListener('keydown', onWindow)
  expect(onWindow).not.toHaveBeenCalled()
  expect(screen.getByRole('search')).toBeInTheDocument()
})

it('does nothing when the conversation is hidden (the right pane covers it)', () => {
  render(
    <div style={{ visibility: 'hidden' }}>
      <Transcript sessionKey="k" />
    </div>
  )
  ctrlF()
  expect(screen.queryByRole('search', { hidden: true })).toBeNull()
})

it('moving to a match near the bottom during a run keeps following off until the user goes back', async () => {
  set([Q, reply('needle top')], 'running')
  mount()
  const s = screen.getByRole('log').parentElement as HTMLElement
  let top = 0
  let h = 2000
  Object.defineProperties(s, {
    clientHeight: { get: () => 500 },
    scrollHeight: { get: () => h },
    scrollTop: { get: () => top, set: (v: number) => void (top = Math.max(0, Math.min(v, h - 500))) }
  })
  s.getBoundingClientRect = () => new DOMRect(0, 0, 500, 500)
  act(() => void fireEvent.scroll(s)) // the user is at the top: not following
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 1900 - top, 50, 20) // the match is in the last screen
  s.scrollBy = ((o: ScrollToOptions) => {
    s.scrollTop = top + (o.top ?? 0)
    fireEvent.scroll(s)
  }) as typeof s.scrollBy
  ctrlF()
  type('needle')
  top = 0 // the user scrolls back up, then moves to the match
  act(() => void fireEvent.scroll(s))
  enter()
  expect(1900 - top).toBeLessThan(500) // shown, and the view reached the bottom
  h = 4000
  set([Q, reply('needle top plus lots more')], 'running')
  await pause(50)
  expect(1900 - top).toBeGreaterThanOrEqual(0) // still in view: following stayed off
  expect(screen.getByRole('button', { name: /Jump to latest/ })).toBeInTheDocument()
  // The user's own scroll to the bottom turns it back on.
  act(() => void fireEvent.wheel(s))
  s.scrollTop = h
  act(() => void fireEvent.scroll(s))
  expect(screen.queryByRole('button', { name: /Jump to latest/ })).toBeNull()
})

it('a session switch forgets that find left the bottom: the next session follows again', () => {
  set([Q, reply('needle top')], 'running')
  const view = render(<Transcript sessionKey="k" />)
  const s = screen.getByRole('log').parentElement as HTMLElement
  let top = 1500
  Object.defineProperties(s, {
    clientHeight: { get: () => 500 },
    scrollHeight: { get: () => 2000 },
    scrollTop: { get: () => top, set: (v: number) => void (top = Math.max(0, Math.min(v, 1500))) }
  })
  ctrlF()
  type('needle')
  enter()
  act(() => void fireEvent.scroll(s)) // at the bottom, but find put it there
  expect(screen.getByRole('button', { name: /Jump to latest/ })).toBeInTheDocument()
  view.rerender(<Transcript sessionKey="k2" />)
  act(() => void fireEvent.scroll(s)) // the other session opens at its bottom
  expect(screen.queryByRole('button', { name: /Jump to latest/ })).toBeNull()
})
