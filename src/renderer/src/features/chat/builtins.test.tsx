// @vitest-environment jsdom
// The app's own slash commands (builtins.ts) in the composer, the header-title rename and the command notices.
import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PiApi, RpcResult } from '../../../../shared/ipc'
import { emptySession, usePiStore, type SessionState, type UiMessage } from '../../store'
import { Conversation } from '.'
import { APP_COMMANDS, compactionLine, parseCommand, sessionTitle, shortTokens, type AppActions } from './builtins'
import { filterCommands, slashItems, type PiCommand } from './commands'
import { drafts } from './drafts'
import { SHORTCUTS } from './hotkeys'
import { useNotices } from './notices'

const PI_COMMANDS: PiCommand[] = [
  { name: 'undo', description: 'Put back the files', source: 'extension' },
  { name: 'compact', description: "An extension's compact", source: 'extension' },
  { name: 'fix-tests', description: 'Fix failing tests', source: 'prompt' }
]

const answers: Record<string, unknown> = {}
const send = vi.fn(async (_k: string, cmd: { type: string }): Promise<RpcResult<unknown>> => {
  if (cmd.type === 'get_commands') return { ok: true, data: { commands: PI_COMMANDS } }
  if (cmd.type in answers) return { ok: true, data: answers[cmd.type] }
  return { ok: false, error: `unexpected ${cmd.type}` }
})
const host = {
  saveHtmlDialog: vi.fn(async (_name: string): Promise<string | null> => 'C:/out/Work.html'),
  showInFolder: vi.fn(async (_path: string) => {}),
  copyText: vi.fn(async (_text: string) => {})
}
const actions = {
  prompt: vi.fn(async (..._a: unknown[]) => true),
  steer: vi.fn(async (..._a: unknown[]) => true),
  followUp: vi.fn(async (..._a: unknown[]) => true),
  abort: vi.fn(async (..._a: unknown[]): Promise<string[]> => []),
  renameSession: vi.fn(async (..._a: unknown[]): Promise<RpcResult<unknown>> => ({ ok: true, data: undefined })),
  compact: vi.fn(async (..._a: unknown[]): Promise<RpcResult<unknown>> => ({ ok: true, data: {} })),
  fork: vi.fn(async (..._a: unknown[]): Promise<RpcResult<{ text?: string; cancelled: boolean }>> => ({
    ok: true,
    data: { text: 'second question', cancelled: false }
  })),
  clone: vi.fn(async (..._a: unknown[]): Promise<RpcResult<{ cancelled: boolean }>> => ({ ok: true, data: { cancelled: false } })),
  reload: vi.fn(async (..._a: unknown[]): Promise<string | undefined> => 'k2')
}
const app = {
  newSession: vi.fn(),
  openModelMenu: vi.fn(),
  focusSearch: vi.fn(),
  showSession: vi.fn(),
  openSettings: vi.fn(),
  setTheme: vi.fn(async () => {}),
  quit: vi.fn()
} satisfies AppActions

const user = (content: string): UiMessage => ({ role: 'user', content, timestamp: 1 })
function show(patch: Partial<SessionState> = {}): void {
  act(() => usePiStore.setState({ sessions: { k: { ...emptySession('k', 'C:/work'), ...patch } }, activeKey: 'k', error: undefined }))
}
const box = (): HTMLTextAreaElement => screen.getByRole('combobox', { name: 'Message' })
const run = async (text: string): Promise<void> => {
  await userEvent.clear(box())
  await userEvent.click(box())
  await userEvent.paste(text)
  await userEvent.keyboard('{Enter}')
}
const notices = (): string[] => useNotices.getState().notices.map((n) => n.message)

beforeEach(() => {
  vi.clearAllMocks()
  for (const k of Object.keys(answers)) delete answers[k]
  drafts.clear()
  useNotices.setState({ notices: [] })
  vi.stubGlobal('window', Object.assign(window, { pi: { send, ...host } as unknown as PiApi }))
  Element.prototype.scrollIntoView = (): void => {}
  usePiStore.setState({ ...actions, sessions: {}, activeKey: undefined, error: undefined })
  render(<Conversation controls={null} app={app} />)
  show({ messages: [user('first question')] })
})
afterEach(cleanup)

describe('the slash list', () => {
  it('lists the app commands first with their descriptions, then Pi’s, hiding a Pi command with an app name', async () => {
    await userEvent.type(box(), '/')
    await screen.findByRole('option', { name: /\/undo/ })
    const rows = within(screen.getByRole('listbox', { name: 'Commands' })).getAllByRole('option')
    const app = filterCommands([...APP_COMMANDS], '')
    expect(rows.map((r) => r.textContent)).toEqual([...app.map((c) => `/${c.name}${c.description}`), '/fix-testsFix failing tests', '/undoPut back the files'])
    expect(rows.filter((r) => r.textContent?.startsWith('/compact'))).toHaveLength(1)
    expect(rows.find((r) => r.textContent?.startsWith('/compact'))).toHaveTextContent('Compact the conversation')

    await userEvent.type(box(), 'co')
    expect(within(screen.getByRole('listbox')).getAllByRole('option').map((r) => r.firstElementChild?.textContent)).toEqual([
      '/compact',
      '/copy'
    ])
  })

  it('Enter on a partly typed app command completes it; on one typed in full it runs', async () => {
    await userEvent.type(box(), '/hel')
    await screen.findByRole('option', { name: /\/help/ })
    await userEvent.keyboard('{Enter}')
    expect(box()).toHaveValue('/help ')
    expect(screen.queryByRole('dialog')).toBeNull()
    await userEvent.clear(box())
    await userEvent.type(box(), '/help')
    await userEvent.keyboard('{Enter}')
    expect(screen.getByRole('dialog', { name: 'Commands and shortcuts' })).toBeInTheDocument()
  })

  it('slashItems puts app matches before Pi matches for any query', () => {
    expect(slashItems(PI_COMMANDS, 'o').map((c) => `${c.source}:${c.name}`)).toEqual([
      ...filterCommands([...APP_COMMANDS], 'o').map((c) => `app:${c.name}`),
      'extension:undo'
    ])
  })

  it('an app command is handled in the app and never sent, even one Pi also lists', async () => {
    for (const c of APP_COMMANDS.filter((c) => !['quit', 'exit', 'fork', 'tree', 'help', 'hotkeys'].includes(c.name))) {
      await run(`/${c.name}`)
    }
    expect(actions.prompt).not.toHaveBeenCalled()
    expect(actions.steer).not.toHaveBeenCalled()
    expect(send.mock.calls.map((c) => c[1].type)).not.toContain('prompt')
  })
})

describe('/rename, /name and the header title', () => {
  const title = (): HTMLInputElement => screen.getByRole('textbox', { name: 'Session name' })

  it('the header shows the name, else the first user message, else New session (the sidebar’s title)', () => {
    expect(title()).toHaveValue('first question')
    expect(title()).toHaveAttribute('title', 'Rename')
    show({ name: 'Named', messages: [user('first question')] })
    expect(title()).toHaveValue('Named')
    show({ messages: [] })
    expect(title()).toHaveValue('New session')
    expect(sessionTitle({ ...emptySession('k', 'C:/w'), messages: [user('  a\n\n b  ')] })).toBe('a b')
    expect(sessionTitle({ ...emptySession('k', 'C:/w'), messages: [user('x'.repeat(200))] })).toHaveLength(120)
  })

  it('/rename <name> and /name <name> rename through the store; the box empties', async () => {
    await run('/rename  Refactor parser ')
    expect(actions.renameSession).toHaveBeenLastCalledWith('k', 'Refactor parser')
    await run('/name Other')
    expect(actions.renameSession).toHaveBeenLastCalledWith('k', 'Other')
    expect(box()).toHaveValue('')
  })

  it('/rename alone puts the caret in the header title, all selected; Enter saves through the same store action', async () => {
    await run('/rename')
    expect(title()).toHaveFocus()
    expect([title().selectionStart, title().selectionEnd]).toEqual([0, 'first question'.length])
    await userEvent.keyboard('From the header{Enter}')
    expect(actions.renameSession).toHaveBeenCalledWith('k', 'From the header')
    expect(actions.renameSession).toHaveBeenCalledTimes(1)
    act(() => title().blur()) // nothing more to save
    expect(actions.renameSession).toHaveBeenCalledTimes(1)
  })

  it('a click edits it; Escape puts the title back without stopping a run, empty keeps the name, leaving saves', async () => {
    show({ messages: [user('first question')], status: 'running' })
    await userEvent.click(title())
    await userEvent.type(title(), ' more')
    expect(title()).toHaveValue('first question more')
    await userEvent.keyboard('{Escape}')
    expect(title()).toHaveValue('first question')
    expect(actions.abort).not.toHaveBeenCalled()

    await userEvent.clear(title())
    await userEvent.keyboard('{Enter}')
    expect(title()).toHaveValue('first question')
    expect(actions.renameSession).not.toHaveBeenCalled()

    await userEvent.type(title(), '!')
    act(() => title().blur())
    expect(actions.renameSession).toHaveBeenCalledWith('k', 'first question!')
    expect(actions.renameSession).toHaveBeenCalledTimes(1)
  })
})

describe('/compact', () => {
  it('passes the instructions; the result line reads "Compacted: 150K → 32K tokens"', async () => {
    await run('/compact keep the API notes')
    expect(actions.compact).toHaveBeenCalledWith('k', 'keep the API notes')
    await run('/compact')
    expect(actions.compact).toHaveBeenLastCalledWith('k', '')
    show({ messages: [user('first question')], compaction: { before: 150000, after: 32000 } })
    expect(screen.getByTestId('compacted')).toHaveTextContent('Compacted: 150K → 32K tokens')
    expect(shortTokens(3200)).toBe('3.2K')
    expect(shortTokens(1_500_000)).toBe('1.5M')
    expect(shortTokens(950)).toBe('950')
    expect(compactionLine({ before: 2000 })).toBe('Compacted from 2K tokens')
  })

  it('/compact, /fork, /clone and /reload are refused during a run with the inline note; the text stays', async () => {
    show({ messages: [user('first question')], status: 'running' })
    for (const name of ['compact', 'fork', 'clone', 'reload']) {
      await run(`/${name}`)
      expect(screen.getByText(`Wait for the run to finish to run /${name}`)).toHaveAttribute('role', 'status')
      expect(box()).toHaveValue(`/${name}`)
    }
    expect(actions.compact).not.toHaveBeenCalled()
    expect(actions.clone).not.toHaveBeenCalled()
    expect(actions.reload).not.toHaveBeenCalled()
    expect(screen.queryByRole('listbox', { name: 'Fork from a message' })).toBeNull()
    expect(actions.steer).not.toHaveBeenCalled()
  })
})

describe('/fork and /clone', () => {
  beforeEach(() => {
    answers.get_fork_messages = {
      messages: [
        { entryId: 'e1', text: 'first question' },
        { entryId: 'e3', text: 'second question\nwith a second line' }
      ]
    }
  })

  it('/fork lists the user messages newest first; picking one forks at its entry and puts its text in the box', async () => {
    await run('/fork')
    const picker = await screen.findByRole('listbox', { name: 'Fork from a message' })
    expect(picker).toHaveFocus()
    expect(await within(picker).findAllByRole('option')).toHaveLength(2)
    expect(within(picker).getAllByRole('option').map((o) => o.textContent)).toEqual(['second question with a second line', 'first question'])
    await userEvent.keyboard('{ArrowDown}{Enter}')
    expect(actions.fork).toHaveBeenCalledWith('k', 'e1')
    expect(box()).toHaveValue('second question')
    expect(box()).toHaveFocus()
    expect(screen.queryByRole('listbox', { name: 'Fork from a message' })).toBeNull()
  })

  it('a click picks; Escape closes without forking or stopping a run', async () => {
    await run('/fork')
    const picker = await screen.findByRole('listbox', { name: 'Fork from a message' })
    await within(picker).findAllByRole('option')
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('listbox', { name: 'Fork from a message' })).toBeNull()
    expect(actions.fork).not.toHaveBeenCalled()
    expect(actions.abort).not.toHaveBeenCalled()

    await run('/fork')
    await userEvent.click((await screen.findAllByRole('option'))[0])
    expect(actions.fork).toHaveBeenCalledWith('k', 'e3')
  })

  it('a cancelled fork says so and leaves the box empty', async () => {
    actions.fork.mockResolvedValueOnce({ ok: true, data: { cancelled: true } })
    await run('/fork')
    await userEvent.click((await screen.findAllByRole('option'))[0])
    expect(notices()).toEqual(['Fork was cancelled'])
    expect(box()).toHaveValue('')
  })

  it('/clone clones and says the original is still in the sidebar; cancelled says so', async () => {
    await run('/clone')
    expect(actions.clone).toHaveBeenCalledWith('k')
    expect(notices()).toEqual(['Cloned. The original is still in the sidebar.'])
    actions.clone.mockResolvedValueOnce({ ok: true, data: { cancelled: true } })
    await run('/clone')
    expect(notices()).toContain('Clone was cancelled')
  })
})

describe('/export and /copy', () => {
  it('/export asks main for a path named after the session, exports there, and offers Show in folder', async () => {
    answers.export_html = { path: 'C:/out/Work.html' }
    show({ name: 'Work', messages: [user('q')] })
    await run('/export')
    expect(host.saveHtmlDialog).toHaveBeenCalledWith('Work')
    expect(send).toHaveBeenCalledWith('k', { type: 'export_html', outputPath: 'C:/out/Work.html' })
    expect(notices()).toEqual(['Exported'])
    await userEvent.click(screen.getByRole('button', { name: 'Show in folder' }))
    expect(host.showInFolder).toHaveBeenCalledWith('C:/out/Work.html')
  })

  it('a cancelled Save dialog does nothing', async () => {
    host.saveHtmlDialog.mockResolvedValueOnce(null)
    await run('/export')
    expect(send.mock.calls.map((c) => c[1].type)).not.toContain('export_html')
    expect(notices()).toEqual([])
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('/copy puts the last reply on the clipboard; no reply says so', async () => {
    answers.get_last_assistant_text = { text: 'The answer.' }
    await run('/copy')
    expect(host.copyText).toHaveBeenCalledWith('The answer.')
    expect(notices()).toEqual(['Copied the last reply'])
    answers.get_last_assistant_text = { text: null }
    await run('/copy')
    expect(host.copyText).toHaveBeenCalledTimes(1)
    expect(notices()).toEqual(['Copied the last reply', 'No reply to copy yet'])
  })

  it('a failing command shows its error in the note under the box', async () => {
    host.copyText.mockRejectedValueOnce(new Error('clipboard busy'))
    answers.get_last_assistant_text = { text: 'x' }
    await run('/copy')
    expect(await screen.findByRole('status')).toHaveTextContent('clipboard busy')
  })
})

describe('/tree', () => {
  it('opens the tree dialog; Fork from here forks like /fork', async () => {
    const msg = (id: string, parentId: string | null, role: string, text: string, children: unknown[] = []): unknown => ({
      entry: { type: 'message', id, parentId, timestamp: '2026-12-09T10:00:00.000Z', message: { role, content: text } },
      children
    })
    answers.get_tree = {
      tree: [msg('u1', null, 'user', 'hello', [msg('a1', 'u1', 'assistant', 'hi', [msg('u2', 'a1', 'user', 'more'), msg('u3', 'a1', 'user', 'other')])])],
      leafId: 'u3'
    }
    answers.get_fork_messages = { messages: [] }
    await run('/tree')
    const dialog = screen.getByRole('dialog', { name: 'Session tree' })
    const rows = await within(dialog).findAllByRole('listitem')
    expect(rows.map((r) => r.querySelector('span')?.textContent)).toEqual(['hello', 'hi', 'more', 'other'])
    expect(within(rows[2]).queryByRole('button', { name: 'Fork from here' })).toBeNull() // off the branch
    await userEvent.click(within(rows[3]).getByRole('button', { name: 'Fork from here' }))
    expect(actions.fork).toHaveBeenCalledWith('k', 'u3')
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('the shell commands', () => {
  it.each([
    ['/new', 'newSession'],
    ['/clear', 'newSession'],
    ['/model', 'openModelMenu'],
    ['/resume', 'focusSearch'],
    ['/session', 'showSession'],
    ['/settings', 'openSettings']
  ] as const)('%s calls %s', async (text, action) => {
    await run(text)
    expect(app[action]).toHaveBeenCalledTimes(1)
    expect(box()).toHaveValue('')
  })

  it('/instructions opens Settings on the Instructions box', async () => {
    await run('/instructions')
    expect(app.openSettings).toHaveBeenCalledWith('instructions')
  })

  it('/theme sets one of the three, opens Settings with none, and lists the three for anything else', async () => {
    await run('/theme Dark')
    expect(app.setTheme).toHaveBeenCalledWith('dark')
    await run('/theme')
    expect(app.openSettings).toHaveBeenCalledWith()
    await run('/theme blue')
    expect(screen.getByRole('status')).toHaveTextContent(`There's no theme "blue". Use system, light or dark.`)
    expect(app.setTheme).toHaveBeenCalledTimes(1)
    expect(box()).toHaveValue('/theme blue')
  })

  it('/reload restarts Pi and says so', async () => {
    await run('/reload')
    expect(actions.reload).toHaveBeenCalledWith('k', expect.any(Function))
    expect(notices()).toEqual(['Pi restarted'])
  })

  it('/reload keeps the attachments in the box for the restarted session', async () => {
    const note = { id: 1, kind: 'text' as const, name: 'notes.md', size: 5, text: 'notes' }
    act(() => usePiStore.setState({ sessions: {}, activeKey: undefined }))
    drafts.set('k', { text: '', attachments: [note] })
    show({ messages: [user('first question')] }) // remounts the composer with that draft
    actions.reload.mockImplementationOnce(async (_key, onKey) => {
      ;(onKey as (k: string) => void)('k2')
      return 'k2'
    })
    await run('/reload')
    expect(drafts.get('k2')).toEqual({ text: '', attachments: [note] })
  })

  it('/reload keeps what is typed while it waits', async () => {
    let started: () => void = () => {}
    actions.reload.mockImplementationOnce(
      (_key, onKey) => new Promise((r) => (started = () => ((onKey as (k: string) => void)('k3'), r('k3'))))
    )
    await run('/reload')
    await userEvent.type(box(), 'next thought')
    await act(async () => started())
    expect(drafts.get('k3')).toEqual({ text: 'next thought', attachments: [] })
  })

  it('/reload is refused with the inline note while another session is opening; nothing closes', async () => {
    act(() => usePiStore.setState({ opening: { cwd: 'C:/other' } }))
    await run('/reload')
    expect(screen.getByRole('status')).toHaveTextContent('Wait for the other session to open to run /reload')
    expect(box()).toHaveValue('/reload')
    expect(actions.reload).not.toHaveBeenCalled()
    act(() => usePiStore.setState({ opening: undefined }))
  })

  it('/help and /hotkeys list every app command (the slash list’s text) and every shortcut', async () => {
    for (const name of ['/help', '/hotkeys']) {
      await run(name)
      const dialog = screen.getByRole('dialog', { name: 'Commands and shortcuts' })
      const commands = within(dialog).getAllByRole('term')
      expect(commands.map((t) => t.textContent)).toEqual([...APP_COMMANDS.map((c) => `/${c.name}`), ...SHORTCUTS.map((s) => s.keys)])
      for (const c of APP_COMMANDS) expect(dialog).toHaveTextContent(c.description ?? '')
      await userEvent.keyboard('{Escape}')
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(box()).toHaveFocus()
    }
    expect(SHORTCUTS.map((s) => s.keys)).toEqual(expect.arrayContaining(['Enter', 'Shift+Enter', 'Alt+Enter', 'Esc', 'Ctrl+N', 'Ctrl+F', 'Ctrl+K', 'Ctrl+B', 'Ctrl+J', 'Ctrl+,', 'Ctrl+= / Ctrl+-', 'Ctrl+0']))
  })

  it('/quit quits at once when nothing runs', async () => {
    await run('/quit')
    expect(app.quit).toHaveBeenCalledTimes(1)
  })

  it('/exit with sessions running asks first: Cancel keeps the app, Quit quits', async () => {
    act(() =>
      usePiStore.setState((st) => ({
        sessions: { ...st.sessions, k2: { ...emptySession('k2', 'C:/b'), status: 'running' }, k3: { ...emptySession('k3', 'C:/c'), status: 'compacting' } }
      }))
    )
    await run('/exit')
    const confirm = screen.getByRole('alertdialog', { name: 'Quit OPM Desktop?' })
    expect(confirm).toHaveTextContent('Pi is still working in 2 sessions. Quit anyway?')
    expect(within(confirm).getByRole('button', { name: 'Cancel' })).toHaveFocus()
    await userEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }))
    expect(app.quit).not.toHaveBeenCalled()
    await run('/quit')
    await userEvent.click(screen.getByRole('button', { name: 'Quit' }))
    expect(app.quit).toHaveBeenCalledTimes(1)
  })
})

describe('notices', () => {
  it('fade after 5 s', () => {
    vi.useFakeTimers()
    try {
      act(() => useNotices.setState({ notices: [{ id: 1, message: 'Pi restarted' }] }))
      expect(screen.getByText('Pi restarted')).toBeInTheDocument()
      act(() => vi.advanceTimersByTime(5000))
      expect(screen.queryByText('Pi restarted')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('parseCommand', () => {
  it('splits /name from its trimmed argument', () => {
    expect(parseCommand('/compact  keep it short ')).toEqual({ name: 'compact', arg: 'keep it short' })
    expect(parseCommand('/tree')).toEqual({ name: 'tree', arg: '' })
    expect(parseCommand('hello /tree')).toBeUndefined()
  })
})
