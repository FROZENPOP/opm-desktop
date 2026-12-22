// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PiApi, SessionSummary } from '../../shared/ipc'
import { App } from './app/app'
import { drafts } from './features/chat/drafts'
import { SHORTCUTS } from './features/chat/hotkeys'
import { emptySession, usePiStore } from './store'

// The real app as macOS shows it, on any machine: platform.ts reads the user agent once, so it is set before the
// imports run. Every other renderer test sees jsdom's own user agent, which is not a Mac's, and covers Windows.
vi.hoisted(() =>
  Object.defineProperty(navigator, 'userAgent', {
    value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Electron/44.7.2 Safari/537.36',
    configurable: true
  })
)

const getUserMedia = vi.fn()
const recorders: FakeRecorder[] = []
class FakeRecorder {
  state: 'inactive' | 'recording' = 'inactive'
  mimeType = 'audio/webm'
  onstop: (() => void) | null = null
  constructor() {
    recorders.push(this)
  }
  start(): void {
    this.state = 'recording'
  }
  stop(): void {
    this.state = 'inactive'
    this.onstop?.()
  }
}

const saved: SessionSummary = { file: '/s/a.jsonl', cwd: '/work', id: 'a', name: 'Saved one', firstPrompt: 'q', updatedAt: Date.now() }
const open = vi.fn<PiApi['open']>(async () => ({ key: 'k2' }))

beforeEach(async () => {
  recorders.length = 0
  getUserMedia.mockResolvedValue({ getTracks: () => [{ stop: () => {} }] })
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true })
  vi.stubGlobal('MediaRecorder', FakeRecorder)
  vi.stubGlobal('CSS', { highlights: new Map() })
  vi.stubGlobal('Highlight', class {})
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
  vi.stubGlobal('pi', {
    open,
    send: async () => ({ ok: false, error: 'not in this test' }),
    onEvent: () => () => {},
    onExit: () => () => {},
    onFocusSession: () => () => {},
    listSessions: async () => ({ sessions: [saved], unreadable: 0 }),
    getEnvironment: async () => ({ cwd: '/work', piVersion: '1', providers: [] }),
    getTheme: async () => 'system',
    getInstructions: async () => ({ path: '/a/AGENTS.md', text: '' }),
    voiceStatus: async () => ({ ready: true }),
    transcribe: async () => ({ text: 'spoken' })
  })
  Element.prototype.scrollIntoView = () => {} // jsdom has none
  localStorage.clear()
  drafts.clear()
  usePiStore.setState({
    sessions: { k: { ...emptySession('k', '/work'), messages: [{ role: 'user', content: 'hello', timestamp: 1 }] } },
    activeKey: 'k',
    opening: undefined,
    error: undefined
  })
  render(<App />)
  await screen.findByText('Saved one')
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

const composer = (): HTMLElement => screen.getByRole('combobox', { name: 'Message' })
/** False when the app took the key (prevented its default). */
const press = (key: string, init: KeyboardEventInit): boolean => {
  let free = true
  act(() => void (free = fireEvent.keyDown(composer(), { key, ...init })))
  return free
}

describe('shortcuts', () => {
  it('Cmd+N, F, K, B, J and comma do what Ctrl does on Windows', async () => {
    expect(press('k', { metaKey: true })).toBe(false)
    expect(screen.getByRole('searchbox', { name: 'Search sessions' })).toHaveFocus()
    expect(press('b', { metaKey: true })).toBe(false)
    expect(screen.queryByRole('complementary', { name: 'Sessions' })).toBeNull()
    expect(press('j', { metaKey: true })).toBe(false)
    expect(screen.getByRole('button', { name: 'Hide right pane' })).toBeInTheDocument()
    expect(press('f', { metaKey: true })).toBe(false)
    expect(screen.getByRole('textbox', { name: 'Find' })).toHaveFocus()
    expect(press('n', { metaKey: true })).toBe(false)
    await waitFor(() => expect(open).toHaveBeenCalledWith(expect.objectContaining({ cwd: '/work' })))
    expect(press(',', { metaKey: true })).toBe(false)
    expect(await screen.findByRole('dialog', { name: 'Settings' })).toBeInTheDocument()
  })

  it('answers exactly the keys /help lists, and none of them with Ctrl, Ctrl+Cmd, Shift, Option or in an IME', () => {
    const keys = [...'abcdefghijklmnopqrstuvwxyz,./;']
    const taken = (init: KeyboardEventInit): string[] => keys.filter((k) => !press(k, { repeat: true, ...init }))
    expect(taken({ metaKey: true }).sort()).toEqual(SHORTCUTS.flatMap((s) => (s.mod ? [s.mod] : [])).sort())
    expect(taken({ ctrlKey: true })).toEqual([])
    expect(taken({ ctrlKey: true, metaKey: true })).toEqual([])
    expect(taken({ metaKey: true, shiftKey: true })).toEqual([])
    expect(taken({ metaKey: true, altKey: true })).toEqual([])
    expect(taken({ metaKey: true, isComposing: true })).toEqual([])
    expect(taken({ metaKey: true, keyCode: 229 })).toEqual([])
    // A held key (repeat) is taken but does nothing.
    expect(screen.getByRole('complementary', { name: 'Sessions' })).toBeInTheDocument()
    expect(open).not.toHaveBeenCalled()
  })
})

describe('labels and words', () => {
  /** Every tooltip, placeholder and label on screen, and all the text. */
  const seen = (): string[] => [
    ...[...document.querySelectorAll('*')].flatMap((e) => ['title', 'placeholder', 'aria-label'].flatMap((a) => e.getAttribute(a) ?? [])),
    document.body.textContent ?? ''
  ]

  it('tooltips show the Mac keys, and Ctrl is nowhere', async () => {
    press('j', { metaKey: true })
    const all = seen()
    for (const t of ['New session (⌘N)', 'Search sessions (⌘K)', 'Sessions (⌘B)', 'Right pane (⌘J)', 'Close pane (⌘J)', 'Settings (⌘,)', 'Voice input (or hold Option+Space)'])
      expect(all).toContain(t)
    expect(all.filter((t) => /Ctrl|Alt\+|Windows|Recycle/.test(t))).toEqual([])
  })

  it('/help lists the Mac keys', async () => {
    await userEvent.type(composer(), '/help{Enter}')
    const list = within(screen.getByRole('dialog', { name: 'Commands and shortcuts' })).getByLabelText('Keyboard shortcuts')
    expect(within(list).getAllByRole('term').map((t) => t.textContent)).toEqual(
      ['Enter', 'Shift+Enter', 'Option+Enter', 'Esc', '/', '⌘N', '⌘F', '⌘K', '⌘B', '⌘J', '⌘,', '⌘= / ⌘-', '⌘0']
    )
    expect(seen().filter((t) => /Ctrl|Alt\+/.test(t))).toEqual([])
  })

  it('while Pi works, the composer says Option+Enter', () => {
    act(() => usePiStore.setState((st) => ({ sessions: { k: { ...st.sessions.k, status: 'running' } } })))
    expect(composer()).toHaveAttribute('placeholder', 'Enter to steer, Option+Enter to queue a follow-up')
  })

  it('a deleted session goes to the Trash, and System follows macOS', async () => {
    await userEvent.pointer({ keys: '[MouseRight]', target: screen.getByText('Saved one') })
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
    expect(screen.getByRole('alertdialog')).toHaveTextContent('It moves to the Trash.')
    press(',', { metaKey: true })
    expect(await screen.findByText('System follows macOS')).toBeInTheDocument()
  })

  it('a move whose old copy stayed behind says Trash, for a closed session and for an open one', async () => {
    const said = (file: string): string => `Moved, but the old copy couldn't go to the Trash, so this session also shows in its old folder: ${file}`
    Object.assign(window.pi, { pickFolder: async () => '/new', moveSession: async (file: string) => ({ file: '/new/a.jsonl', leftover: file }), close: async () => {} })
    await userEvent.pointer({ keys: '[MouseRight]', target: screen.getByText('Saved one') })
    await userEvent.click(screen.getByRole('menuitem', { name: 'Move to folder…' }))
    expect(await screen.findByText(said('/s/a.jsonl'))).toBeInTheDocument()

    act(() => usePiStore.setState((st) => ({ sessions: { k: { ...st.sessions.k, sessionFile: '/s/live.jsonl' } } })))
    await act(async () => void (await usePiStore.getState().moveSession('k', '/new')))
    expect(usePiStore.getState().sessions.k2.error).toBe(said('/s/live.jsonl'))
  })

  it('a denied microphone names System Settings', async () => {
    getUserMedia.mockRejectedValue(Object.assign(new Error('no'), { name: 'NotAllowedError' }))
    fireEvent.click(screen.getByRole('button', { name: 'Start voice input' }))
    expect(await screen.findByText('Microphone access was denied. Allow it in System Settings > Privacy & Security > Microphone.')).toBeInTheDocument()
  })
})

describe('hold Option+Space to talk', () => {
  // What macOS sends for the key: Option turns it into a non-breaking space.
  const NBSP = { code: 'Space', key: '\u00a0', altKey: true }
  const SPACE = { code: 'Space', key: ' ' }
  const recording = (): Promise<HTMLElement> => screen.findByRole('button', { name: 'Stop voice input' })
  const idle = (): Promise<HTMLElement> => screen.findByRole('button', { name: 'Start voice input' })

  for (const [first, up] of [
    ['Space', NBSP],
    ['Option', { code: 'AltLeft', key: 'Alt' }]
  ] as const)
    it(`records while held, types nothing, and stops when ${first} is released first`, async () => {
      composer().focus()
      expect(fireEvent.keyDown(composer(), NBSP)).toBe(false)
      await recording()
      expect(fireEvent.keyDown(composer(), { ...NBSP, repeat: true })).toBe(false)
      expect(recorders.map((r) => r.state)).toEqual(['recording'])
      fireEvent.keyUp(composer(), up)
      expect(recorders.map((r) => r.state)).toEqual(['inactive'])
      if (first === 'Option') {
        // Space is still down and repeats without Option: still nothing typed. Once released, it is a normal key.
        expect(fireEvent.keyDown(composer(), { ...SPACE, repeat: true })).toBe(false)
        fireEvent.keyUp(composer(), SPACE)
      }
      expect(fireEvent.keyDown(composer(), SPACE)).toBe(true)
      expect(fireEvent.keyDown(composer(), { ...SPACE, repeat: true })).toBe(true)
      await idle()
      expect(getUserMedia).toHaveBeenCalledTimes(1)
    })

  it('leaves Ctrl+Space, Cmd+Option+Space, an IME, and other fields alone', async () => {
    composer().focus()
    for (const init of [{ ...SPACE, ctrlKey: true }, { ...NBSP, metaKey: true }, { ...NBSP, ctrlKey: true }])
      expect(fireEvent.keyDown(composer(), init)).toBe(true)
    const ime = createEvent.keyDown(composer(), { ...NBSP, isComposing: true })
    expect(fireEvent(composer(), ime)).toBe(true)
    const search = screen.getByRole('searchbox', { name: 'Search sessions' })
    search.focus()
    expect(fireEvent.keyDown(search, NBSP)).toBe(true)
    await act(async () => {})
    expect(getUserMedia).not.toHaveBeenCalled()
  })
})
