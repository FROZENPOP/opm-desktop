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

it('Escape anywhere in the bar closes it, clears the marks, focuses the composer and is default-prevented', () => {
  set(usePiStore.getState().sessions.k.messages, 'running')
  mount()
  for (const target of [() => field(), () => screen.getByRole('button', { name: 'Next match' })]) {
    ctrlF()
    type('needle')
    expect(registry.size).toBe(2)
    let prevented = false
    const onWindow = (e: KeyboardEvent): void => void (prevented = e.defaultPrevented)
    window.addEventListener('keydown', onWindow)
    act(() => void fireEvent.keyDown(target(), { key: 'Escape' }))
    window.removeEventListener('keydown', onWindow)
    expect(prevented).toBe(true) // so the composer's Esc doesn't stop the run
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
