// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PiApi } from '../../../shared/ipc'
import { emptySession, usePiStore } from '../store'
import { App } from './app'

// The shell is under test, not the features. Setting `boom.section` makes that feature throw while rendering.
const boom = vi.hoisted(() => ({ section: '' }))
const maybeThrow = (name: string): void => {
  if (boom.section === name) throw new Error(`${name} exploded`)
}
vi.mock('../features/sidebar', () => ({
  Sidebar: () => {
    maybeThrow('Sidebar')
    return (
      <div data-testid="sidebar">
        <button type="button">first row</button>
      </div>
    )
  }
}))
vi.mock('../features/chat', () => ({
  Conversation: ({ controls }: { controls?: React.ReactNode }) => {
    maybeThrow('Conversation')
    return <div data-testid="conversation">{controls}</div>
  }
}))
vi.mock('../features/controls', () => ({
  Controls: () => {
    maybeThrow('Controls')
    return <div data-testid="controls" />
  }
}))
vi.mock('../features/diff', () => ({
  DiffPane: () => {
    maybeThrow('Diff pane')
    return <div data-testid="diff" />
  }
}))

let open: ReturnType<typeof vi.fn<PiApi['open']>>

// A controllable matchMedia: `setNarrow(true)` fires 'change' like a window shrinking past the breakpoint.
let narrow = false
let mqListeners: (() => void)[] = []
const setNarrow = (v: boolean): void => {
  narrow = v
  act(() => mqListeners.forEach((l) => l()))
}

const press = (key: string, init: KeyboardEventInit = {}): boolean =>
  fireEvent.keyDown(window, { key, ctrlKey: true, ...init })

beforeEach(() => {
  open = vi.fn<PiApi['open']>(async () => ({ key: 'k2' }))
  const send = vi.fn(async () => ({ ok: false as const, error: 'not in this test' }))
  vi.stubGlobal('pi', { open, send, onEvent: () => () => {}, onExit: () => () => {} })
  narrow = false
  boom.section = ''
  mqListeners = []
  vi.stubGlobal('matchMedia', () => ({
    get matches() {
      return narrow
    },
    addEventListener: (_: string, l: () => void) => mqListeners.push(l),
    removeEventListener: (_: string, l: () => void) => (mqListeners = mqListeners.filter((x) => x !== l))
  }))
  usePiStore.setState({ sessions: { k1: emptySession('k1', 'C:/work') }, activeKey: 'k1', opening: undefined, error: undefined })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('shell shortcuts', () => {
  it('Ctrl+N opens a new session in the active folder, sidebar expanded or collapsed', async () => {
    render(<App />)
    expect(screen.getByTestId('sidebar')).toBeTruthy()
    await act(async () => void press('n'))
    expect(open).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenLastCalledWith({ cwd: 'C:/work' })

    act(() => void press('b'))
    expect(screen.queryByTestId('sidebar')).toBeNull()
    await act(async () => void press('n'))
    expect(open).toHaveBeenCalledTimes(2)

    act(() => void press('b'))
    expect(screen.getByTestId('sidebar')).toBeTruthy()
  })

  it('ignores a held key and presses while a session is opening, but still prevents the default', async () => {
    render(<App />)
    await act(async () => expect(press('n', { repeat: true })).toBe(false)) // false = defaultPrevented
    usePiStore.setState({ opening: { cwd: 'C:/work' } })
    await act(async () => expect(press('n')).toBe(false))
    expect(open).not.toHaveBeenCalled()
  })

  it('does nothing mid-IME-composition', () => {
    render(<App />)
    act(() => {
      expect(press('b', { isComposing: true })).toBe(true)
      expect(press('n', { isComposing: true })).toBe(true)
    })
    expect(screen.getByTestId('sidebar')).toBeTruthy()
    expect(open).not.toHaveBeenCalled()
  })

  it('Ctrl+N with no session goes back to the empty state without opening', async () => {
    usePiStore.setState({ activeKey: undefined })
    render(<App />)
    await act(async () => void press('n'))
    expect(open).not.toHaveBeenCalled()
  })
})

describe('narrow windows', () => {
  const sidebarShown = (): boolean => screen.queryByTestId('sidebar') !== null

  it('collapses below the breakpoint, opens as an overlay with Ctrl+B, and returns when wide again', () => {
    render(<App />)
    expect(sidebarShown()).toBe(true)
    setNarrow(true)
    expect(sidebarShown()).toBe(false)
    act(() => void press('b'))
    expect(sidebarShown()).toBe(true)
    expect(document.querySelector('[data-layout]')?.getAttribute('data-layout')).toBe('narrow')
    setNarrow(false)
    expect(sidebarShown()).toBe(true)
    setNarrow(true)
    expect(sidebarShown()).toBe(false) // the overlay doesn't reopen by itself
  })

  it('stays closed when wide again if the user closed it', () => {
    render(<App />)
    act(() => void press('b'))
    setNarrow(true)
    setNarrow(false)
    expect(sidebarShown()).toBe(false)
  })
})

describe('narrow overlay', () => {
  const sidebarShown = (): boolean => screen.queryByTestId('sidebar') !== null

  it('puts the toggle in its own top bar row, outside and above every feature', () => {
    render(<App />)
    expect(screen.queryByTestId('shell-topbar')).toBeNull()
    setNarrow(true)
    act(() => void press('b')) // overlay open too: it must also sit below the bar
    const toggle = screen.getByRole('button', { name: 'Hide sessions' })
    const bar = screen.getByTestId('shell-topbar')
    expect(bar.contains(toggle)).toBe(true)
    const columns = bar.nextElementSibling
    expect(bar.parentElement).toBe(columns?.parentElement)
    for (const id of ['sidebar', 'conversation', 'controls', 'diff']) {
      const feature = screen.getByTestId(id)
      expect(columns?.contains(feature)).toBe(true)
      expect(bar.contains(feature)).toBe(false)
      expect(feature.contains(toggle)).toBe(false)
    }
  })

  it('has a keyboard-reachable toggle only in the narrow layout, and moves focus in and back', () => {
    render(<App />)
    expect(screen.queryByRole('button', { name: 'Show sessions' })).toBeNull()
    setNarrow(true)
    const toggle = screen.getByRole('button', { name: 'Show sessions' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    act(() => void fireEvent.click(toggle))
    expect(sidebarShown()).toBe(true)
    expect(document.activeElement?.textContent).toBe('first row')
    act(() => void fireEvent.click(screen.getByRole('button', { name: 'Hide sessions' })))
    expect(sidebarShown()).toBe(false)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Show sessions' }))
  })

  it('Esc closes it without reaching chat’s window Esc (no abort)', () => {
    render(<App />)
    setNarrow(true)
    act(() => void press('b'))
    let reachedWindowUnprevented = false
    const onWindowKey = (e: KeyboardEvent): void => void (reachedWindowUnprevented ||= !e.defaultPrevented)
    window.addEventListener('keydown', onWindowKey)
    act(() => void fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }))
    window.removeEventListener('keydown', onWindowKey)
    expect(sidebarShown()).toBe(false)
    expect(reachedWindowUnprevented).toBe(false)
  })

  it('Esc already handled inside the sidebar (rename, menu) leaves the overlay open', () => {
    render(<App />)
    setNarrow(true)
    act(() => void press('b'))
    const row = screen.getByRole('button', { name: 'first row' })
    row.addEventListener('keydown', (e) => e.preventDefault())
    act(() => void fireEvent.keyDown(row, { key: 'Escape' }))
    expect(sidebarShown()).toBe(true)
  })

  it('closes when a session is picked or a new one starts opening', () => {
    render(<App />)
    setNarrow(true)
    act(() => void press('b'))
    act(() => usePiStore.setState({ sessions: { ...usePiStore.getState().sessions, k3: emptySession('k3', 'C:/other') }, activeKey: 'k3' }))
    expect(sidebarShown()).toBe(false)
    act(() => void press('b'))
    act(() => usePiStore.setState({ opening: { cwd: 'C:/work' } }))
    expect(sidebarShown()).toBe(false)
  })
})

describe('feature boundaries in the shell', () => {
  const sections = [
    ['Sidebar', 'sidebar'],
    ['Conversation', 'conversation'],
    ['Controls', 'controls'],
    ['Diff pane', 'diff']
  ] as const

  it.each(sections)('a throw in %s shows its alert and leaves the other sections mounted', (name) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    boom.section = name
    render(<App />)
    expect(screen.getByRole('alert').textContent).toContain(`${name} failed to render.`)
    for (const [other, testId] of sections) {
      if (other === name) continue
      // Controls live inside Conversation, so they go down with it.
      if (name === 'Conversation' && other === 'Controls') continue
      expect(screen.getByTestId(testId)).toBeTruthy()
    }
  })

  it.each([
    ['Conversation', 'conversation'],
    ['Controls', 'controls'],
    ['Diff pane', 'diff']
  ] as const)('%s, failed on one session, recovers when another session becomes active', (name, testId) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    boom.section = name
    render(<App />)
    expect(screen.getByRole('alert').textContent).toContain(`${name} failed to render.`)
    boom.section = ''
    act(() => usePiStore.setState({ sessions: { ...usePiStore.getState().sessions, k3: emptySession('k3', 'C:/ok') }, activeKey: 'k3' }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByTestId(testId)).toBeTruthy()
  })
})

describe('narrow layout with the diff pane open', () => {
  const main = (): HTMLElement => screen.getByRole('main', { hidden: true })
  const wrapper = (): HTMLElement => screen.getByTestId('pane-wrapper')
  const openDiff = (): void =>
    act(() => usePiStore.setState({ sessions: { k1: { ...emptySession('k1', 'C:/work'), diffTarget: 'call_e' } } }))

  it('hides the conversation without unmounting it and gives the pane the full width', () => {
    render(<App />)
    setNarrow(true)
    expect(main().style.visibility).toBe('')
    expect(wrapper().style.getPropertyValue('--pane-width')).toBe('100%')

    openDiff()
    expect(main().style.visibility).toBe('hidden')
    expect(main().style.position).toBe('absolute')
    expect(screen.getByTestId('conversation', {})).toBeTruthy() // still mounted
    expect(wrapper().style.getPropertyValue('--pane-width')).toBe('100%')
    expect(wrapper().contains(screen.getByTestId('diff'))).toBe(true)

    act(() => usePiStore.setState({ sessions: { k1: emptySession('k1', 'C:/work') } }))
    expect(main().style.visibility).toBe('')
  })

  it('leaves the wide layout side by side and --pane-width unset', () => {
    render(<App />)
    openDiff()
    expect(main().style.visibility).toBe('')
    expect(wrapper().style.getPropertyValue('--pane-width')).toBe('')
  })
})
