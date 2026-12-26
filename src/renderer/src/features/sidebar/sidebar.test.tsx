// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PiApi, SessionSummary } from '../../../../shared/ipc'
import { emptySession, usePiStore } from '../../store'
import { Sidebar } from '.'

const now = Date.now()
const list: SessionSummary[] = [
  { file: 'C:\\s\\--a--\\3.jsonl', id: '3', cwd: 'C:\\work\\alpha', name: 'Newest alpha', updatedAt: now - 60_000 },
  { file: 'C:\\s\\--b--\\2.jsonl', id: '2', cwd: 'C:\\work\\beta', firstPrompt: 'fix the beta bug', updatedAt: now - 3_600_000 },
  { file: 'C:\\s\\--a--\\1.jsonl', id: '1', cwd: 'C:\\work\\alpha', firstPrompt: 'older alpha', updatedAt: now - 86_400_000 }
]

let pi: { [K in keyof PiApi]: ReturnType<typeof vi.fn> }
const initial = usePiStore.getState()

beforeEach(() => {
  pi = {
    open: vi.fn(),
    close: vi.fn(async () => {}),
    send: vi.fn(),
    onEvent: vi.fn(),
    onExit: vi.fn(),
    listSessions: vi.fn(async () => ({ sessions: list, unreadable: 0 })),
    renameSession: vi.fn(async () => {}),
    deleteSession: vi.fn(async () => {}),
    moveSession: vi.fn(async (_file: string, cwd: string): Promise<{ file: string; leftover?: string }> => ({ file: `${cwd}\\moved.jsonl` })),
    pickFolder: vi.fn(),
    readFile: vi.fn(),
    readImage: vi.fn(),
    respondExtensionUi: vi.fn(),
    voiceStatus: vi.fn(),
    transcribe: vi.fn(),
    getEnvironment: vi.fn()
  }
  ;(window as unknown as { pi: typeof pi }).pi = pi
  usePiStore.setState({ ...initial, sessions: {}, activeKey: undefined, openSession: vi.fn(async () => 'k'), closeSession: vi.fn(async () => {}) }, true)
})
afterEach(cleanup)

const openOne = (status: 'idle' | 'running' | 'exited', active = true): void =>
  usePiStore.setState({
    sessions: { k1: { ...emptySession('k1', 'C:\\work\\beta', 'c:/s/--b--/2.jsonl'), status } },
    activeKey: active ? 'k1' : undefined
  })

const rows = async (): Promise<HTMLElement[]> => {
  await screen.findByText('Newest alpha')
  return screen.getAllByRole('button').filter((b) => b.hasAttribute('data-row'))
}

describe('Sidebar', () => {
  it('groups by folder, groups and rows newest first, folder path in a tooltip', async () => {
    render(<Sidebar />)
    await screen.findByText('Newest alpha')
    const groups = screen.getAllByRole('region')
    expect(groups.map((g) => g.getAttribute('aria-label'))).toEqual(['alpha', 'beta'])
    expect(screen.getByRole('heading', { name: 'alpha' })).toHaveAttribute('title', 'C:\\work\\alpha')
    const alphaRows = within(groups[0]).getAllByRole('button').filter((b) => b.hasAttribute('data-row'))
    expect(alphaRows.map((r) => r.textContent)).toEqual(['Newest alpha1m', 'older alpha1d'])
  })

  it('clicking a closed row opens it with its cwd and file; an open one only switches', async () => {
    openOne('idle', false)
    const setActive = vi.spyOn(usePiStore.getState(), 'setActive')
    render(<Sidebar />)
    await userEvent.click(await screen.findByText('Newest alpha'))
    expect(usePiStore.getState().openSession).toHaveBeenCalledWith({ cwd: 'C:\\work\\alpha', sessionFile: 'C:\\s\\--a--\\3.jsonl' })
    await userEvent.click(screen.getByText('fix the beta bug'))
    expect(usePiStore.getState().activeKey).toBe('k1')
    expect(usePiStore.getState().openSession).toHaveBeenCalledTimes(1)
    setActive.mockRestore()
  })

  it('highlights the open session and shows the running dot', async () => {
    openOne('running')
    render(<Sidebar />)
    const beta = (await rows())[2]
    expect(beta).toHaveAttribute('aria-current', 'true')
    expect(within(beta).getByTestId('running')).toBeInTheDocument()
    expect(screen.getAllByTestId('running')).toHaveLength(1)
  })

  it('hidden characters in the name of a folder are spelled out', async () => {
    const rlo = String.fromCodePoint(0x202e)
    pi.listSessions.mockResolvedValue({ sessions: [{ ...list[0], cwd: `/w/bidi${rlo}gnp.exe` }], unreadable: 0 })
    render(<Sidebar />)
    const heading = await screen.findByRole('heading', { name: 'bidi⟨U+202E⟩gnp.exe' })
    expect(heading).toHaveAttribute('title', '/w/bidi⟨U+202E⟩gnp.exe')
    await userEvent.pointer({ keys: '[MouseRight]', target: screen.getByText('Newest alpha') })
    expect(screen.getByRole('menuitem', { name: 'Move to folder…' })).toHaveAttribute('title', '/w/bidi⟨U+202E⟩gnp.exe')
  })

  it('shows an error from listSessions', async () => {
    pi.listSessions.mockRejectedValueOnce(new Error("Error invoking remote method 'sessions:list': Error: EACCES"))
    render(<Sidebar />)
    expect(await screen.findByRole('alert')).toHaveTextContent('EACCES')
  })

  it('shows how many sessions could not be read, next to the ones that loaded', async () => {
    pi.listSessions.mockResolvedValue({ sessions: list, unreadable: 3 })
    render(<Sidebar />)
    expect(await screen.findByRole('status')).toHaveTextContent('3 session files or folders could not be read.')
    expect(screen.getByText('Newest alpha')).toBeInTheDocument()
  })

  it('clicking the row of an exited session closes it and resumes its file once, even on double-click', async () => {
    openOne('exited', false)
    // Like the real store: closeSession drops the session at once, openSession sets opening at once.
    const closeSession = vi.fn(async (key: string) => {
      usePiStore.setState((st) => ({ sessions: Object.fromEntries(Object.entries(st.sessions).filter(([k]) => k !== key)) }))
    })
    const openSession = vi.fn((opts: { cwd: string }) => {
      usePiStore.setState({ opening: { cwd: opts.cwd } })
      return new Promise<undefined>(() => {})
    })
    usePiStore.setState({ closeSession, openSession } as never)
    const user = userEvent.setup()
    render(<Sidebar />)
    await user.dblClick((await rows())[2])
    expect(closeSession).toHaveBeenCalledTimes(1)
    expect(closeSession).toHaveBeenCalledWith('k1')
    expect(openSession).toHaveBeenCalledTimes(1)
    expect(openSession).toHaveBeenCalledWith({ cwd: 'C:\\work\\beta', sessionFile: 'C:\\s\\--b--\\2.jsonl' })
  })

  it('shows the empty state', async () => {
    pi.listSessions.mockResolvedValue({ sessions: [], unreadable: 0 })
    render(<Sidebar />)
    expect(await screen.findByText('No sessions yet')).toBeInTheDocument()
  })

  it('renames from the menu: Enter saves, Esc cancels', async () => {
    const user = userEvent.setup()
    render(<Sidebar />)
    const [first] = await rows()
    await user.pointer({ keys: '[MouseRight]', target: first })
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }))
    const input = screen.getByRole('textbox', { name: 'Session name' })
    await user.clear(input)
    await user.type(input, 'Nope{Escape}')
    expect(pi.renameSession).not.toHaveBeenCalled()

    await user.pointer({ keys: '[MouseRight]', target: (await rows())[0] })
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }))
    await user.clear(screen.getByRole('textbox', { name: 'Session name' }))
    await user.type(screen.getByRole('textbox', { name: 'Session name' }), 'Better name{Enter}')
    expect(pi.renameSession).toHaveBeenCalledWith('C:\\s\\--a--\\3.jsonl', 'Better name')
    await waitFor(() => expect(pi.listSessions.mock.calls.length).toBeGreaterThan(1))
  })

  it.each([
    ['done', undefined],
    ['refused', 'This session went on in another conversation just then.']
  ])('renames an open session through main, which has its Pi do it: %s', async (_, shown) => {
    openOne('idle')
    pi.renameSession.mockImplementation(async () => {
      if (shown) throw new Error(`Error invoking remote method 'sessions:rename': Error: ${shown}`)
      usePiStore.getState().applyEvent('k1', { type: 'session_info_changed', name: 'Beta' }) // Pi says it, then main answers
    })
    const user = userEvent.setup()
    render(<Sidebar />)
    await user.pointer({ keys: '[MouseRight]', target: (await rows())[2] })
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }))
    await user.type(screen.getByRole('textbox', { name: 'Session name' }), '{Control>}a{/Control}Beta{Enter}')
    await waitFor(() => expect(pi.renameSession).toHaveBeenCalledWith('c:/s/--b--/2.jsonl', 'Beta'))
    expect(pi.send).not.toHaveBeenCalled()
    if (shown) {
      expect(await screen.findByRole('alert')).toHaveTextContent(shown)
      expect(usePiStore.getState().sessions.k1.name).toBeUndefined()
    } else {
      await waitFor(() => expect(usePiStore.getState().sessions.k1.name).toBe('Beta'))
      expect(await screen.findByText('Beta')).toBeInTheDocument() // shown before Pi writes it to the file
      expect(screen.queryByRole('alert')).toBeNull()
    }
  })

  it('a double-click on a row starts the same inline rename (the store action for an open session)', async () => {
    openOne('idle')
    const user = userEvent.setup()
    render(<Sidebar />)
    await user.dblClick((await rows())[2])
    const input = screen.getByRole('textbox', { name: 'Session name' })
    expect(input).toHaveFocus()
    await user.type(input, '{Control>}a{/Control}Twice{Enter}')
    await waitFor(() => expect(pi.renameSession).toHaveBeenCalledWith('c:/s/--b--/2.jsonl', 'Twice'))
  })

  it('renames an open session whose Pi exited through its file, not through Pi', async () => {
    openOne('exited')
    const user = userEvent.setup()
    render(<Sidebar />)
    await user.pointer({ keys: '[MouseRight]', target: (await rows())[2] })
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }))
    await user.type(screen.getByRole('textbox', { name: 'Session name' }), '{Control>}a{/Control}Beta{Enter}')
    await waitFor(() => expect(pi.renameSession).toHaveBeenCalledWith('c:/s/--b--/2.jsonl', 'Beta'))
    expect(pi.send).not.toHaveBeenCalled()
    expect(usePiStore.getState().sessions.k1.name).toBe('Beta')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows a failed rename', async () => {
    pi.renameSession.mockRejectedValueOnce(new Error('disk full'))
    const user = userEvent.setup()
    render(<Sidebar />)
    await user.pointer({ keys: '[MouseRight]', target: (await rows())[0] })
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }))
    await user.type(screen.getByRole('textbox', { name: 'Session name' }), 'x{Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent('disk full')
  })

  it('delete asks first, does nothing when cancelled; an open session is closed by main, not before', async () => {
    openOne('idle')
    pi.send.mockResolvedValue({ ok: false, error: 'Pi is not running.' })
    const user = userEvent.setup()
    render(<Sidebar />)
    await user.pointer({ keys: '[MouseRight]', target: (await rows())[2] })
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }))
    const dialog = screen.getByRole('alertdialog')
    expect(dialog).toHaveTextContent('It moves to the Recycle Bin.')
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(pi.deleteSession).not.toHaveBeenCalled()
    expect(usePiStore.getState().closeSession).not.toHaveBeenCalled()

    await user.pointer({ keys: '[MouseRight]', target: (await rows())[2] })
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(pi.deleteSession).toHaveBeenCalledWith('C:\\s\\--b--\\2.jsonl'))
    await waitFor(() => expect(usePiStore.getState().sessions.k1).toBeUndefined())
    expect(usePiStore.getState().closeSession).not.toHaveBeenCalled()
  })

  it('Move to folder moves a closed session by its file, and a live one through the store', async () => {
    pi.pickFolder.mockResolvedValue('C:\\work\\new')
    const moveSession = vi.fn(async () => 'k2')
    usePiStore.setState({ moveSession } as never)
    const user = userEvent.setup()
    render(<Sidebar />)
    await user.pointer({ keys: '[MouseRight]', target: (await rows())[0] })
    await user.click(screen.getByRole('menuitem', { name: 'Move to folder…' }))
    await waitFor(() => expect(pi.moveSession).toHaveBeenCalledWith(list[0].file, 'C:\\work\\new'))
    expect(moveSession).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).toBeNull()

    pi.moveSession.mockResolvedValueOnce({ file: 'x', leftover: list[0].file })
    await user.pointer({ keys: '[MouseRight]', target: (await rows())[0] })
    await user.click(screen.getByRole('menuitem', { name: 'Move to folder…' }))
    expect(await screen.findByRole('alert')).toHaveTextContent("old copy couldn't go to the Recycle Bin")

    openOne('idle')
    await user.pointer({ keys: '[MouseRight]', target: (await rows())[2] })
    await user.click(screen.getByRole('menuitem', { name: 'Move to folder…' }))
    await waitFor(() => expect(moveSession).toHaveBeenCalledWith('k1', 'C:\\work\\new'))
    expect(pi.moveSession).toHaveBeenCalledTimes(2)
  })

  it('keyboard: Tab and arrows reach rows, Enter opens, the menu opens from the keyboard, New session', async () => {
    const user = userEvent.setup()
    render(<Sidebar />)
    const r = await rows()
    await user.tab() // New session
    await user.tab() // Search sessions
    await user.tab() // the alpha folder header
    await user.tab()
    expect(r[0]).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(r[1]).toHaveFocus()
    await user.keyboard('{ArrowUp}{ArrowDown}{ArrowDown}{ArrowDown}') // past the beta header
    expect(r[2]).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(usePiStore.getState().openSession).toHaveBeenCalledWith({ cwd: 'C:\\work\\beta', sessionFile: 'C:\\s\\--b--\\2.jsonl' })

    await user.keyboard('{Shift>}{F10}{/Shift}')
    expect(screen.getByRole('menuitem', { name: 'Rename' })).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('menuitem', { name: 'Move to folder…' })).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()

    // The New session button: from an open session it reopens its folder; with nothing open it clears to the empty state.
    // (Ctrl+N is the shell's and calls the same thing.)
    openOne('idle')
    await user.click(screen.getByRole('button', { name: 'New session' }))
    expect(usePiStore.getState().openSession).toHaveBeenLastCalledWith({ cwd: 'C:\\work\\beta' })
    act(() => usePiStore.setState({ sessions: {}, activeKey: 'gone' }))
    await user.click(screen.getByRole('button', { name: 'New session' }))
    expect(usePiStore.getState().activeKey).toBeUndefined()
  })

  it('a click while a Pi is starting (the launch auto-start) waits for it, then opens the row', async () => {
    let done: () => void = () => {}
    const opened = vi.fn(() => new Promise<void>((r) => (done = r)))
    const openSession = vi.fn(async () => 'k2')
    usePiStore.setState({ opening: { cwd: 'C:\\last' }, opened, openSession } as never)
    const user = userEvent.setup()
    render(<Sidebar />)
    await user.click((await rows())[2])
    expect(opened).toHaveBeenCalled()
    expect(openSession).not.toHaveBeenCalled() // not yet, and not dropped
    act(() => usePiStore.setState({ opening: undefined }))
    await act(async () => done())
    expect(openSession).toHaveBeenCalledWith({ cwd: 'C:\\work\\beta', sessionFile: 'C:\\s\\--b--\\2.jsonl' })
  })

  it('never starts a second Pi while one is opening: double-click a row, repeat New session', async () => {
    // Like the real store: opening is set synchronously and stays set while Pi starts.
    const openSession = vi.fn((opts: { cwd: string }) => {
      usePiStore.setState({ opening: { cwd: opts.cwd } })
      return new Promise<undefined>(() => {})
    })
    openOne('idle')
    usePiStore.setState({ openSession } as never)
    const user = userEvent.setup()
    render(<Sidebar />)
    await user.dblClick((await rows())[0])
    expect(openSession).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: 'New session' }))
    await user.click(screen.getByRole('button', { name: 'New session' }))
    expect(openSession).toHaveBeenCalledTimes(1)
  })

  it('Esc that closes the menu, rename field or delete confirm is default-prevented (so it never aborts a run)', async () => {
    const seen: boolean[] = []
    const onKey = (e: KeyboardEvent): void => void (e.key === 'Escape' && seen.push(e.defaultPrevented))
    window.addEventListener('keydown', onKey)
    try {
      const user = userEvent.setup()
      render(<Sidebar />)
      const open = async (): Promise<void> => user.pointer({ keys: '[MouseRight]', target: (await rows())[0] })
      await open()
      await user.keyboard('{Escape}')
      await open()
      await user.click(screen.getByRole('menuitem', { name: 'Rename' }))
      await user.keyboard('{Escape}')
      await open()
      await user.click(screen.getByRole('menuitem', { name: 'Delete' }))
      await user.keyboard('{Escape}')
      expect(screen.queryByRole('alertdialog')).toBeNull()
      expect(seen).toEqual([true, true, true])
    } finally {
      window.removeEventListener('keydown', onKey)
    }
  })

  // The cause of the flaky test above: closing put focus back on the row a frame later, and that focus could
  // land after the menu had reopened, blur it and close it.
  it.each([
    ['Esc in the menu', async (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Escape}')],
    ['Esc in the rename field', async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(screen.getByRole('menuitem', { name: 'Rename' }))
      await user.keyboard('{Escape}')
    }],
    ['Cancel in the delete confirm', async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(screen.getByRole('menuitem', { name: 'Delete' }))
      await user.click(screen.getByRole('button', { name: 'Cancel' }))
    }]
  ])('after %s the row has focus, and a menu reopened at once stays open over the next frames', async (_, close) => {
    const user = userEvent.setup()
    render(<Sidebar />)
    await user.pointer({ keys: '[MouseRight]', target: (await rows())[0] })
    await close(user)
    const row = (): HTMLElement => screen.getByText('Newest alpha').closest('button') as HTMLElement
    expect(row()).toHaveFocus()
    act(() => void fireEvent.contextMenu(row())) // in the same frame as the close
    for (let i = 0; i < 3; i++) await act(() => new Promise((r) => requestAnimationFrame(r)))
    expect(screen.getByRole('menuitem', { name: 'Rename' })).toHaveFocus()
  })

  it('an open menu stays open across a list refresh', async () => {
    const user = userEvent.setup()
    render(<Sidebar />)
    await user.pointer({ keys: '[MouseRight]', target: (await rows())[0] })
    const n = pi.listSessions.mock.calls.length
    pi.listSessions.mockResolvedValue({ sessions: list.map((s) => ({ ...s })), unreadable: 0 })
    act(() => window.dispatchEvent(new Event('focus')))
    await waitFor(() => expect(pi.listSessions.mock.calls.length).toBe(n + 1))
    await act(() => Promise.resolve())
    expect(screen.getByRole('menuitem', { name: 'Rename' })).toHaveFocus()
  })

  it('refreshes when the window gains focus and when a run settles', async () => {
    openOne('running')
    render(<Sidebar />)
    await rows()
    const n = pi.listSessions.mock.calls.length
    act(() => window.dispatchEvent(new Event('focus')))
    await waitFor(() => expect(pi.listSessions.mock.calls.length).toBe(n + 1))
    act(() => usePiStore.setState((s) => ({ sessions: { k1: { ...s.sessions.k1, status: 'idle' } } })))
    await waitFor(() => expect(pi.listSessions.mock.calls.length).toBe(n + 2))
  })
})

describe('Sidebar search', () => {
  const search = (): HTMLElement => screen.getByRole('searchbox', { name: 'Search sessions' })
  const titles = (): string[] =>
    screen.queryAllByRole('button').filter((b) => b.hasAttribute('data-row')).map((b) => b.firstChild?.textContent ?? '')
  const groupNames = (): (string | null)[] => screen.queryAllByRole('region').map((g) => g.getAttribute('aria-label'))

  it('filters by name, first prompt or folder path, case-insensitive, every word must match; hides empty groups', async () => {
    const user = userEvent.setup()
    render(<Sidebar />)
    await rows()
    expect(search()).toHaveAttribute('placeholder', 'Search sessions')

    await user.type(search(), 'NEWEST') // name
    expect(titles()).toEqual(['Newest alpha'])
    expect(groupNames()).toEqual(['alpha'])

    await user.clear(search())
    await user.type(search(), 'Beta BUG') // first prompt, two words
    expect(titles()).toEqual(['fix the beta bug'])
    expect(groupNames()).toEqual(['beta'])

    await user.clear(search())
    await user.type(search(), 'work\\alpha') // folder path
    expect(titles()).toEqual(['Newest alpha', 'older alpha'])

    await user.clear(search())
    await user.type(search(), '  alpha   older ') // words from the folder and the prompt, extra spaces ignored
    expect(titles()).toEqual(['older alpha'])

    await user.clear(search())
    await user.type(search(), 'alpha bug') // each word matches some session, but no session has both
    expect(titles()).toEqual([])
    expect(groupNames()).toEqual([])
    expect(screen.getByRole('status')).toHaveTextContent('No sessions match')
    expect(screen.queryByText('No sessions yet')).toBeNull()
  })

  it('the × clears the query, shows every session again and keeps focus in the field', async () => {
    const user = userEvent.setup()
    render(<Sidebar />)
    await rows()
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull()
    await user.type(search(), 'zzz')
    expect(screen.getByText('No sessions match')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(search()).toHaveValue('')
    expect(search()).toHaveFocus()
    expect(titles()).toEqual(['Newest alpha', 'older alpha', 'fix the beta bug'])
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull()
  })

  it('matches the name an open session got from its Pi, before it reaches the file', async () => {
    usePiStore.setState({ sessions: { k1: { ...emptySession('k1', 'C:\\work\\beta', 'c:/s/--b--/2.jsonl'), name: 'Renamed live' } } })
    const user = userEvent.setup()
    render(<Sidebar />)
    await rows()
    await user.type(search(), 'renamed')
    expect(titles()).toEqual(['Renamed live'])
  })

  it('Enter opens the first match; with no match it does nothing', async () => {
    const user = userEvent.setup()
    render(<Sidebar />)
    await rows()
    await user.type(search(), 'alpha{Enter}')
    expect(usePiStore.getState().openSession).toHaveBeenCalledWith({ cwd: 'C:\\work\\alpha', sessionFile: 'C:\\s\\--a--\\3.jsonl' })
    await user.clear(search())
    await user.type(search(), 'beta{Enter}')
    expect(usePiStore.getState().openSession).toHaveBeenLastCalledWith({ cwd: 'C:\\work\\beta', sessionFile: 'C:\\s\\--b--\\2.jsonl' })
    await user.clear(search())
    await user.type(search(), 'nothing{Enter}')
    expect(usePiStore.getState().openSession).toHaveBeenCalledTimes(2)
  })

  it('ArrowDown moves focus to the first result, and arrows go on through the results', async () => {
    const user = userEvent.setup()
    render(<Sidebar />)
    await rows()
    await user.type(search(), 'alpha{ArrowDown}')
    const r = screen.getAllByRole('button').filter((b) => b.hasAttribute('data-row'))
    expect(r[0]).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(r[1]).toHaveFocus()
  })

  it('Esc clears the field, a second Esc leaves it; neither reaches the window un-prevented (no abort)', async () => {
    const seen: boolean[] = []
    const onKey = (e: KeyboardEvent): void => void (e.key === 'Escape' && seen.push(e.defaultPrevented))
    window.addEventListener('keydown', onKey)
    try {
      const user = userEvent.setup()
      render(<Sidebar />)
      await rows()
      await user.type(search(), 'beta')
      await user.keyboard('{Escape}')
      expect(search()).toHaveValue('')
      expect(search()).toHaveFocus()
      expect(titles()).toHaveLength(3)
      await user.keyboard('{Escape}')
      expect(search()).not.toHaveFocus()
      expect(seen).toEqual([true, true])
    } finally {
      window.removeEventListener('keydown', onKey)
    }
  })
})

describe('Folder groups', () => {
  const KEY = 'opm.sidebar.collapsed'
  const ALPHA = 'c:\\work\\alpha'
  const BETA = 'c:\\work\\beta'
  beforeEach(() => localStorage.clear())
  const header = (name: string): HTMLElement => screen.getByRole('button', { name: new RegExp(`^${name}`) })
  const shownRows = (): string[] =>
    screen.queryAllByRole('button').filter((b) => b.hasAttribute('data-row')).map((b) => b.firstChild?.textContent ?? '')
  const search = (): HTMLElement => screen.getByRole('searchbox', { name: 'Search sessions' })
  const saved = (): unknown => JSON.parse(localStorage.getItem(KEY) ?? 'null')

  it('a header button toggles its rows by click, Enter and Space; collapsed shows a count or the running dot', async () => {
    const user = userEvent.setup()
    openOne('running', false)
    render(<Sidebar />)
    await rows()
    const alpha = header('alpha')
    expect(alpha).toHaveAttribute('aria-expanded', 'true')
    const list = document.getElementById(alpha.getAttribute('aria-controls') ?? '')
    expect(list).toContainElement(screen.getByText('Newest alpha'))
    expect(within(alpha).queryByText('2')).toBeNull()

    await user.click(alpha)
    expect(alpha).toHaveAttribute('aria-expanded', 'false')
    expect(shownRows()).toEqual(['fix the beta bug'])
    expect(within(alpha).getByLabelText('2 sessions')).toHaveTextContent('2')
    await user.keyboard('{Enter}')
    expect(shownRows()).toEqual(['Newest alpha', 'older alpha', 'fix the beta bug'])
    await user.keyboard(' ')
    expect(alpha).toHaveAttribute('aria-expanded', 'false')

    // beta's session is running: its header shows the dot, not the count, while collapsed.
    const beta = header('beta')
    expect(within(beta).queryByTestId('running')).toBeNull()
    await user.click(beta)
    expect(within(beta).getByTestId('running')).toBeInTheDocument()
    expect(within(beta).queryByLabelText('1 sessions')).toBeNull()
  })

  it('collapsed folders are remembered by path, case-insensitively; bad data means all open', async () => {
    const user = userEvent.setup()
    render(<Sidebar />)
    await rows()
    await user.click(header('alpha'))
    expect(saved()).toEqual([ALPHA])
    cleanup()

    localStorage.setItem(KEY, JSON.stringify(['C:/WORK/Alpha']))
    render(<Sidebar />)
    await screen.findByText('fix the beta bug')
    expect(header('alpha')).toHaveAttribute('aria-expanded', 'false')
    expect(shownRows()).toEqual(['fix the beta bug'])

    for (const bad of ['{', '"c:\\work\\alpha"', '{"a":1}', '[1,null]']) {
      cleanup()
      localStorage.setItem(KEY, bad)
      render(<Sidebar />)
      await rows()
      expect(shownRows()).toHaveLength(3)
    }
  })

  it('opening, starting or switching to a session in a collapsed folder opens it and saves that', async () => {
    const user = userEvent.setup()
    localStorage.setItem(KEY, JSON.stringify([ALPHA, BETA]))
    openOne('idle', false)
    render(<Sidebar />)
    await screen.findByRole('button', { name: /^alpha/ })
    expect(shownRows()).toEqual([])

    act(() => usePiStore.setState({ activeKey: 'k1' })) // switch to the open beta session
    expect(header('beta')).toHaveAttribute('aria-expanded', 'true')
    expect(saved()).toEqual([ALPHA])

    act(() => usePiStore.setState({ sessions: { ...usePiStore.getState().sessions, k2: emptySession('k2', 'C:\\work\\alpha') }, activeKey: 'k2' }))
    expect(header('alpha')).toHaveAttribute('aria-expanded', 'true')
    expect(saved()).toEqual([])

    // Opening from search (Enter) also opens the saved state of its folder.
    await user.click(header('alpha'))
    await user.type(search(), 'older{Enter}')
    await user.clear(search())
    expect(header('alpha')).toHaveAttribute('aria-expanded', 'true')
  })

  it('with search text every matching group shows open, the saved state unchanged; clearing restores it', async () => {
    const user = userEvent.setup()
    render(<Sidebar />)
    await rows()
    await user.click(header('alpha'))
    await user.click(header('beta'))
    expect(shownRows()).toEqual([])

    await user.type(search(), 'a')
    expect(shownRows()).toEqual(['Newest alpha', 'older alpha', 'fix the beta bug'])
    expect(header('alpha')).toHaveAttribute('aria-expanded', 'true')
    await user.click(header('alpha')) // toggling during a search is temporary
    expect(shownRows()).toEqual(['fix the beta bug'])
    expect(saved()).toEqual([ALPHA, BETA])

    await user.clear(search())
    expect(shownRows()).toEqual([])
    expect(header('alpha')).toHaveAttribute('aria-expanded', 'false')
  })

  it('keyboard: arrows cross headers and visible rows only; ArrowLeft goes to the header and collapses, ArrowRight opens', async () => {
    const user = userEvent.setup()
    render(<Sidebar />)
    const r = await rows()
    const alpha = header('alpha')
    const beta = header('beta')
    r[1].focus()
    await user.keyboard('{ArrowLeft}')
    expect(alpha).toHaveFocus()
    await user.keyboard('{ArrowRight}') // already open: nothing
    expect(alpha).toHaveAttribute('aria-expanded', 'true')
    await user.keyboard('{ArrowLeft}')
    expect(alpha).toHaveAttribute('aria-expanded', 'false')
    expect(alpha).toHaveFocus()
    await user.keyboard('{ArrowLeft}') // already collapsed: stays
    expect(alpha).toHaveAttribute('aria-expanded', 'false')

    await user.keyboard('{ArrowDown}') // the hidden alpha rows are skipped
    expect(beta).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('button', { name: /fix the beta bug/ })).toHaveFocus()
    await user.keyboard('{ArrowUp}{ArrowUp}{ArrowRight}')
    expect(alpha).toHaveFocus()
    expect(alpha).toHaveAttribute('aria-expanded', 'true')
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('button', { name: /Newest alpha/ })).toHaveFocus()
  })
})

describe('Folder groups (review fixes)', () => {
  beforeEach(() => localStorage.clear())
  const header = (name: string): HTMLElement => screen.getByRole('button', { name: new RegExp(`^${name}`) })
  const search = (): HTMLElement => screen.getByRole('searchbox', { name: 'Search sessions' })

  it("the active session's folder shows open on mount even when it was saved collapsed", async () => {
    localStorage.setItem('opm.sidebar.collapsed', JSON.stringify([list[1].cwd, list[0].cwd]))
    openOne('idle', true) // beta's session is active, switched to while the sidebar was hidden
    render(<Sidebar />)
    await screen.findByText('fix the beta bug')
    expect(header('beta')).toHaveAttribute('aria-expanded', 'true')
    expect(header('alpha')).toHaveAttribute('aria-expanded', 'false')
  })

  it('a header click during a search is forgotten on any query change, including back to an earlier query', async () => {
    const user = userEvent.setup()
    render(<Sidebar />)
    await rows()
    await user.type(search(), 'a')
    await user.click(header('alpha'))
    expect(header('alpha')).toHaveAttribute('aria-expanded', 'false')
    await user.type(search(), 'l{Backspace}')
    expect(header('alpha')).toHaveAttribute('aria-expanded', 'true')
  })

  it('one folder is one group whatever its spelling (case, slashes, trailing slash)', async () => {
    pi.listSessions.mockResolvedValue({
      sessions: [list[0], { ...list[2], cwd: 'c:/WORK/Alpha/' }, list[1]],
      unreadable: 0
    })
    render(<Sidebar />)
    await screen.findByText('older alpha')
    expect(screen.getAllByRole('region').map((g) => g.getAttribute('aria-label'))).toEqual(['alpha', 'beta'])
    await userEvent.click(header('alpha'))
    expect(screen.queryByText('older alpha')).toBeNull()
    expect(localStorage.getItem('opm.sidebar.collapsed')).toBe(JSON.stringify(['c:\\work\\alpha']))
  })
})
