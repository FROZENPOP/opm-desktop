// @vitest-environment jsdom
// Archive, Undo, the Archived group, and what a phone does to sessions, against a stand-in for main that keeps the list
// (rc-manage's rules: src/main/sessions/manage.ts).
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PiApi, PiEvent, SessionChange, SessionSummary } from '../../../../shared/ipc'
import { emptySession, isEmpty, usePiStore, type SessionState } from '../../store'
import { Conversation } from '../chat'
import { drafts, takeDraft } from '../chat/drafts'
import { sendFrom } from '../chat/returns'
import { useGone } from '../chat/gone'
import { useNotices } from '../chat/notices'
import { ExtensionUiCard, ExtensionUiHost } from '../permissions'
import { usePending } from '../permissions/pending'
import { connectChanges, forgetUndo, isArchiving, UNDO_MS, useArchive } from './archive'
import { READ_MS, Sidebar } from '.'

vi.mock('../../platform', async (original) => ({ ...(await original<typeof import('../../platform')>()), TRASH: 'Recycle Bin' }))

// jsdom has no object URLs, and doesn't scroll.
Element.prototype.scrollIntoView = () => {}
URL.createObjectURL = () => 'blob:x'
URL.revokeObjectURL = () => {}

const now = Date.now()
const A = 'C:\\s\\--a--\\1.jsonl'
const B = 'C:\\s\\--a--\\2.jsonl'
const C = 'C:\\s\\--b--\\3.jsonl'
const initial = usePiStore.getState()
let list: SessionSummary[]
let refuse: string | undefined
let listeners: Set<(c: SessionChange) => void>
let archiveSession: ReturnType<typeof vi.fn<NonNullable<PiApi['archiveSession']>>>
let send: ReturnType<typeof vi.fn>
let close: ReturnType<typeof vi.fn>
let copied: string[]
let events: Set<(key: string, e: PiEvent) => void>
let stop: () => void
let user: UserEvent

/** Main's news, as it reaches the window. */
const tell = (c: SessionChange): void => listeners.forEach((f) => f(c))
const mark = (file: string, archived: boolean): void => {
  list = list.map((s) => (s.file === file ? { ...s, archived: archived || undefined } : s) as SessionSummary)
}

beforeEach(() => {
  list = [
    { file: A, id: '1', cwd: 'C:\\work\\alpha', name: 'Newest', updatedAt: now - 60_000 },
    { file: B, id: '2', cwd: 'C:\\work\\alpha', firstPrompt: 'middle one', updatedAt: now - 3_600_000 },
    { file: C, id: '3', cwd: 'C:\\work\\beta', firstPrompt: 'oldest', updatedAt: now - 86_400_000 }
  ]
  refuse = undefined
  copied = []
  listeners = new Set()
  events = new Set()
  archiveSession = vi.fn(async (file, archived) => {
    if (refuse) throw new Error(`Error invoking remote method 'sessions:archive': Error: ${refuse}`)
    mark(file, archived)
    // Main closes it, and says so.
    const open = Object.values(usePiStore.getState().sessions).find((s) => s.sessionFile?.toLowerCase().replaceAll('/', '\\') === file.toLowerCase())
    if (archived && open) tell({ file, key: open.key, what: 'archived' })
  })
  send = vi.fn(async (_k: string, c: { type: string }) => ({ ok: true, data: c.type === 'get_messages' ? { messages: [] } : c.type === 'get_commands' ? { commands: [] } : {} }))
  close = vi.fn(async () => {})
  window.pi = {
    open: vi.fn(async () => ({ key: 'again' })),
    close,
    send,
    listSessions: async () => ({ sessions: list, unreadable: 0 }),
    archiveSession,
    onEvent: (cb: (key: string, e: PiEvent) => void) => (events.add(cb), () => void events.delete(cb)),
    onSessionChanged: (cb: (c: SessionChange) => void) => (listeners.add(cb), () => void listeners.delete(cb)),
    deleteSession: vi.fn(async (file: string) => void (list = list.filter((s) => s.file !== file))),
    copyText: async (t: string) => void copied.push(t)
  } as unknown as PiApi
  usePiStore.setState({ ...initial, sessions: {}, activeKey: undefined }, true)
  usePending.setState({ dialogs: {}, toasts: [] })
  useGone.setState({ gone: [] })
  useNotices.setState({ notices: [] })
  useArchive.setState({ open: false, doing: {} })
  forgetUndo()
  drafts.clear()
  for (const file of [A, B, C]) takeDraft(undefined, file)
  localStorage.clear()
  stop = connectChanges()
  user = userEvent.setup()
})
afterEach(() => {
  cleanup()
  stop()
  vi.useRealTimers()
})

/** Opens B (path written another way, as Pi may) and, with `front`, shows it. */
const hold = (patch: Partial<SessionState> = {}, front = true): void => {
  const s = { ...emptySession('k', 'C:\\work\\alpha', 'c:/s/--a--/2.jsonl'), name: 'middle one', ...patch }
  act(() => void usePiStore.setState({ sessions: { k: s }, activeKey: front ? 'k' : undefined }))
}
const ask = (): void =>
  act(() => usePending.getState().add('k', { type: 'extension_ui_request', id: 'q', method: 'confirm', title: 'Sure?', message: '' }))
const show = async (conversation = false): Promise<void> => {
  render(
    <>
      <Sidebar />
      {conversation && <Conversation controls={null} />}
    </>
  )
  await screen.findByRole('button', { name: /^Newest/ })
}
const box = (): HTMLElement => screen.getByRole('combobox', { name: 'Message' })
const groups = (): string[] =>
  screen.getAllByRole('region').map((g) => `${g.getAttribute('aria-label')}: ${[...g.querySelectorAll('[data-row]')].map((r) => r.firstChild?.textContent).join(', ')}`)
const row = (name: RegExp): HTMLElement => screen.getByRole('button', { name })
const menu = async (name: RegExp): Promise<HTMLElement> => {
  fireEvent.contextMenu(row(name))
  return screen.getByRole('menu')
}
const pick = async (name: RegExp, item: string): Promise<void> => user.click(within(await menu(name)).getByRole('menuitem', { name: item }))
const archivedHeader = (): HTMLElement => screen.getByRole('button', { name: /^Archived/ })

describe('Archive', () => {
  it('is in the row menu, second; archiving moves the row to the closed Archived group, last, with a count', async () => {
    await show()
    expect(within(await menu(/^middle/)).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Rename', 'Archive', 'Move to folder…', 'Delete'])
    expect(screen.queryByRole('region', { name: 'Archived' })).toBeNull()
    await user.click(screen.getByRole('menuitem', { name: 'Archive' }))
    await waitFor(() => expect(groups()).toEqual(['alpha: Newest', 'beta: oldest', 'Archived: ']))
    expect(archiveSession).toHaveBeenCalledExactlyOnceWith(B, true)
    expect(archivedHeader()).toHaveAttribute('aria-expanded', 'false')
    expect(archivedHeader()).toHaveTextContent('Archived1')
    await pick(/^oldest/, 'Archive')
    await user.click(archivedHeader())
    expect(groups()).toEqual(['alpha: Newest', 'Archived: middle one, oldest']) // one flat list
    expect(archivedHeader()).toHaveTextContent('Archived2')
  })

  it('in front: the window goes to its empty state, says nothing of a phone, and closes nothing by itself', async () => {
    hold()
    await show(true)
    act(() => void drafts.set('k', { text: 'half a thought', attachments: [] }))
    await pick(/^middle/, 'Archive')
    await waitFor(() => expect(screen.getByRole('heading', { name: 'What should we work on?' })).toBeInTheDocument())
    expect(usePiStore.getState()).toMatchObject({ sessions: {}, activeKey: undefined })
    expect(close).not.toHaveBeenCalled()
    expect(screen.queryByText(/from your phone/)).toBeNull()
    expect(isArchiving()).toBe(false)
    await user.click(archivedHeader())
    await user.click(row(/^middle/))
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Message' })).toHaveValue('half a thought'))
  })

  it.each<[string, () => void]>([
    ['running', () => hold({ status: 'running' }, false)],
    ['compacting', () => hold({ status: 'compacting' }, false)],
    ['retrying', () => hold({ status: 'retrying' }, false)],
    ['waiting for an answer', () => (hold({}, false), ask())]
  ])('of a session that is %s is off and says "Stop it first"', async (_what, busy) => {
    busy()
    await show()
    const item = within(await menu(/^middle/)).getByRole('menuitem', { name: /^Archive/ })
    expect(item).toHaveTextContent('ArchiveStop it first')
    expect(item).toHaveAttribute('aria-disabled', 'true')
    await user.click(item)
    await user.keyboard('{Enter}')
    expect(archiveSession).not.toHaveBeenCalled()
    act(() => void usePending.setState({ dialogs: {} }))
    hold({ status: 'idle' }, false) // it ended: now it can be
    await user.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Archive' }))
    expect(archiveSession).toHaveBeenCalledOnce()
  })

  it('refused: says why, and the session stays open, in front, with its row and its draft', async () => {
    hold()
    refuse = "The archive list couldn't be saved: no space left on device"
    await show(true)
    await user.type(screen.getByRole('combobox', { name: 'Message' }), 'half')
    await pick(/^middle/, 'Archive')
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't archive “middle one”: The archive list couldn't be saved: no space left on device")
    expect(usePiStore.getState().activeKey).toBe('k')
    expect(groups()).toEqual(['alpha: Newest, middle one', 'beta: oldest'])
    expect(screen.getByRole('combobox', { name: 'Message' })).toHaveValue('half')
    expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull()
  })

  it('is not offered by a build whose main has no archive', async () => {
    delete window.pi.archiveSession
    await show()
    expect(within(await menu(/^middle/)).queryByRole('menuitem', { name: 'Archive' })).toBeNull()
  })
})

describe('an action that takes seconds, as when Pi is slow to say which file it is on', () => {
  /** `call` answers only when told to. */
  const slow = (call: ReturnType<typeof vi.fn>): { done(): Promise<void>; fail(why: string): Promise<void> } => {
    const answer = Promise.withResolvers<void>()
    const real = call.getMockImplementation() as (...a: unknown[]) => unknown
    call.mockImplementationOnce(async (...a: unknown[]) => {
      await answer.promise
      return real(...a)
    })
    return {
      done: () => act(async () => answer.resolve()),
      fail: (why) => act(async () => answer.reject(new Error(why)))
    }
  }

  it.each([
    ['Archive', 'Archiving…', () => archiveSession as ReturnType<typeof vi.fn>],
    ['Delete', 'Deleting…', () => window.pi.deleteSession as ReturnType<typeof vi.fn>]
  ])('%s: the row says so, keeps the focus, and takes no second press', async (item, says, call) => {
    await show()
    const main = slow(call())
    await pick(/^middle/, item)
    if (item === 'Delete') await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }))
    expect(row(/^middle/)).toHaveAttribute('aria-busy', 'true')
    expect(row(/^middle/)).toHaveFocus()
    await waitFor(() => expect(row(/^middle/)).toHaveTextContent(says))
    expect(screen.getByText(`${says.slice(0, -1)} “middle one”…`)).toHaveAttribute('aria-live', 'polite')

    fireEvent.contextMenu(row(/^middle/))
    await user.keyboard('{Shift>}{F10}{/Shift}')
    await user.dblClick(row(/^middle/))
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.queryByRole('textbox', { name: 'Session name' })).toBeNull()
    expect(window.pi.open).not.toHaveBeenCalled()
    expect(call()).toHaveBeenCalledOnce()
    // Another row is not held up.
    expect(within(await menu(/^Newest/)).getByRole('menuitem', { name: 'Archive' })).not.toHaveAttribute('aria-disabled')
    await user.keyboard('{Escape}')

    await main.done()
    await waitFor(() => expect(groups()[0]).toBe('alpha: Newest'))
    expect(useArchive.getState().doing).toEqual({})
  })

  it('Rename: the same, but the session can be opened meanwhile', async () => {
    window.pi.renameSession = vi.fn(async (file: string, name: string) => void (list = list.map((s) => (s.file === file ? { ...s, name } : s))))
    await show()
    const main = slow(window.pi.renameSession as ReturnType<typeof vi.fn>)
    await pick(/^middle/, 'Rename')
    await user.keyboard('New name{Enter}')
    await waitFor(() => expect(row(/^middle/)).toHaveTextContent('Renaming…'))
    fireEvent.contextMenu(row(/^middle/))
    expect(screen.queryByRole('menu')).toBeNull()
    await user.click(row(/^middle/))
    await waitFor(() => expect(window.pi.open).toHaveBeenCalledOnce())
    await main.done()
    expect(await screen.findByRole('button', { name: /^New name/ })).not.toHaveAttribute('aria-busy')
  })

  it('Undo: the line stays past its 6 s and says so, one press counts, and the row has the focus after it', async () => {
    await show()
    await pick(/^middle/, 'Archive')
    const button = await screen.findByRole('button', { name: /^Undo/ })
    act(() => useArchive.setState({ open: true })) // its row is drawn in the group meanwhile
    vi.useFakeTimers({ shouldAdvanceTime: true })
    user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const main = slow(archiveSession)
    await user.click(button)
    await user.click(button)
    act(() => void vi.advanceTimersByTime(UNDO_MS + 1000))
    expect(screen.getByText('Bringing back “middle one”…', { selector: '[role=status]' })).toBeInTheDocument()
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveFocus()
    expect(archiveSession.mock.calls).toEqual([[B, true], [B, false]])
    await main.done()
    await waitFor(() => expect(groups()).toEqual(['alpha: Newest, middle one', 'beta: oldest']))
    expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull()
    expect(row(/^middle/)).toHaveFocus()
  })

  it('refused after all, by a run that began meanwhile: the reason outlives the news that follows, and the row works again', async () => {
    hold()
    await show()
    const main = slow(archiveSession)
    await pick(/^middle/, 'Archive')
    await main.fail('This session is working or waits for an answer. Stop it first.')
    const n = vi.spyOn(window.pi, 'listSessions')
    act(() => tell({ file: B, key: 'k', what: 'unarchived' }))
    hold({ status: 'running' })
    await waitFor(() => expect(n).toHaveBeenCalled())
    await act(async () => {})
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't archive “middle one”: This session is working or waits for an answer. Stop it first.")
    expect(usePiStore.getState().activeKey).toBe('k')
    expect(groups()).toEqual(['alpha: Newest, middle one', 'beta: oldest'])
    expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull()
    expect(within(await menu(/^middle/)).getByRole('menuitem', { name: /^Archive/ })).toHaveTextContent('Stop it first')
  })

  it('refused while the owner is in another app: the reason is there when they come back, until they had the time to read it', async () => {
    const inFront = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const come = (): void => act(() => void window.dispatchEvent(new Event('focus')))
    const leave = (): void => act(() => void window.dispatchEvent(new Event('blur')))
    vi.useFakeTimers({ shouldAdvanceTime: true })
    user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    await show()
    const main = slow(archiveSession)
    await pick(/^middle/, 'Archive')
    inFront.mockReturnValue(false)
    leave()
    await main.fail("Pi didn't say which session it is on, so nothing was changed. Try again.")
    vi.advanceTimersByTime(60_000) // away
    come()
    await act(async () => {}) // and the list it reads again
    expect(screen.getByRole('alert')).toHaveTextContent("Pi didn't say")
    vi.advanceTimersByTime(1000) // a glance
    leave()
    vi.advanceTimersByTime(60_000)
    come()
    expect(screen.getByRole('alert')).toBeInTheDocument()
    vi.advanceTimersByTime(READ_MS)
    expect(screen.getByRole('alert')).toBeInTheDocument()
    leave()
    come()
    expect(screen.queryByRole('alert')).toBeNull()
    inFront.mockRestore()
  })

  it.each<['archived' | 'unarchived', 'archived' | 'unarchived']>([
    ['unarchived', 'archived'],
    ['archived', 'unarchived']
  ])('a message brings it back while its archive waits (main says %s, then %s): no "Archived" and no Undo, but what is so', async (...news) => {
    hold()
    await show(true)
    const main = slow(archiveSession)
    await pick(/^middle/, 'Archive')
    archiveSession.mockImplementation(async () => {})
    act(() => news.forEach((what) => tell({ file: B, key: 'k', what })))
    await main.done()
    mark(B, false)
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't archive “middle one”: It was brought back at once, by a message in it or from your phone.")
    expect(screen.queryByText(/^Archived “/)).toBeNull()
    expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull()
    expect(usePiStore.getState().sessions).toEqual({}) // its Pi is closed all the same
    await pick(/^middle/, 'Archive') // the next one is not held against it
    expect(await screen.findByRole('button', { name: /^Undo/ })).toBeInTheDocument()
  })

  it('a phone deletes the session while its archive waits: that is news, and its unsent message is given back', async () => {
    hold()
    act(() => void drafts.set('k', { text: 'keep me', attachments: [] }))
    await show()
    const main = slow(archiveSession)
    await pick(/^middle/, 'Archive')
    act(() => tell({ file: B, key: 'k', what: 'deleted' }))
    await main.fail('Session file not found.')
    expect(useGone.getState().gone).toMatchObject([{ what: 'deleted', lost: { text: 'keep me' } }])
  })
})

describe('Undo', () => {
  const undo = (): HTMLElement | null => screen.queryByRole('button', { name: /^Undo/ })

  it('has the focus after Archive by keyboard, and puts the row back in its place, focused', async () => {
    await show()
    row(/^middle/).focus()
    await user.keyboard('{Shift>}{F10}{/Shift}{ArrowDown}{Enter}')
    await waitFor(() => expect(undo()).toHaveFocus())
    expect(screen.getByText('Archived “middle one”')).toHaveAttribute('role', 'status')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(groups()).toEqual(['alpha: Newest, middle one', 'beta: oldest']))
    expect(archiveSession).toHaveBeenLastCalledWith(B, false)
    expect(undo()).toBeNull()
    expect(row(/^middle/)).toHaveFocus()
  })

  it('does not take the focus from where the owner has gone meanwhile', async () => {
    let done = (): void => {}
    archiveSession.mockImplementationOnce(async (file) => {
      await new Promise<void>((r) => (done = r))
      mark(file, true)
    })
    await show()
    await pick(/^middle/, 'Archive')
    screen.getByRole('searchbox').focus()
    await act(async () => done())
    await waitFor(() => expect(undo()).toBeInTheDocument())
    expect(screen.getByRole('searchbox')).toHaveFocus()
  })

  it('stays 6 s, also when the sidebar is hidden for a moment; another archive starts them again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    await show()
    await pick(/^middle/, 'Archive')
    await waitFor(() => expect(undo()).toBeInTheDocument())
    act(() => void vi.advanceTimersByTime(UNDO_MS - 2000))
    cleanup()
    await show()
    expect(undo()).toBeInTheDocument()
    await pick(/^oldest/, 'Archive')
    await waitFor(() => expect(undo()).toHaveAccessibleName('Undo archiving “oldest”'))
    act(() => void vi.advanceTimersByTime(UNDO_MS - 1500))
    expect(undo()).toBeInTheDocument()
    expect(undo()).toHaveFocus()
    act(() => void vi.advanceTimersByTime(1500))
    expect(undo()).toBeNull()
    expect(archivedHeader()).toHaveFocus()
    expect(archiveSession.mock.calls.map((c) => c[1])).toEqual([true, true])
  })

  it('goes with the session when the owner deletes it here; a Delete that fails leaves it', async () => {
    await show()
    await pick(/^middle/, 'Archive')
    await waitFor(() => expect(undo()).toBeInTheDocument())
    await user.click(archivedHeader())
    const remove = async (): Promise<void> => {
      await pick(/^middle/, 'Delete')
      await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }))
    }
    vi.mocked(window.pi.deleteSession).mockRejectedValueOnce(new Error('EACCES'))
    await remove()
    expect(await screen.findByRole('alert')).toHaveTextContent('EACCES')
    expect(undo()).toBeInTheDocument()
    let done = (): void => {}
    vi.mocked(window.pi.deleteSession).mockImplementationOnce(async (file) => {
      await new Promise<void>((r) => (done = r))
      list = list.filter((s) => s.file !== file)
    })
    await remove()
    expect(undo()).toBeNull() // from the first moment
    await act(async () => done())
    await waitFor(() => expect(groups()).toEqual(['alpha: Newest', 'beta: oldest']))
    expect(undo()).toBeNull()
  })

  it('refused: says why, and it stays archived', async () => {
    await show()
    await pick(/^middle/, 'Archive')
    await waitFor(() => expect(undo()).toBeInTheDocument())
    refuse = 'EACCES'
    await user.click(undo()!)
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't bring back “middle one”: EACCES")
    expect(archivedHeader()).toBeInTheDocument()
  })

  it("main's news of the window's own archive may come after its answer: Undo stays, and nothing is said of a phone", async () => {
    hold()
    archiveSession.mockImplementationOnce(async (file) => mark(file, true))
    await show(true)
    await pick(/^middle/, 'Archive')
    await waitFor(() => expect(undo()).toHaveFocus())
    act(() => tell({ file: B, key: 'k', what: 'archived' }))
    expect(undo()).toHaveFocus()
    expect(usePiStore.getState().sessions).toEqual({})
    expect(screen.queryByText(/from your phone/)).toBeNull()
  })

  it('goes when the phone brings that session back or deletes it', async () => {
    await show()
    await pick(/^middle/, 'Archive')
    await waitFor(() => expect(undo()).toBeInTheDocument())
    mark(B, false)
    act(() => tell({ file: B, what: 'unarchived' }))
    expect(undo()).toBeNull()
    await waitFor(() => expect(groups()).toEqual(['alpha: Newest, middle one', 'beta: oldest']))
  })
})

describe('the Archived group', () => {
  beforeEach(() => {
    mark(B, true)
    mark(C, true)
  })

  it('offers Unarchive, Rename and Delete; Unarchive puts the row in its folder, opens that and keeps the focus on it', async () => {
    localStorage.setItem('opm.sidebar.collapsed', JSON.stringify(['c:\\work\\alpha']))
    render(<Sidebar />)
    await user.click(await screen.findByRole('button', { name: /^Archived/ }))
    expect(within(await menu(/^middle/)).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Rename', 'Unarchive', 'Delete'])
    await user.click(screen.getByRole('menuitem', { name: 'Unarchive' }))
    await waitFor(() => expect(groups()).toEqual(['alpha: Newest, middle one', 'Archived: oldest']))
    expect(archiveSession).toHaveBeenCalledExactlyOnceWith(B, false)
    expect(row(/^middle/)).toHaveFocus()
    expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull()
  })

  it('renames and deletes like any other row', async () => {
    await show()
    await user.click(archivedHeader())
    window.pi.renameSession = vi.fn(async () => {})
    await pick(/^middle/, 'Rename')
    await user.keyboard('New name{Enter}')
    expect(window.pi.renameSession).toHaveBeenCalledWith(B, 'New name')
    await pick(/^middle/, 'Delete')
    expect(screen.getByRole('alertdialog')).toHaveTextContent('It moves to the Recycle Bin.')
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(groups()).toEqual(['alpha: Newest', 'Archived: oldest']))
  })

  it('search finds archived sessions there, open, and Enter opens the first match even when it is archived', async () => {
    await show()
    await user.type(screen.getByRole('searchbox'), 'work')
    expect(groups()).toEqual(['alpha: Newest', 'Archived: middle one, oldest'])
    await user.clear(screen.getByRole('searchbox'))
    await user.type(screen.getByRole('searchbox'), 'oldest{Enter}')
    expect(groups()).toEqual(['Archived: oldest'])
    await waitFor(() => expect(window.pi.open).toHaveBeenCalledWith({ cwd: 'C:\\work\\beta', sessionFile: C }))
    await user.clear(screen.getByRole('searchbox'))
    await user.type(screen.getByRole('searchbox'), 'nothing like it')
    expect(screen.getByText('No sessions match')).toBeInTheDocument()
  })

  it('reading one shows it there and leaves its folder as it was; the message that brings it back moves it', async () => {
    localStorage.setItem('opm.sidebar.collapsed', JSON.stringify(['c:\\work\\alpha']))
    render(<Sidebar />)
    await user.click(await screen.findByRole('button', { name: /^Archived/ }))
    await user.click(row(/^middle/))
    await waitFor(() => expect(row(/^middle/)).toHaveAttribute('aria-current', 'true'))
    expect(groups()).toEqual(['alpha: ', 'Archived: middle one, oldest'])
    expect(archiveSession).not.toHaveBeenCalled()
    mark(B, false) // main, as the message goes to Pi
    act(() => tell({ file: B, key: 'again', what: 'unarchived' }))
    await waitFor(() => expect(groups()).toEqual(['alpha: Newest, middle one', 'Archived: oldest']))
    expect(row(/^middle/)).toHaveAttribute('aria-current', 'true')
  })

  it('nothing but archived sessions: only the group shows', async () => {
    mark(A, true)
    render(<Sidebar />)
    await waitFor(() => expect(groups()).toEqual(['Archived: ']))
    expect(screen.queryByText(/^No sessions/)).toBeNull()
  })
})

describe('from the phone', () => {

  it('a new name shows at once, in the row and over the conversation; no focus or reload needed', async () => {
    hold()
    await show(true)
    list = list.map((s) => (s.file === C ? { ...s, name: 'Closed, renamed' } : s))
    act(() => {
      usePiStore.getState().applyEvent('k', { type: 'session_info_changed', name: 'Open, renamed' }) // its Pi, before main
      tell({ file: B, key: 'k', what: 'renamed', name: 'Open, renamed' })
      tell({ file: C, what: 'renamed', name: 'Closed, renamed' })
    })
    await waitFor(() => expect(groups()).toEqual(['alpha: Newest, Open, renamed', 'beta: Closed, renamed']))
    expect(screen.getByRole('textbox', { name: 'Session name' })).toHaveValue('Open, renamed')
  })

  it("late news of the phone's rename doesn't replace a newer name; with no Pi on it, the news is the name", async () => {
    hold()
    await show(true)
    const title = screen.getByRole('textbox', { name: 'Session name' })
    act(() => {
      for (const name of ['Phone', 'Newer']) usePiStore.getState().applyEvent('k', { type: 'session_info_changed', name })
      tell({ file: B, key: 'k', what: 'renamed', name: 'Phone' }) // main has asked Pi again before it says so
    })
    expect(title).toHaveValue('Newer')
    act(() => tell({ file: B, what: 'renamed', name: 'In its file' }))
    expect(title).toHaveValue('In its file')
  })

  it('a rename that landed on another conversation: says why, and shows that one under its name', async () => {
    hold()
    const why = 'This session went on in another conversation just then, and the new name may be on that one. Look at both.'
    send.mockImplementation(async (_k: string, c: { type: string }) => ({
      ok: true,
      data: c.type === 'get_messages' ? { messages: [{ role: 'user', content: 'the other one', timestamp: 1 }] } : c.type === 'get_commands' ? { commands: [] } : { sessionFile: C, sessionName: 'New name' }
    }))
    window.pi.renameSession = vi.fn(async () => {
      usePiStore.getState().applyEvent('k', { type: 'session_info_changed', name: 'New name' })
      tell({ file: C, key: 'k', what: 'renamed', name: 'New name' })
      throw new Error(`Error invoking remote method 'sessions:rename': Error: ${why}`)
    })
    await show(true)
    await pick(/^middle one/, 'Rename')
    await user.clear(screen.getAllByRole('textbox', { name: 'Session name' })[0])
    await user.type(screen.getAllByRole('textbox', { name: 'Session name' })[0], 'New name{Enter}')
    expect(window.pi.renameSession).toHaveBeenCalledWith('c:/s/--a--/2.jsonl', 'New name')
    expect(await screen.findByRole('alert')).toHaveTextContent(why)
    expect(await screen.findByText('the other one')).toBeInTheDocument()
    expect(groups()).toEqual(['alpha: Newest, middle one', 'beta: New name'])
  })

  // Pi went on in C by itself. Main's news of it comes with a rename.
  const goOn = (): void => {
    send.mockImplementation(async (_k: string, c: { type: string }) => ({
      ok: true,
      data: c.type === 'get_messages' ? { messages: [{ role: 'user', content: 'the other one', timestamp: 1 }] } : c.type === 'get_commands' ? { commands: [] } : { sessionFile: C, sessionName: 'Two' }
    }))
    act(() => tell({ file: C, key: 'k', what: 'renamed', name: 'Two' }))
  }
  const says = 'Pi went on in another conversation, which is shown here now.'

  it("Pi goes to another conversation: a message being typed stays with its own, and Enter sends it to neither", async () => {
    hold()
    await show(true)
    await user.type(box(), 'only for the first')
    goOn()
    expect(box()).toHaveValue('') // at once, before Pi has answered anything
    expect(screen.getByRole('status')).toHaveTextContent(`${says} The message you hadn't sent is still with the one before.`)
    await user.type(box(), '{Enter}')
    expect(await screen.findByText('the other one')).toBeInTheDocument()
    expect(send.mock.calls.flatMap(([, c]) => (c as { message?: string }).message ?? []).filter((m) => !m.startsWith('/opm-permissions '))).toEqual([])
    // And back: the one for the second waits there, the first has its own again.
    await user.type(box(), 'for the second')
    act(() => tell({ file: B, key: 'k', what: 'renamed', name: 'One' }))
    expect(box()).toHaveValue('only for the first')
    act(() => tell({ file: C, key: 'k', what: 'renamed', name: 'Two' }))
    expect(box()).toHaveValue('for the second')
  })

  it('and with nothing typed, it only says so', async () => {
    hold()
    await show(true)
    goOn()
    expect(screen.getByRole('status')).toHaveTextContent(new RegExp(`^${says}$`))
  })

  it('a new session that was never saved can not be opened again: its message is given back', async () => {
    window.pi.open = vi.fn(async () => ({ key: 'k' }))
    send.mockImplementation(async (_k: string, c: { type: string }) => ({ ok: true, data: c.type === 'get_commands' ? { commands: [] } : { sessionFile: 'C:\\s\\--a--\\new.jsonl', messageCount: 0 } }))
    await act(async () => void (await usePiStore.getState().openSession({ cwd: 'C:\\work\\alpha' })))
    await show(true)
    await user.type(box(), 'my first words')
    goOn()
    expect(box()).toHaveValue('')
    await screen.findByText('the other one')
    const line = screen.getByRole('status')
    expect(line).toHaveTextContent(`${says}This wasn't sent:my first words`)
    await user.click(within(line).getByRole('button', { name: 'Copy message' }))
    expect(copied).toEqual(['my first words'])
  })

  it('a half-typed name is not given to the other conversation', async () => {
    hold()
    await show(true)
    window.pi.renameSession = vi.fn(async () => {})
    await user.type(screen.getByRole('textbox', { name: 'Session name' }), ' and more')
    goOn()
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Session name' })).toHaveValue('Two'))
    expect(window.pi.renameSession).not.toHaveBeenCalled()
  })

  it('to another one in the same folder: shown at once, and what was being typed stays with its own', async () => {
    hold()
    await show(true)
    await user.type(box(), 'only for the first')
    send.mockImplementation(() => new Promise(() => {})) // before Pi has answered anything
    act(() => tell({ file: A, key: 'k', what: 'renamed', cwd: 'C:\\work\\alpha' }))
    expect(usePiStore.getState().sessions.k).toMatchObject({ sessionFile: A, cwd: 'C:\\work\\alpha' })
    expect(box()).toHaveValue('')
    expect(screen.getByText(new RegExp(says.slice(0, 40)))).toBeInTheDocument()
    expect(takeDraft(undefined, B).draft?.text).toBe('only for the first')
    act(() => usePiStore.getState().dropSession('k')) // what was never answered ends here
  })

  it.each(['prompt', 'steer', 'followUp'] as const)('a %s says which conversation it is for; refused because Pi is in another, it is back with its own, and the new one shows no error', async (how) => {
    hold({ messages: [{ role: 'user', content: 'before', timestamp: 1 }] as never })
    await show(true)
    const type = { prompt: 'prompt', steer: 'steer', followUp: 'follow_up' }[how]
    send.mockImplementation(async (_k: string, c: { type: string; message?: string }) => {
      if (c.message === 'only for the first') {
        tell({ file: A, key: 'k', what: 'renamed', cwd: 'C:\\work\\alpha' }) // main's word comes before its answer
        return { ok: false, error: 'Not there.' }
      }
      return { ok: true, data: c.type === 'get_messages' ? { messages: [] } : c.type === 'get_commands' ? { commands: [] } : c.type === 'get_state' ? { sessionFile: A } : { disposition: 'handled' } }
    })
    await act(() => sendFrom(usePiStore.getState().sessions.k, { text: 'only for the first', attachments: [] }, () => usePiStore.getState()[how]('k', 'only for the first')))
    expect(send.mock.calls.filter(([, c]) => c.type === type && c.message === 'only for the first')).toEqual([['k', { type, message: 'only for the first' }, 'c:/s/--a--/2.jsonl']])
    expect(usePiStore.getState().sessions.k.sessionFile).toBe(A)
    expect(usePiStore.getState().sessions.k.error).toBeUndefined()
    expect(box()).toHaveValue('')
    expect(takeDraft(undefined, B).draft?.text).toBe('only for the first')
  })

  // What main says of a refused rename, in its order, before the call rejects.
  it.each([
    ['it has another one', [{ file: B, what: 'renamed', name: 'Its own' }], 'Its own'],
    ['it has none', [{ file: B, what: 'renamed', name: '' }], 'middle one'],
    ['it has the new one, and Pi is gone', [{ file: B, what: 'renamed', name: 'New name' }], 'New name'],
    ['it has the new one, and Pi is silent', [{ file: B, key: 'k', what: 'renamed', name: 'New name' }], 'New name'],
    ['both have it: Pi went on after it', [{ file: B, what: 'renamed', name: 'New name' }, { file: C, key: 'k', what: 'renamed', name: 'New name' }], 'Two']
  ] as [string, SessionChange[], string][])('a refused rename, %s: that shows, with the reason', async (_, news, shown) => {
    hold({ messages: [{ role: 'user', content: 'middle one', timestamp: 1 }] as SessionState['messages'] })
    send.mockImplementation(async (_k: string, c: { type: string }) => ({
      ok: true,
      data: c.type === 'get_messages' ? { messages: [{ role: 'user', content: 'x', timestamp: 1 }] } : c.type === 'get_commands' ? { commands: [] } : { sessionFile: C, sessionName: 'Two' }
    }))
    window.pi.renameSession = vi.fn(async () => {
      usePiStore.getState().applyEvent('k', { type: 'session_info_changed', name: 'New name' })
      news.forEach(tell)
      throw new Error("Error invoking remote method 'sessions:rename': Error: Why not.")
    })
    await show(true)
    const title = screen.getByRole('textbox', { name: 'Session name' })
    await user.clear(title)
    await user.type(title, 'New name{Enter}')
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Session name' })).toHaveValue(shown))
    expect(await screen.findByText("Couldn't rename: Why not.")).toBeInTheDocument()
  })

  /** Holds the answer to what the composer sends; resolves the function that gives it. */
  const slowSend = (): ((r: unknown) => Promise<void>) => {
    let say: (r: unknown) => void = () => {}
    const before = send.getMockImplementation() as (k: string, c: object) => Promise<unknown>
    send.mockImplementation((k: string, c: { type: string; message?: string }) =>
      c.message !== undefined && !c.message.startsWith('/opm-') ? new Promise((r) => (say = r)) : before(k, c)
    )
    return async (r) => void (await act(async () => say(r)))
  }
  const NO = { ok: false, error: 'Pi is busy.' }
  const attach = async (name: string, type: string): Promise<void> => {
    await user.upload(screen.getByLabelText('Attach files'), new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], name, { type }))
    await screen.findByRole('list', { name: 'Attachments' })
  }
  const attached = (): string[] => screen.queryAllByRole('listitem').flatMap((li) => li.getAttribute('title') ?? [])

  it('a message on its way when Pi goes on elsewhere, then refused: it is back with its own conversation, photo and all, once', async () => {
    hold()
    await show(true)
    await attach('shot.png', 'image/png')
    await user.type(box(), 'look at this')
    const answer = slowSend()
    await user.type(box(), '{Enter}')
    goOn()
    await user.type(box(), 'for the second')
    expect(attached()).toEqual([])
    await answer(NO)
    expect(box()).toHaveValue('for the second')
    expect(attached()).toEqual([])
    expect(screen.getByRole('status')).toHaveTextContent(`${says} The message you sent last wasn't delivered. It's back with the one before.`)
    act(() => tell({ file: B, key: 'k', what: 'renamed', name: 'One' }))
    expect(box()).toHaveValue('look at this')
    expect(attached()).toEqual(['shot.png, 8 B'])
    act(() => tell({ file: C, key: 'k', what: 'renamed', name: 'Two' }))
    act(() => tell({ file: B, key: 'k', what: 'renamed', name: 'One' }))
    expect(box()).toHaveValue('look at this')
    expect(attached()).toEqual(['shot.png, 8 B'])
    expect(send.mock.calls.filter(([, c]) => (c as { message?: string }).message === 'look at this')).toHaveLength(1)
  })

  it('Pi goes on before the window has drawn the sent message as gone: it is still back only once', async () => {
    hold()
    const s = usePiStore.getState().sessions.k
    const draft = { text: 'look at this', attachments: [] }
    drafts.set('k', draft)
    let say: (ok: boolean) => void = () => {}
    const done = sendFrom(s, draft, () => new Promise((r) => (say = r)))
    goOn()
    say(false)
    await done
    expect(takeDraft(undefined, B).draft?.text).toBe('look at this')
  })

  it("Pi goes on while its commands are asked for: the message isn't sent to the other one, and stays with its own", async () => {
    hold({ status: 'running' })
    const before = send.getMockImplementation() as (k: string, c: object) => Promise<unknown>
    let say: () => void = () => {}
    send.mockImplementation((k: string, c: { type: string }) =>
      c.type === 'get_commands' ? new Promise((r) => (say = () => r({ ok: false, error: 'x' }))) : before(k, c)
    )
    await show(true)
    await user.type(box(), '/review this{Enter}')
    goOn()
    await act(async () => say())
    expect(send.mock.calls.filter(([, c]) => (c as { message?: string }).message === '/review this')).toEqual([])
    act(() => tell({ file: B, key: 'k', what: 'renamed', name: 'One' }))
    expect(box()).toHaveValue('/review this')
  })

  it('the same, but Pi took it: nothing of it stays behind', async () => {
    hold()
    await show(true)
    await attach('shot.png', 'image/png')
    await user.type(box(), 'look at this')
    const answer = slowSend()
    await user.type(box(), '{Enter}')
    goOn()
    await answer({ ok: true, data: { disposition: 'started' } })
    act(() => tell({ file: B, key: 'k', what: 'renamed', name: 'One' }))
    expect(box()).toHaveValue('')
    expect(attached()).toEqual([])
  })

  it('refused while the owner looks at another session: it is in its box again when they come back', async () => {
    hold()
    await show(true)
    await user.type(box(), 'look at this')
    const answer = slowSend()
    await user.type(box(), '{Enter}')
    act(() => usePiStore.setState((s) => ({ sessions: { ...s.sessions, two: emptySession('two', 'C:\\work\\beta', C) }, activeKey: 'two' })))
    await answer(NO)
    expect(box()).toHaveValue('')
    act(() => usePiStore.setState({ activeKey: 'k' }))
    expect(box()).toHaveValue('look at this')
  })

  it('come back while it is still on its way: the box waits, and has it again when it is refused', async () => {
    hold()
    await show(true)
    await user.type(box(), 'look at this')
    const answer = slowSend()
    await user.type(box(), '{Enter}')
    const go = (activeKey: string): void => act(() => usePiStore.setState((s) => ({ sessions: { ...s.sessions, two: emptySession('two', 'C:\\work\\beta', C) }, activeKey })))
    go('two')
    go('k')
    expect(box()).toHaveValue('')
    await user.type(box(), 'and more')
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    await answer(NO)
    expect(box()).toHaveValue('and more\nlook at this')
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()
  })

  it('refused, and its conversation is open again in another Pi: it goes in that box', async () => {
    hold()
    await show(true)
    await user.type(box(), 'look at this')
    const answer = slowSend()
    await user.type(box(), '{Enter}')
    goOn()
    act(() => usePiStore.setState((s) => ({ sessions: { ...s.sessions, two: { ...emptySession('two', 'C:\\work\\alpha', B), name: 'middle one' } }, activeKey: 'two' })))
    expect(box()).toHaveValue('')
    await answer(NO)
    expect(box()).toHaveValue('look at this')
  })

  it("a new session that was never saved: the refused message is offered, and its photo goes in the box only at the owner's click", async () => {
    window.pi.open = vi.fn(async () => ({ key: 'k' }))
    send.mockImplementation(async (_k: string, c: { type: string }) => ({ ok: true, data: c.type === 'get_commands' ? { commands: [] } : { sessionFile: 'C:\\s\\--a--\\new.jsonl', messageCount: 0 } }))
    await act(async () => void (await usePiStore.getState().openSession({ cwd: 'C:\\work\\alpha' })))
    await show(true)
    await attach('shot.png', 'image/png')
    await user.type(box(), 'my first words')
    const answer = slowSend()
    await user.type(box(), '{Enter}')
    goOn()
    await answer(NO)
    expect(screen.getByRole('status')).toHaveTextContent(`${says}This wasn't sent:my first wordsAttached: shot.png`)
    expect(box()).toHaveValue('')
    await user.click(screen.getByRole('button', { name: 'Put it in the message box' }))
    expect(box()).toHaveValue('my first words')
    expect(attached()).toEqual(['shot.png, 8 B'])
    expect(screen.queryByRole('status')).toBeNull()
  })

  it("Pi went on elsewhere with messages queued: they are back with their conversation, under what was being typed, and it says so", async () => {
    hold({ status: 'running', queue: { steering: ['stop that'], followUp: ['then test it'] } })
    await show(true)
    await user.type(box(), 'half a thought')
    goOn()
    await screen.findByText('the other one')
    expect(screen.getByRole('status')).toHaveTextContent(
      `${says} The message you hadn't sent is still with the one before. 2 messages that were still queued weren't delivered. They're back with the one before.`
    )
    expect(box()).toHaveValue('')
    act(() => tell({ file: B, key: 'k', what: 'renamed', name: 'One' }))
    expect(box()).toHaveValue('half a thought\nstop that\nthen test it')
  })

  /** Pi's list, and the photo message in it, sent from the box. */
  const queueWithPhoto = async (...texts: string[]): Promise<void> => {
    const before = send.getMockImplementation() as (k: string, c: object) => Promise<unknown>
    const list: string[] = []
    send.mockImplementation(async (k: string, c: { type: string; message?: string }) => {
      if (c.type !== 'steer') return before(k, c)
      list.push(c.message!)
      usePiStore.getState().applyEvent('k', { type: 'queue_update', steering: [...list], followUp: [] } as unknown as PiEvent)
      return { ok: true, data: { disposition: 'queued' } }
    })
    for (const [i, text] of texts.entries()) {
      await attach(`${i}.png`, 'image/png')
      if (text) await user.type(box(), text)
      await user.type(box(), '{Enter}')
      await waitFor(() => expect(attached()).toEqual([]))
    }
  }

  it.each([
    [['look'], "A message that was still queued wasn't delivered. It's back with the one before.", 'look'],
    [['look', 'and here'], "2 messages that were still queued weren't delivered. They're back with the one before.", 'look\nand here'],
    [[''], "A message that was still queued wasn't delivered. It's back with the one before.", '']
  ])('queued with photos (%j) when Pi goes on elsewhere: text and photos are back, and nothing is called lost', async (queue, says2, back) => {
    hold({ status: 'running' })
    await show(true)
    await queueWithPhoto(...queue)
    goOn()
    await screen.findByText('the other one')
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(new RegExp(`^${says} ${says2}$`)))
    expect(attached()).toEqual([])
    act(() => tell({ file: B, key: 'k', what: 'renamed', name: 'One' }))
    expect(box()).toHaveValue(back)
    expect(attached()).toEqual(queue.map((_, i) => `${i}.png, 8 B`))
  })

  it('Pi ends with messages queued: they are in the box, photos and all, and still when the session is opened again; a phone\'s stays where it was', async () => {
    hold({ status: 'running' })
    await show(true)
    await queueWithPhoto('look')
    act(() => usePiStore.getState().applyEvent('k', { type: 'queue_update', steering: ['look', 'from a phone'], followUp: [] } as unknown as PiEvent))
    await user.type(box(), 'half a thought')
    act(() => usePiStore.getState().applyExit('k', { code: 1, stderrTail: 'boom' }))
    expect(box()).toHaveValue('half a thought\nlook')
    expect(attached()).toEqual(['0.png, 8 B'])
    expect(usePiStore.getState().sessions.k.queue).toEqual({ steering: ['from a phone'], followUp: [] })
    window.pi.open = vi.fn(async () => ({ key: 'again' }))
    await user.click(row(/^middle/))
    await waitFor(() => expect(usePiStore.getState().activeKey).toBe('again'))
    expect(box()).toBeEnabled()
    expect(box()).toHaveValue('half a thought\nlook')
    expect(attached()).toEqual(['0.png, 8 B'])
  })

  it('archived after its Pi went elsewhere unseen: that Pi stays in view with its question, and the archived one is what was pointed at', async () => {
    hold()
    await show(true)
    await user.type(box(), 'half a thought')
    // Main asks Pi, finds it on the other one, and archives only the file.
    archiveSession.mockImplementationOnce(async (file, on) => void mark(file, on))
    send.mockImplementation(async (_k: string, c: { type: string }) => ({
      ok: true,
      data: c.type === 'get_messages' ? { messages: [{ role: 'user', content: 'the other one', timestamp: 1 }] } : c.type === 'get_commands' ? { commands: [] } : { sessionFile: C, sessionName: 'Two' }
    }))
    await pick(/^middle one/, 'Archive')
    await screen.findByText('the other one')
    ask() // from there
    expect(usePiStore.getState().sessions.k).toMatchObject({ sessionFile: C, name: 'Two' })
    expect(usePiStore.getState().activeKey).toBe('k')
    expect(usePending.getState().dialogs.k).toHaveLength(1)
    expect(close).not.toHaveBeenCalled()
    await waitFor(() => expect(groups()).toContain('alpha: Newest'))
    expect(box()).toHaveValue('')
    expect(takeDraft(undefined, B).draft?.text).toBe('half a thought') // for when it is brought back
  })

  it('a refused delete says why, and leaves the session open, in front, with its run and its unsent message', async () => {
    hold({ status: 'running' })
    await show(true)
    await user.type(box(), 'half a thought')
    const why = "Nothing was changed: “About beta” doesn't answer."
    window.pi.deleteSession = vi.fn(async () => Promise.reject(new Error(`Error invoking remote method 'sessions:delete': Error: ${why}`)))
    await pick(/^middle one/, 'Delete')
    const dialog = screen.queryByRole('alertdialog')
    if (dialog) await user.click(within(dialog).getByRole('button', { name: /Delete/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent(why)
    expect(usePiStore.getState()).toMatchObject({ activeKey: 'k', sessions: { k: { status: 'running' } } })
    expect(close).not.toHaveBeenCalled()
    expect(box()).toHaveValue('half a thought')
  })

  it.each([
    ['main closes it, and says so first', true, 'idle'],
    ['main says so later', false, 'idle'],
    ['its Pi had ended', false, 'exited']
  ] as const)('deleted here while it is open (%s): it leaves the window, and nothing is said of it', async (_, first, status) => {
    hold({ status })
    await show(true)
    await user.type(status === 'exited' ? document.body : box(), 'x')
    window.pi.deleteSession = vi.fn(async () => {
      list = list.filter((s) => s.file !== B)
      send.mockResolvedValue({ ok: false, error: 'Pi is not running.' })
      if (first) tell({ file: B, key: 'k', what: 'deleted' })
    })
    await pick(/^middle one/, 'Delete')
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(usePiStore.getState()).toMatchObject({ activeKey: undefined, sessions: {} }))
    if (!first) act(() => tell({ file: B, key: 'k', what: 'deleted' }))
    expect(screen.queryByText(/deleted from your phone/)).toBeNull()
    expect(drafts.size).toBe(0)
    expect(close).not.toHaveBeenCalled()
  })

  it('deleted here, but its Pi had gone on elsewhere unseen: that conversation is shown, not lost with it', async () => {
    hold()
    await show(true)
    window.pi.deleteSession = vi.fn(async () => {
      list = list.filter((s) => s.file !== B)
      send.mockImplementation(async (_k: string, c: { type: string }) => ({ ok: true, data: c.type === 'get_messages' ? { messages: [{ role: 'user', content: 'the other one', timestamp: 1 }] } : c.type === 'get_commands' ? { commands: [] } : { sessionFile: C, sessionName: 'Two' } }))
    })
    await pick(/^middle one/, 'Delete')
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }))
    expect(await screen.findByText('the other one')).toBeInTheDocument()
    expect(usePiStore.getState().sessions.k.sessionFile).toBe(C)
  })

  it('the folder follows Pi in the header; an approval names the one it came with; a question from the folder Pi left goes at once', async () => {
    hold()
    render(
      <>
        <ExtensionUiHost />
        <Conversation controls={null} dialog={<ExtensionUiCard />} />
      </>
    )
    const asks = (id: string, method: 'select' | 'confirm', title: string, cwd?: string | null): void =>
      events.forEach((f) => f('k', { type: 'extension_ui_request', id, method, title, cwd, message: '', options: ['Allow once', 'Allow bash for this session', 'Deny'] } as PiEvent))
    const card = (): HTMLElement | null => screen.queryByRole('dialog')
    act(() => asks('old', 'confirm', 'Go on in alpha?', 'C:\\work\\alpha'))
    expect(card()).toHaveTextContent('Go on in alpha?')
    // All in one go, as main sends them.
    act(() => {
      tell({ file: C, key: 'k', what: 'renamed', cwd: 'C:\\work\\beta' })
      expect(usePending.getState().dialogs.k).toBeUndefined() // before main withdraws it
    })
    expect(card()).toBeNull()
    act(() => asks('new', 'select', 'Allow bash: rm -rf build', 'C:\\work\\beta'))
    expect(card()).toHaveTextContent(/^Allow bash: rm -rf buildIn C:\\work\\beta/)
    expect(card()).toHaveAccessibleDescription('In C:\\work\\beta')
    expect(screen.getByTestId('session-folder')).toHaveTextContent('C:\\work\\beta')
    act(() => tell({ file: C, key: 'k', what: 'renamed', cwd: null }))
    expect(screen.getByTestId('session-folder')).toHaveTextContent('Folder not known')
    expect(card()).toHaveTextContent('In C:\\work\\beta') // its own, still
    act(() => tell({ file: C, key: 'k', what: 'renamed', cwd: 'C:/work/beta/' })) // written another way
    expect(card()).toHaveTextContent('In C:\\work\\beta')
    expect(usePiStore.getState().sessions.k.name).not.toBe('')
    const rlo = String.fromCodePoint(0x202e)
    act(() => tell({ file: C, key: 'k', what: 'renamed', cwd: `C:\\work\\beta${rlo}x\n` }))
    expect(screen.getByTestId('session-folder').textContent).toBe('C:\\work\\beta⟨U+202E⟩x⟨U+000A⟩')
    expect(screen.getByTestId('session-folder').title).toBe('C:\\work\\beta⟨U+202E⟩x⟨U+000A⟩')
    act(() => usePending.getState().remove('k', 'new'))
    // Without a folder of its own the session's never stands in for it, now or later.
    for (const [id, cwd] of [['a', null], ['b', undefined]] as const) {
      act(() => asks(id, 'select', 'Allow bash: ls', cwd))
      expect(card()).toHaveTextContent(/^Allow bash: lsFolder not known/)
      expect(card()).toHaveAccessibleDescription('Folder not known')
      act(() => tell({ file: C, key: 'k', what: 'renamed', cwd: `C:\\work\\${id}` }))
      expect(card()).toHaveTextContent('Folder not known')
      act(() => usePending.getState().remove('k', id))
    }
  })

  it("the folder of a session the window doesn't have yet is not given to another one on the same file", () => {
    hold({ status: 'exited' })
    act(() => tell({ file: B, key: 'later', what: 'renamed', cwd: 'C:\\work\\beta' }))
    expect(usePiStore.getState().sessions.k.cwd).toBe('C:\\work\\alpha')
  })

  it('archived in front: the empty state says what happened, and the draft is there when it is opened again', async () => {
    hold()
    await show(true)
    await user.type(box(), 'half a thought')
    mark(B, true)
    act(() => tell({ file: B, key: 'k', what: 'archived' }))
    expect(screen.getByRole('heading', { name: 'What should we work on?' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent("“middle one” was archived from your phone. It's under Archived in the sidebar, with the message you hadn't sent.")
    expect(close).not.toHaveBeenCalled()
    await waitFor(() => expect(groups()).toEqual(['alpha: Newest', 'beta: oldest', 'Archived: ']))
    expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull()
    await user.click(archivedHeader())
    await user.click(row(/^middle/))
    await waitFor(() => expect(box()).toHaveValue('half a thought'))
    expect(screen.queryByText(/from your phone/)).toBeNull() // seen
  })

  it('deleted in front: says where it went, and gives back the message that was never sent', async () => {
    hold()
    await show(true)
    await user.type(box(), 'line one{Shift>}{Enter}{/Shift}line two')
    list = list.filter((s) => s.file !== B)
    act(() => tell({ file: B, key: 'k', what: 'deleted' }))
    const line = screen.getByRole('status')
    expect(line).toHaveTextContent("“middle one” was deleted from your phone. It's in the Recycle Bin.")
    expect(within(line).getByText(/line one\s+line two/)).toBeInTheDocument()
    await user.click(within(line).getByRole('button', { name: 'Copy message' }))
    expect(copied).toEqual(['line one\nline two'])
    // It stays until the owner has done with it, also over another session.
    await user.click(row(/^Newest/))
    await waitFor(() => expect(usePiStore.getState().activeKey).toBe('again'))
    await user.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByText(/from your phone/)).toBeNull()
  })

  it.each([true, false])('archived in front, then deleted (a draft: %s): only the last is said, and a draft is still offered', async (draft) => {
    hold()
    await show(true)
    if (draft) await user.type(box(), 'half a thought')
    act(() => tell({ file: B, key: 'k', what: 'archived' }))
    expect(screen.getByText(/was archived from your phone/)).toBeInTheDocument()
    act(() => tell({ file: B, what: 'deleted' }))
    expect(screen.queryByText(/was archived/)).toBeNull()
    expect(screen.getByText(/^“middle one” was deleted from your phone. It's in the Recycle Bin.$/)).toBeInTheDocument()
    expect(screen.queryAllByRole('button', { name: 'Copy message' })).toHaveLength(draft ? 1 : 0)
    expect(screen.queryAllByText('half a thought')).toHaveLength(draft ? 1 : 0)
  })

  it('archived in front, then brought back or deleted here: nothing is said of the archive any more', async () => {
    hold()
    await show(true)
    act(() => tell({ file: B, key: 'k', what: 'archived' }))
    act(() => tell({ file: B, what: 'unarchived' }))
    expect(screen.queryByText(/from your phone/)).toBeNull()
    hold()
    mark(B, true)
    act(() => tell({ file: B, key: 'k', what: 'archived' }))
    expect(screen.getByText(/was archived from your phone/)).toBeInTheDocument()
    await waitFor(() => expect(archivedHeader()).toBeInTheDocument())
    await user.click(archivedHeader())
    await pick(/^middle/, 'Delete')
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(screen.queryByText(/from your phone/)).toBeNull())
  })

  it('behind another session: nothing is said, unless a message is lost', async () => {
    hold({}, false)
    await show(true)
    act(() => tell({ file: B, key: 'k', what: 'archived' }))
    expect(useGone.getState().gone).toEqual([])
    hold({}, false)
    drafts.set('k', { text: '', attachments: [{ id: 1, name: 'notes.txt', size: 1, kind: 'text', text: 'x' }] })
    act(() => tell({ file: B, key: 'k', what: 'deleted' }))
    expect(screen.getByRole('status')).toHaveTextContent('Attached: notes.txt')
  })

  it('archived with a draft, then deleted: the draft is given back, under its title', async () => {
    hold()
    drafts.set('k', { text: 'keep me', attachments: [] })
    act(() => tell({ file: B, key: 'k', what: 'archived' }))
    act(() => tell({ file: B, what: 'deleted' }))
    expect(useGone.getState().gone.at(-1)).toMatchObject({ title: 'middle one', what: 'deleted', lost: { text: 'keep me', files: [] } })
  })

  it('a session whose Pi had ended here, and one with no file yet, leave the window too', () => {
    hold({ status: 'exited' })
    act(() => tell({ file: B, what: 'deleted' })) // main holds no key for it
    expect(usePiStore.getState().sessions).toEqual({})
    hold({ sessionFile: undefined })
    act(() => tell({ file: '', key: 'k', what: 'deleted' }))
    expect(usePiStore.getState().sessions).toEqual({})
  })

  it('an answer to an older question never replaces a newer list', async () => {
    await show()
    const answers: ((l: SessionSummary[]) => void)[] = []
    window.pi.listSessions = () => new Promise((r) => answers.push((sessions) => r({ sessions, unreadable: 0 })))
    const before = list
    act(() => {
      tell({ file: B, what: 'archived' })
      tell({ file: C, what: 'deleted' })
    })
    await act(async () => answers[1]([list[0]]))
    await act(async () => answers[0](before))
    expect(groups()).toEqual(['alpha: Newest'])
  })
})

describe('an open session is moved to another folder', () => {
  const MOVED = 'C:\\s\\--new--\\2.jsonl'
  const NEW = 'C:\\work\\new'
  let opened: { cwd: string; sessionFile?: string }[]
  /** Pi doesn't start in these folders. */
  let bad: string[]
  beforeEach(() => {
    let n = 1
    for (const k of ['k2', 'k3', 'k4']) usePiStore.getState().setDraft(k, false)
    opened = []
    bad = []
    Object.assign(window.pi, {
      open: vi.fn(async (o: (typeof opened)[number]) => {
        opened.push(o)
        if (bad.includes(o.cwd)) throw new Error('No Pi here.')
        return { key: `k${++n}` }
      }),
      moveSession: vi.fn(async () => ({ file: MOVED }))
    })
  })
  const move = async (key = 'k'): Promise<void> => {
    await act(async () => void (await usePiStore.getState().moveSession(key, NEW).catch((e: Error) => usePiStore.setState({ error: e.message }))))
    await act(async () => {})
  }
  const attach = (name = 'notes.md'): Promise<void> => user.upload(screen.getByLabelText('Attach files'), new File(['hello'], name, { type: 'text/markdown' }))
  const old = { messages: [{ role: 'user', content: 'before', timestamp: 1 }] as never }

  it('what was typed, and its attachment, are in its box after the move, once, and nowhere else', async () => {
    hold(old)
    await show(true)
    await user.type(box(), 'half a thought')
    await attach()
    await screen.findByText('notes.md')
    await move()
    expect(opened).toEqual([{ cwd: NEW, sessionFile: MOVED }])
    expect(usePiStore.getState().activeKey).toBe('k2')
    expect(box()).toHaveValue('half a thought')
    expect((box() as HTMLTextAreaElement).selectionStart).toBe('half a thought'.length)
    expect(screen.getAllByText('notes.md')).toHaveLength(1)
    expect([...drafts.keys()]).toEqual(['k2'])
    expect([takeDraft(undefined, B), takeDraft(undefined, MOVED)]).toEqual([{}, {}])
  })

  it('it cannot be moved, or Pi does not start there: the message is still with it', async () => {
    hold(old)
    await show(true)
    await user.type(box(), 'half a thought')
    vi.mocked(window.pi.moveSession).mockRejectedValueOnce(new Error('In use.'))
    await move()
    expect(opened.at(-1)).toEqual({ cwd: 'C:\\work\\alpha', sessionFile: 'c:/s/--a--/2.jsonl' })
    expect(box()).toHaveValue('half a thought')
    bad = [NEW]
    await move('k2')
    expect(usePiStore.getState().sessions).toEqual({})
    expect(takeDraft(undefined, MOVED).draft?.text).toBe('half a thought') // for when its row is opened
  })

  it('one in the background keeps its message, and the one in front its own', async () => {
    hold(old)
    const front = { ...emptySession('front', 'C:\\work\\beta', A), ...old }
    act(() => usePiStore.setState((s) => ({ sessions: { ...s.sessions, front }, activeKey: 'front' })))
    drafts.set('k', { text: 'for the moved one', attachments: [] })
    await show(true)
    await user.type(box(), 'for the front')
    await move()
    expect(usePiStore.getState().activeKey).toBe('front')
    expect(box()).toHaveValue('for the front')
    expect(drafts.has('k')).toBe(false)
    act(() => usePiStore.getState().setActive('k2'))
    expect(box()).toHaveValue('for the moved one')
  })

  describe('a new one with only a message being typed', () => {
    let key: string
    const start = async (): Promise<void> => {
      await show(true)
      await act(async () => void (key = (await usePiStore.getState().openSession({ cwd: 'C:\\work\\alpha' }))!))
      act(() => usePiStore.setState((s) => ({ sessions: { [key]: { ...s.sessions[key], sessionFile: B } } })))
      await user.type(box(), 'my first words')
      opened = []
    }

    it('starts anew in the other folder, with it', async () => {
      await start()
      await move(key)
      expect(opened).toEqual([{ cwd: NEW }]) // it has no file yet to move
      expect(window.pi.moveSession).not.toHaveBeenCalled()
      expect(box()).toHaveValue('my first words')
      expect(isEmpty(usePiStore.getState().sessions[usePiStore.getState().activeKey!])).toBe(false)
    })

    it('leaves no empty file behind', async () => {
      list = list.map((s) => (s.file === B ? { ...s, firstPrompt: undefined } : s))
      await start()
      await move(key)
      expect(window.pi.deleteSession).toHaveBeenCalledWith(B)
    })

    it('in the background, it is not taken for an empty one there', async () => {
      await start()
      const front = { ...emptySession('front', 'C:\\work\\beta', A), ...old }
      act(() => usePiStore.setState((s) => ({ sessions: { ...s.sessions, front }, activeKey: 'front' })))
      // Before anything of the one that is moved is drawn.
      let empty: boolean | undefined
      const off = usePiStore.subscribe((s) => {
        const there = Object.values(s.sessions).find((x) => x.cwd === NEW)
        if (there) empty ??= isEmpty(there)
      })
      await move(key)
      off()
      expect(empty).toBe(false)
      expect(usePiStore.getState().activeKey).toBe('front')
    })

    it('goes back to its folder when Pi does not start in the other one, and says why', async () => {
      await start()
      bad = [NEW]
      await move(key)
      expect(opened).toEqual([{ cwd: NEW }, { cwd: 'C:\\work\\alpha' }])
      expect(box()).toHaveValue('my first words')
      expect(Object.values(usePiStore.getState().sessions)[0].error).toBe("Couldn't move the session: No Pi here.")
    })

    it('is offered on top when Pi starts nowhere any more', async () => {
      await start()
      bad = [NEW, 'C:\\work\\alpha']
      await move(key)
      const line = useGone.getState().gone[0]
      expect(line).toMatchObject({ what: 'closed', lost: { text: 'my first words' } })
      expect(screen.getByText(/couldn't be moved, or opened again\.$/)).toBeInTheDocument()
      expect(screen.getByText('my first words')).toBeInTheDocument()
    })

    it('joins what is typed in a new one that is in that folder already', async () => {
      await start()
      await act(async () => void (await usePiStore.getState().openSession({ cwd: NEW })))
      const there = usePiStore.getState().activeKey!
      expect(there).not.toBe(key)
      await move(key)
      expect(usePiStore.getState().activeKey).toBe(there)
      expect(box()).toHaveValue('my first words')
      expect(Object.keys(usePiStore.getState().sessions)).toEqual([there])
    })
  })

  it('a message on its way, or one that waits in the queue: refused, and nothing closes', async () => {
    hold(old)
    await show(true)
    let answer = (_: unknown): void => {}
    send.mockImplementationOnce(() => new Promise((r) => (answer = r)))
    await act(async () => void usePiStore.getState().prompt('k', 'just sent'))
    await move()
    expect(usePiStore.getState().error).toBe('Stop the run before moving this session')
    await act(async () => answer({ ok: true, data: { disposition: 'started' } }))
    act(() => usePiStore.setState((s) => ({ sessions: { k: { ...s.sessions.k, status: 'idle', queue: { steering: ['wait'], followUp: [] } } } })))
    await move()
    expect(usePiStore.getState().error).toBe('A message is still waiting in this session. Stop it, or send another message first.')
    expect(close).not.toHaveBeenCalled()
    expect(opened).toEqual([])
  })

  it('from its row, after its Pi has ended: the message waits for it in its new place', async () => {
    window.pi.pickFolder = async () => NEW
    hold({ ...old, status: 'exited' })
    drafts.set('k', { text: 'half a thought', attachments: [] })
    await show(true)
    await pick(/^About beta|^middle one/, 'Move to folder…')
    await waitFor(() => expect(window.pi.moveSession).toHaveBeenCalled())
    await waitFor(() => expect(usePiStore.getState().sessions).toEqual({}))
    await act(async () => {})
    expect(takeDraft(undefined, MOVED).draft?.text).toBe('half a thought')
    expect(takeDraft(undefined, B)).toEqual({})
  })
})
