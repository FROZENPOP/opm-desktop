// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PiApi } from '../../../shared/ipc'
import { emptySession, usePiStore } from '../store'
import type { AppActions } from '../features/chat'
import { SHORTCUTS } from '../features/chat/hotkeys'
import { openModelMenu } from '../features/controls/open-request'
import { App } from './app'

// The shell is under test, not the features. Setting `boom.section` makes that feature throw while rendering.
const boom = vi.hoisted(() => ({ section: '' }))
// The app actions the shell passes to Conversation for the composer's slash commands.
const passed = vi.hoisted(() => ({ app: undefined as AppActions | undefined }))
const maybeThrow = (name: string): void => {
  if (boom.section === name) throw new Error(`${name} exploded`)
}
vi.mock('../features/sidebar', () => ({
  Sidebar: () => {
    maybeThrow('Sidebar')
    return (
      <div data-testid="sidebar">
        <button type="button">first row</button>
        <input role="searchbox" aria-label="Search sessions" />
      </div>
    )
  }
}))
vi.mock('../features/chat', () => ({
  Conversation: (props: {
    controls?: React.ReactNode
    dialog?: React.ReactNode
    voice?: (insert: (text: string) => void) => React.ReactNode
    app?: AppActions
  }) => {
    maybeThrow('Conversation')
    passed.app = props.app
    return (
      <div data-testid="conversation">
        {props.controls}
        {props.dialog}
        {props.voice?.((text) => (document.body.dataset.inserted = text))}
      </div>
    )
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
vi.mock('../features/panels', () => ({
  ContextPanel: () => {
    maybeThrow('Context')
    return <div data-testid="context" />
  },
  EnvironmentPanel: () => {
    maybeThrow('Environment')
    return <div data-testid="environment" />
  },
  ActivityPanel: ({ pendingApprovals }: { pendingApprovals: Record<string, number> }) => {
    maybeThrow('Activity')
    return <div data-testid="activity">{JSON.stringify(pendingApprovals)}</div>
  }
}))
vi.mock('../features/permissions', () => ({
  PermissionPicker: () => {
    maybeThrow('Permission level')
    return <div data-testid="permission-picker" />
  },
  ExtensionUiHost: () => {
    maybeThrow('Extension dialogs')
    return <div data-testid="extension-ui-host" />
  },
  ExtensionUiCard: () => {
    maybeThrow('Dialog')
    return <div data-testid="extension-ui-card" />
  }
}))
vi.mock('../features/voice', () => ({
  VoiceButton: ({ onTranscript }: { onTranscript: (text: string) => void }) => {
    maybeThrow('Voice')
    return (
      <button type="button" data-testid="voice" onClick={() => onTranscript('spoken words')}>
        mic
      </button>
    )
  }
}))
vi.mock('../features/permissions/pending', () => ({ usePendingApprovals: () => ({ k1: 2 }) }))

let open: ReturnType<typeof vi.fn<PiApi['open']>>
let focusSession: ((key: string) => void) | undefined

// A controllable matchMedia: `setNarrow(true)` fires 'change' like a window shrinking past the breakpoint.
// Widths: narrow (<= 700) is also crowded (<= 1000).
let narrow = false
let crowded = false
let mqListeners: (() => void)[] = []
const setNarrow = (v: boolean): void => {
  narrow = v
  act(() => mqListeners.forEach((l) => l()))
}
const setCrowded = (v: boolean): void => {
  crowded = v
  act(() => mqListeners.forEach((l) => l()))
}

const press = (key: string, init: KeyboardEventInit = {}): boolean =>
  fireEvent.keyDown(window, { key, ctrlKey: true, ...init })

beforeEach(() => {
  open = vi.fn<PiApi['open']>(async () => ({ key: 'k2' }))
  const send = vi.fn(async () => ({ ok: false as const, error: 'not in this test' }))
  const onFocusSession: PiApi['onFocusSession'] = (cb) => {
    focusSession = cb
    return () => (focusSession = undefined)
  }
  vi.stubGlobal('pi', { open, send, onEvent: () => () => {}, onExit: () => () => {}, onFocusSession })
  narrow = false
  crowded = false
  boom.section = ''
  mqListeners = []
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return query.includes('700px') ? narrow : narrow || crowded
    },
    addEventListener: (_: string, l: () => void) => mqListeners.push(l),
    removeEventListener: (_: string, l: () => void) => (mqListeners = mqListeners.filter((x) => x !== l))
  }))
  usePiStore.setState({ sessions: { k1: emptySession('k1', 'C:/work') }, activeKey: 'k1', opening: undefined, error: undefined })
  localStorage.clear()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('done notifications', () => {
  it('focusSession(key) from main makes that session active; an unknown key changes nothing', () => {
    usePiStore.setState({ sessions: { k1: emptySession('k1', 'C:/work'), k2: emptySession('k2', 'C:/other') }, activeKey: 'k1' })
    const { unmount } = render(<App />)
    act(() => focusSession!('k2'))
    expect(usePiStore.getState().activeKey).toBe('k2')
    act(() => focusSession!('gone'))
    expect(usePiStore.getState().activeKey).toBe('k2')
    unmount()
    expect(focusSession).toBeUndefined()
  })
})

describe('shell shortcuts', () => {
  it('Ctrl+N opens a new session in the active folder, sidebar expanded or collapsed', async () => {
    // The active session has a message, so Ctrl+N opens a new one (an empty session would be reused instead).
    const used = (): void =>
      act(() =>
        usePiStore.setState((s) => {
          const k = s.activeKey
          return k ? { sessions: { ...s.sessions, [k]: { ...s.sessions[k], messages: [{ role: 'user', content: 'hi', timestamp: 1 }] } } } : s
        })
      )
    render(<App />)
    expect(screen.getByTestId('sidebar')).toBeTruthy()
    used()
    await act(async () => void press('n'))
    expect(open).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenLastCalledWith({ cwd: 'C:/work' })

    act(() => void press('b'))
    expect(screen.queryByTestId('sidebar')).toBeNull()
    used()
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

describe('Ctrl+K session search', () => {
  const searchbox = (): HTMLElement | null => screen.queryByRole('searchbox', { name: 'Search sessions' })

  it('focuses the search field from anywhere and prevents the default; a held key does nothing more', () => {
    render(<App />)
    const voice = screen.getByTestId('voice')
    voice.focus()
    act(() => expect(fireEvent.keyDown(voice, { key: 'k', ctrlKey: true })).toBe(false))
    expect(document.activeElement).toBe(searchbox())
    voice.focus()
    act(() => expect(press('K', { repeat: true })).toBe(false))
    expect(document.activeElement).toBe(voice)
  })

  it('opens the collapsed sidebar first', () => {
    render(<App />)
    act(() => void press('b'))
    expect(searchbox()).toBeNull()
    act(() => void press('k'))
    expect(document.activeElement).toBe(searchbox())
    act(() => void press('k')) // already open: stays open
    expect(document.activeElement).toBe(searchbox())
  })

  it('narrow: opens the drawer and focuses the search field, not the first row', () => {
    render(<App />)
    setNarrow(true)
    expect(searchbox()).toBeNull()
    act(() => void press('k'))
    expect(screen.getByRole('button', { name: 'Hide sessions' }).getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(searchbox())
  })

  it('crowded with the right pane open: opens the overlay sidebar', () => {
    render(<App />)
    setCrowded(true)
    act(() => void press('j'))
    expect(searchbox()).toBeNull()
    act(() => void press('k'))
    expect(document.querySelector('[data-layout]')?.getAttribute('data-layout')).toBe('compact')
    expect(document.activeElement).toBe(searchbox())
  })

  it('does nothing with Shift or mid-IME-composition', () => {
    render(<App />)
    act(() => void press('b'))
    act(() => {
      expect(press('k', { shiftKey: true })).toBe(true)
      expect(press('k', { isComposing: true })).toBe(true)
    })
    expect(searchbox()).toBeNull()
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
    ['Permission level', 'permission-picker'],
    ['Diff pane', 'diff'],
    ['Context', 'context'],
    ['Environment', 'environment'],
    ['Activity', 'activity'],
    ['Extension dialogs', 'extension-ui-host'],
    ['Voice', 'voice'],
    ['Dialog', 'extension-ui-card']
  ] as const

  // Bodies of closed sections are still mounted, so query hidden elements too.
  const alert = (): HTMLElement => screen.getByRole('alert', { hidden: true })

  it.each(sections)('a throw in %s shows its alert and leaves the other sections mounted', (name) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    boom.section = name
    render(<App />)
    expect(alert().textContent).toContain(`${name} failed to render.`)
    for (const [other, testId] of sections) {
      if (other === name) continue
      // The pickers live inside Conversation, so they go down with it.
      if (name === 'Conversation' && ['Controls', 'Permission level', 'Voice', 'Dialog'].includes(other)) continue
      expect(screen.getByTestId(testId)).toBeTruthy()
    }
  })

  it.each([
    ['Conversation', 'conversation'],
    ['Controls', 'controls'],
    ['Permission level', 'permission-picker'],
    ['Diff pane', 'diff'],
    ['Context', 'context'],
    ['Environment', 'environment']
  ] as const)('%s, failed on one session, recovers when another session becomes active', (name, testId) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    boom.section = name
    render(<App />)
    expect(alert().textContent).toContain(`${name} failed to render.`)
    boom.section = ''
    act(() => usePiStore.setState({ sessions: { ...usePiStore.getState().sessions, k3: emptySession('k3', 'C:/ok') }, activeKey: 'k3' }))
    expect(screen.queryByRole('alert', { hidden: true })).toBeNull()
    expect(screen.getByTestId(testId)).toBeTruthy()
  })
})

describe('right pane', () => {
  const pane = (): HTMLElement => document.getElementById('right-pane')!
  const isOpen = (): boolean => !pane().hidden
  const toggle = (): HTMLElement => screen.getByRole('button', { name: /right pane/ })
  // Section headers are named by title then summary ("Changes No changes").
  const header = (name: string): HTMLElement => screen.getByRole('button', { name: new RegExp(`^${name}\\b`) })
  const isExpanded = (name: string): boolean => header(name).getAttribute('aria-expanded') === 'true'
  const bodyOf = (testId: string): HTMLElement => screen.getByTestId(testId).closest<HTMLElement>('[role=region]')!
  const summary = (s: string): string => screen.getByTestId(`summary-${s}`).textContent ?? ''
  // Through the store action, as the transcript's edit rows do; undefined clears it like DiffPane's close.
  const setTarget = (diffTarget: string | undefined): void =>
    act(() => (diffTarget === undefined ? usePiStore.getState().closeDiff() : usePiStore.getState().openDiff(diffTarget)))

  it('the toggle and Ctrl+J open and close it, with aria-expanded', () => {
    render(<App />)
    expect(isOpen()).toBe(false)
    expect(toggle().getAttribute('aria-expanded')).toBe('false')
    expect(toggle().getAttribute('aria-controls')).toBe('right-pane')
    act(() => void fireEvent.click(toggle()))
    expect(isOpen()).toBe(true)
    expect(toggle().getAttribute('aria-expanded')).toBe('true')
    act(() => void expect(press('j')).toBe(false)) // prevented
    expect(isOpen()).toBe(false)
    act(() => void press('j'))
    expect(isOpen()).toBe(true)
    act(() => void press('j', { repeat: true }))
    expect(isOpen()).toBe(true)
  })

  it('is one column of four collapsible sections in order, no tab strip; each body stays mounted', () => {
    render(<App />)
    act(() => void press('j'))
    expect(screen.getByRole('complementary', { name: 'Details' })).toBe(pane())
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.queryAllByRole('tab')).toEqual([])
    const ids = { Changes: 'diff', Context: 'context', Environment: 'environment', Activity: 'activity' }
    const headers = [...pane().querySelectorAll('h2 > button')]
    expect(headers.map((h) => h.querySelector('span')?.textContent)).toEqual(Object.keys(ids))
    expect(Object.keys(ids).map(isExpanded)).toEqual([true, false, false, false]) // Changes open by default
    for (const [name, testId] of Object.entries(ids)) {
      const body = bodyOf(testId)
      expect(header(name).getAttribute('aria-controls')).toBe(body.id)
      expect(body.getAttribute('aria-labelledby')).toBe(header(name).getAttribute('aria-labelledby'))
      expect(header(name).querySelector('svg')).toBeTruthy() // the chevron
      const was = isExpanded(name)
      act(() => void fireEvent.click(header(name)))
      expect(isExpanded(name)).toBe(!was)
      expect(body.hidden).toBe(was)
    }
    for (const testId of Object.values(ids)) expect(screen.getByTestId(testId)).toBeTruthy() // mounted, open or not
    expect(screen.getByTestId('activity').textContent).toBe('{"k1":2}') // usePendingApprovals reaches ActivityPanel
  })

  it('remembers which sections are open across launches', () => {
    const first = render(<App />)
    act(() => void press('j'))
    act(() => void fireEvent.click(header('Changes')))
    act(() => void fireEvent.click(header('Environment')))
    first.unmount()
    render(<App />)
    act(() => void press('j'))
    expect(['Changes', 'Context', 'Environment', 'Activity'].map(isExpanded)).toEqual([false, false, true, false])
  })

  it('summaries: Changes files, Context percent with a bar, Environment folder and branch, Activity running; live', async () => {
    const { recordBranch, recordPercent } = await import('../features/panels/summary')
    const edit = (id: string, path: string): unknown => ({ type: 'toolCall', id, name: 'edit', arguments: { path } })
    const assistant = (...content: unknown[]): unknown => ({ role: 'assistant', content })
    render(<App />)
    act(() => void press('j'))
    expect(summary('changes')).toBe('No changes')
    expect(summary('context')).toBe('')
    expect(summary('environment')).toBe('work')
    expect(summary('activity')).toBe('Idle')
    const s = (patch: object): void =>
      act(() => usePiStore.setState((st) => ({ sessions: { ...st.sessions, k1: { ...st.sessions.k1, ...patch } } })))
    s({ messages: [assistant(edit('a', 'C:/work/a.ts'), { type: 'toolCall', id: 'r', name: 'read', arguments: { path: 'C:/work/b.ts' } })] })
    expect(summary('changes')).toBe('1 file')
    s({ messages: [assistant(edit('a', 'C:/work/a.ts'), edit('b', 'C:/work/a.ts'))], tools: { c: { toolCallId: 'c', toolName: 'write', args: { path: 'C:/work/c.ts' }, state: 'running' } } })
    expect(summary('changes')).toBe('2 files')
    act(() => recordPercent('k1', 53.4))
    expect(summary('context')).toBe('53%')
    expect(screen.getByTestId('summary-context').querySelector<HTMLElement>('[aria-hidden] > span')?.style.width).toBe('53%')
    act(() => recordBranch('k1', { cwd: usePiStore.getState().sessions.k1.cwd, name: 'main' }))
    expect(summary('environment')).toBe('work · main')
    s({ status: 'running' })
    expect(summary('activity')).toBe('1 running')
    expect(screen.getByRole('button', { name: 'Activity', description: '1 running' })).toBe(header('Activity'))
  })

  it('openDiff opens the pane and the Changes section; closing calls closeDiff and returns focus to the toggle', () => {
    render(<App />)
    act(() => void press('j'))
    act(() => void fireEvent.click(header('Changes'))) // collapsed
    act(() => void press('j'))
    setTarget('call_e')
    expect(isOpen()).toBe(true)
    expect(isExpanded('Changes')).toBe(true)
    expect(JSON.parse(localStorage.getItem('opm.pane.sections') ?? '{}').changes).toBe(true)
    const closeDiff = vi.spyOn(usePiStore.getState(), 'closeDiff')
    usePiStore.setState({ closeDiff })
    const close = screen.getByRole('button', { name: 'Close pane' })
    close.focus()
    act(() => void fireEvent.click(close))
    expect(isOpen()).toBe(false)
    expect(closeDiff).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(toggle())
  })

  it('openDiff scrolls the column to Changes, every time, also for the toolCallId already shown', () => {
    render(<App />)
    const column = pane().querySelector<HTMLElement>('section')!.parentElement!
    Object.defineProperty(pane().querySelector('[data-section=changes]'), 'offsetTop', { value: 0 })
    const scrolls: number[] = []
    Object.defineProperty(column, 'scrollTop', { get: () => 0, set: (v: number) => void scrolls.push(v) })
    setTarget('call_e')
    expect(scrolls).toEqual([0])
    act(() => void fireEvent.click(header('Changes')))
    setTarget('call_e') // same id: the store's diffTarget doesn't change
    expect(isExpanded('Changes')).toBe(true)
    expect(scrolls).toEqual([0, 0])
    act(() => void press('j')) // closed (closeDiff clears the target)
    expect(isOpen()).toBe(false)
    usePiStore.setState({ sessions: { k1: { ...emptySession('k1', 'C:/work'), diffTarget: 'call_e' } } })
    setTarget('call_e')
    expect(isOpen()).toBe(true)
    expect(scrolls).toHaveLength(3)
  })

  it('mounting with a non-zero diffRequest (and a diff set) leaves the pane closed', () => {
    usePiStore.setState({ diffRequest: 7, sessions: { k1: { ...emptySession('k1', 'C:/work'), diffTarget: 'call_e' } } })
    render(<App />)
    expect(isOpen()).toBe(false)
  })

  it('closing the diff from inside Changes leaves the pane open on its other sections', () => {
    render(<App />)
    setTarget('call_e')
    expect(isOpen()).toBe(true)
    setTarget(undefined)
    expect(isOpen()).toBe(true)
  })

  it('Esc inside the pane closes it without reaching the window un-prevented; a feature’s own Esc wins', () => {
    render(<App />)
    act(() => void press('j'))
    let reachedWindowUnprevented = false
    const onWindowKey = (e: KeyboardEvent): void => void (reachedWindowUnprevented ||= !e.defaultPrevented)
    window.addEventListener('keydown', onWindowKey)
    const env = screen.getByTestId('context')
    env.addEventListener('keydown', (e) => e.preventDefault(), { once: true })
    act(() => void fireEvent.keyDown(env, { key: 'Escape' }))
    expect(isOpen()).toBe(true)
    act(() => void fireEvent.keyDown(header('Changes'), { key: 'Escape' }))
    window.removeEventListener('keydown', onWindowKey)
    expect(isOpen()).toBe(false)
    expect(reachedWindowUnprevented).toBe(false)
  })

  it('narrow: the pane takes the width and the conversation is hidden but mounted; the toggle is in the top bar', () => {
    render(<App />)
    setNarrow(true)
    const main = screen.getByRole('main', { hidden: true })
    expect(screen.getByTestId('shell-topbar').contains(toggle())).toBe(true)
    expect(main.style.visibility).toBe('')
    setTarget('call_e')
    expect(isOpen()).toBe(true)
    expect(main.style.visibility).toBe('hidden')
    expect(main.style.position).toBe('absolute')
    expect(screen.getByTestId('conversation')).toBeTruthy()
    expect(document.querySelector('[data-layout]')?.getAttribute('data-pane')).toBe('open')
    act(() => void fireEvent.click(toggle()))
    expect(isOpen()).toBe(false)
    expect(main.style.visibility).toBe('')
  })

  it('crowded (<= 1000 px): opening the pane turns the sidebar into the overlay; closing brings it back', () => {
    render(<App />)
    setCrowded(true)
    expect(screen.getByTestId('sidebar')).toBeTruthy() // pane closed: still three columns
    expect(screen.queryByTestId('shell-topbar')).toBeNull()
    act(() => void press('j'))
    const shell = document.querySelector('[data-layout]')!
    expect(shell.getAttribute('data-layout')).toBe('compact')
    expect(screen.queryByTestId('sidebar')).toBeNull()
    expect(screen.getByRole('main').style.visibility).toBe('') // side by side, not the narrow takeover
    const bar = screen.getByTestId('shell-topbar')
    expect(bar.contains(toggle())).toBe(true)
    act(() => void fireEvent.click(screen.getByRole('button', { name: 'Show sessions' })))
    expect(screen.getByTestId('sidebar')).toBeTruthy() // as an overlay
    act(() => void press('j'))
    expect(shell.getAttribute('data-layout')).toBe('wide')
    expect(screen.getByTestId('sidebar')).toBeTruthy()
  })

  it('wide: the conversation stays visible beside the pane, and the toggle is in the right rail', () => {
    render(<App />)
    setTarget('call_e')
    expect(isOpen()).toBe(true)
    expect(screen.getByRole('main').style.visibility).toBe('')
    expect(screen.queryByTestId('shell-topbar')).toBeNull()
    expect(toggle()).toBeTruthy()
  })

  it("passes VoiceButton through Conversation's voice slot (its transcript goes to insert) and ExtensionUiCard as dialog", () => {
    render(<App />)
    const conversation = screen.getByTestId('conversation')
    expect(conversation.contains(screen.getByTestId('extension-ui-card'))).toBe(true)
    act(() => void fireEvent.click(screen.getByTestId('voice')))
    expect(conversation.contains(screen.getByTestId('voice'))).toBe(true)
    expect(document.body.dataset.inserted).toBe('spoken words')
  })

  it('mounts ExtensionUiHost once and the permission picker beside the controls', () => {
    render(<App />)
    expect(screen.getAllByTestId('extension-ui-host')).toHaveLength(1)
    expect(screen.getByTestId('conversation').contains(screen.getByTestId('permission-picker'))).toBe(true)
    const order = screen.getByTestId('controls').compareDocumentPosition(screen.getByTestId('permission-picker'))
    expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy() // after the other pickers
  })
})

describe('settings', () => {
  const gear = (): HTMLElement => screen.getByRole('button', { name: 'Settings' })
  const paneToggle = (): HTMLElement => screen.getByRole('button', { name: /right pane/ })

  it('wide: the gear sits in the right rail beside the pane toggle and opens a modal Settings dialog', () => {
    render(<App />)
    expect(screen.queryByTestId('shell-topbar')).toBeNull()
    expect(gear().parentElement).toBe(paneToggle().parentElement)
    expect(gear().title).toBe('Settings (Ctrl+,)')
    expect(screen.queryByRole('dialog')).toBeNull()
    gear().focus()
    act(() => void fireEvent.click(gear()))
    const dialog = screen.getByRole('dialog', { name: 'Settings' })
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    act(() => void fireEvent.click(screen.getByRole('button', { name: 'Close settings' })))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(gear())
  })

  it('compact: the gear sits in the top bar beside the pane toggle', () => {
    render(<App />)
    setNarrow(true)
    const bar = screen.getByTestId('shell-topbar')
    expect(bar.contains(gear())).toBe(true)
    expect(gear().nextElementSibling).toBe(paneToggle())
    act(() => void fireEvent.click(gear()))
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy()
  })

  it('Ctrl+, opens Settings; Esc in it closes it without reaching window listeners, and focus goes back', () => {
    render(<App />)
    const before = screen.getByRole('button', { name: 'first row' })
    before.focus()
    expect(press(',')).toBe(false) // defaultPrevented
    act(() => {})
    const dialog = screen.getByRole('dialog', { name: 'Settings' })
    expect(dialog.contains(document.activeElement)).toBe(true)
    const onWindowKey = vi.fn()
    window.addEventListener('keydown', onWindowKey)
    act(() => void fireEvent.keyDown(document.activeElement!, { key: 'Escape' }))
    act(() => void fireEvent.keyDown(document.activeElement!, { key: 'j', ctrlKey: true }))
    window.removeEventListener('keydown', onWindowKey)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(before)
    expect(onWindowKey).toHaveBeenCalledTimes(1) // only the Ctrl+J after it closed
  })
})

describe("the composer's app commands", () => {
  const app = (): AppActions => passed.app as AppActions
  const header = (name: string): HTMLElement => screen.getByRole('button', { name: new RegExp(`^${name}$`) })

  it('every Ctrl shortcut the shell answers is in the /help list, and every listed one is answered', () => {
    render(<App />)
    const answered = [...'abcdefghijklmnopqrstuvwxyz,./;'].filter((key) => !press(key)) // defaultPrevented
    expect(answered.sort()).toEqual(SHORTCUTS.flatMap((s) => (s.mod ? [s.mod] : [])).sort())
  })

  it('on Windows the Windows key is no shortcut, alone or with Ctrl; Ctrl keeps its tooltips', () => {
    render(<App />)
    for (const { mod } of SHORTCUTS) {
      if (!mod) continue
      expect(press(mod, { ctrlKey: false, metaKey: true })).toBe(true)
      expect(press(mod, { metaKey: true })).toBe(true)
      expect(press(mod, { shiftKey: true })).toBe(true)
      expect(press(mod, { altKey: true })).toBe(true)
      expect(press(mod, { keyCode: 229 })).toBe(true)
    }
    const titles = [...document.querySelectorAll('[title]')].map((e) => e.getAttribute('title'))
    expect(titles).toEqual(expect.arrayContaining(['Sessions (Ctrl+B)', 'Right pane (Ctrl+J)', 'Settings (Ctrl+,)', 'Close pane (Ctrl+J)']))
  })

  it('/session shows the right pane with Context and Environment expanded, and remembers them', () => {
    render(<App />)
    expect(document.getElementById('right-pane')!.hidden).toBe(true)
    act(() => app().showSession())
    expect(document.getElementById('right-pane')!.hidden).toBe(false)
    expect(header('Context').getAttribute('aria-expanded')).toBe('true')
    expect(header('Environment').getAttribute('aria-expanded')).toBe('true')
    expect(JSON.parse(localStorage.getItem('opm.pane.sections') ?? '{}')).toMatchObject({ context: true, environment: true })
  })

  it('/settings and /instructions open Settings; /resume focuses the search; /model is the menu opener', () => {
    render(<App />)
    act(() => app().openSettings('instructions'))
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy()
    act(() => void fireEvent.click(screen.getByRole('button', { name: 'Close settings' })))
    act(() => app().openSettings())
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy()
    act(() => void fireEvent.click(screen.getByRole('button', { name: 'Close settings' })))
    act(() => app().focusSearch())
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Search sessions' }))
    expect(app().openModelMenu).toBe(openModelMenu)
  })

  it('/theme goes to main like Settings; /quit takes the tray path; /new starts a session in the same folder', async () => {
    const setTheme = vi.fn(async () => {})
    const quit = vi.fn(async () => {})
    vi.stubGlobal('pi', { ...window.pi, setTheme, quit })
    render(<App />)
    await app().setTheme('dark')
    expect(setTheme).toHaveBeenCalledWith('dark')
    app().quit()
    expect(quit).toHaveBeenCalledTimes(1)
    act(() => app().newSession())
    expect(open).toHaveBeenCalledWith({ cwd: 'C:/work' })
  })
})


describe('layout: corner toggle and resize handles', () => {
  const sidebarShown = (): boolean => screen.queryByTestId('sidebar') !== null
  const corner = (): HTMLElement => screen.getByRole('button', { name: /sessions$/ })

  it('wide: the top-left toggle and Ctrl+B share one state, it keeps focus, and the choice survives a relaunch', () => {
    const { unmount } = render(<App />)
    expect(screen.queryByTestId('shell-topbar')).toBeNull()
    expect(corner().getAttribute('aria-label')).toBe('Hide sessions')
    expect(corner().getAttribute('aria-expanded')).toBe('true')
    corner().focus()
    act(() => void fireEvent.click(corner()))
    expect(sidebarShown()).toBe(false)
    expect(document.activeElement).toBe(corner())
    expect(corner().getAttribute('aria-label')).toBe('Show sessions')
    act(() => void press('b'))
    expect(sidebarShown()).toBe(true)
    expect(corner().getAttribute('aria-expanded')).toBe('true')
    act(() => void press('b'))
    unmount()
    render(<App />)
    expect(sidebarShown()).toBe(false)
    expect(corner().getAttribute('aria-label')).toBe('Show sessions')
  })

  it('compact: no corner toggle and no sidebar handle; the top bar toggle is the only one', () => {
    render(<App />)
    setNarrow(true)
    expect(screen.getAllByRole('button', { name: /sessions$/ })).toHaveLength(1)
    expect(screen.getByTestId('shell-topbar').contains(corner())).toBe(true)
    expect(screen.queryByRole('separator')).toBeNull()
  })

  it('each handle is a separator with its values; arrows resize by 16 px, double-click resets, widths survive', () => {
    const { unmount } = render(<App />)
    const sidebarHandle = (): HTMLElement => screen.getByRole('separator', { name: 'Resize sessions sidebar' })
    expect(sidebarHandle().getAttribute('aria-orientation')).toBe('vertical')
    expect(sidebarHandle().getAttribute('aria-valuenow')).toBe('260')
    expect(sidebarHandle().getAttribute('aria-valuemin')).toBe('200')
    expect(sidebarHandle().getAttribute('aria-valuemax')).toBe('480')
    act(() => void fireEvent.keyDown(sidebarHandle(), { key: 'ArrowRight' }))
    expect(sidebarHandle().getAttribute('aria-valuenow')).toBe('276')
    expect(document.querySelector<HTMLElement>('[data-layout]')?.style.getPropertyValue('--sidebar-width')).toBe('276px')
    act(() => void fireEvent.doubleClick(sidebarHandle()))
    expect(sidebarHandle().getAttribute('aria-valuenow')).toBe('260')
    act(() => void fireEvent.keyDown(sidebarHandle(), { key: 'ArrowLeft' }))
    expect(sidebarHandle().getAttribute('aria-valuenow')).toBe('244')

    expect(screen.queryByRole('separator', { name: 'Resize right pane' })).toBeNull() // only while the pane is open
    act(() => void press('j'))
    const paneHandle = (): HTMLElement => screen.getByRole('separator', { name: 'Resize right pane' })
    // jsdom's window is 1024 wide: 1024 - rail 40 - sidebar 244 - centre 420 = 320.
    expect(paneHandle().getAttribute('aria-valuemin')).toBe('280')
    expect(paneHandle().getAttribute('aria-valuemax')).toBe('320')
    expect(paneHandle().getAttribute('aria-valuenow')).toBe('320')
    act(() => void fireEvent.keyDown(paneHandle(), { key: 'ArrowRight' })) // the pane's left edge moves right: narrower
    expect(paneHandle().getAttribute('aria-valuenow')).toBe('304')
    act(() => void fireEvent.keyDown(paneHandle(), { key: 'ArrowLeft' }))
    act(() => void fireEvent.keyDown(paneHandle(), { key: 'ArrowLeft' })) // capped at the max
    expect(paneHandle().getAttribute('aria-valuenow')).toBe('320')
    act(() => void fireEvent.keyDown(paneHandle(), { key: 'ArrowRight' }))
    unmount()
    render(<App />)
    expect(sidebarHandle().getAttribute('aria-valuenow')).toBe('244')
    act(() => void press('j'))
    expect(paneHandle().getAttribute('aria-valuenow')).toBe('304')
  })
})
