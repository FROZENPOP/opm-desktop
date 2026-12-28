// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PiApi } from '../../../../shared/ipc'
import { emptySession, usePiStore, type SessionState } from '../../store'
import { Conversation } from '.'
import { drafts } from './drafts'
import { filterCommands, type PiCommand } from './commands'
import { APP_COMMANDS } from './builtins'

/** The app's commands the list shows for a query, in order; they come before Pi's. */
const appNames = (q: string): string[] => filterCommands([...APP_COMMANDS], q).map((c) => `/${c.name}`)

const COMMANDS: PiCommand[] = [
  { name: 'permissions', description: 'Set the permission level', source: 'extension' },
  { name: 'opm-permissions', description: 'Set the permission level', source: 'extension' },
  { name: 'undo', description: 'Put back the files the last run changed', source: 'extension' },
  { name: 'opm-undo', description: 'Put back the files the last run changed', source: 'extension' },
  { name: 'fix-tests', description: 'Fix failing tests', source: 'prompt' },
  { name: 'skill:review', description: 'Review a diff', source: 'skill' }
]

const actions = {
  prompt: vi.fn(async (..._a: unknown[]): Promise<boolean> => true),
  steer: vi.fn(async (..._a: unknown[]): Promise<boolean> => true),
  followUp: vi.fn(async (..._a: unknown[]): Promise<boolean> => true),
  abort: vi.fn(async (..._a: unknown[]): Promise<never[]> => [])
}
const send = vi.fn(async (..._a: unknown[]): Promise<unknown> => ({ ok: true, data: { commands: COMMANDS } }))
const setPermissionLevel = vi.fn(
  (level: string): false | Promise<string | undefined> =>
    ['read-only', 'ask', 'auto-edit', 'full'].includes(level) && Promise.resolve(undefined)
)

function show(patch: Partial<SessionState> = {}): void {
  act(() => usePiStore.setState({ sessions: { k: { ...emptySession('k', 'C:\\work'), ...patch } }, activeKey: 'k', error: undefined }))
}
const box = (): HTMLTextAreaElement => screen.getByRole('combobox', { name: 'Message' })
const list = (): HTMLElement => screen.getByRole('listbox', { name: 'Commands' })
const nameOf = (o: Element | null): string | null => o?.firstElementChild?.textContent ?? null
const names = (): string[] => within(list()).getAllByRole('option').map((o) => nameOf(o) ?? '')
const highlighted = (): string | null => {
  const id = box().getAttribute('aria-activedescendant')
  return id ? nameOf(document.getElementById(id)) : null
}

beforeEach(() => {
  Object.values(actions).forEach((f) => f.mockClear())
  send.mockClear()
  setPermissionLevel.mockClear()
  drafts.clear()
  vi.stubGlobal('window', Object.assign(window, { pi: { send } as unknown as PiApi }))
  Element.prototype.scrollIntoView = (): void => {}
  usePiStore.setState({ ...actions, sessions: {}, activeKey: undefined, error: undefined })
  render(<Conversation controls={null} setPermissionLevel={setPermissionLevel} />)
  show()
})
afterEach(cleanup)

describe('filterCommands', () => {
  it('prefix matches before contains matches, each alphabetical, case-insensitive, without opm- names', () => {
    const cmds: PiCommand[] = [
      { name: 'zeta-re', source: 'prompt' },
      { name: 'review', source: 'prompt' },
      { name: 'Refresh', source: 'prompt' },
      { name: 'opm-reset', source: 'extension' },
      { name: 'skill:re', source: 'skill' }
    ]
    expect(filterCommands(cmds, 'RE').map((c) => c.name)).toEqual(['Refresh', 'review', 'skill:re', 'zeta-re'])
    expect(filterCommands(cmds, '').map((c) => c.name)).toEqual(['Refresh', 'review', 'skill:re', 'zeta-re'])
  })
})

describe('the slash list', () => {
  it("/ at the start opens the session's commands minus opm- names; no match or a space closes it", async () => {
    await userEvent.type(box(), '/')
    expect(await screen.findByRole('option', { name: /\/permissions/ })).toBeInTheDocument()
    expect(names()).toEqual([...appNames(''), '/fix-tests', '/permissions', '/skill:review', '/undo'])
    expect(box()).toHaveAttribute('aria-expanded', 'true')
    expect(box()).toHaveAttribute('aria-controls', list().id)
    expect(send).toHaveBeenCalledWith('k', { type: 'get_commands' })

    await userEvent.type(box(), 'S')
    expect(names()).toEqual([...appNames('s'), '/skill:review', '/fix-tests', '/permissions']) // starts with s, then contains s
    await userEvent.type(box(), 'zz')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(box()).toHaveAttribute('aria-expanded', 'false')

    await userEvent.clear(box())
    await userEvent.type(box(), '/undo ')
    expect(screen.queryByRole('listbox')).toBeNull()
    await userEvent.clear(box())
    await userEvent.type(box(), 'a /')
    expect(screen.queryByRole('listbox')).toBeNull() // only at the start
    expect(send).toHaveBeenCalledTimes(1) // cached for the session
  })

  it('says so in one row while loading and when the fetch fails, and asks again next time', async () => {
    send.mockResolvedValueOnce({ ok: false, error: 'Pi is not running' })
    await userEvent.type(box(), '/')
    expect(await within(list()).findByText("Couldn't load commands: Pi is not running")).toBeInTheDocument()
    await userEvent.clear(box())
    await userEvent.type(box(), '/')
    expect(await screen.findByRole('option', { name: /\/undo/ })).toBeInTheDocument()
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('an exited Pi drops the cache, so a restarted one is asked again', async () => {
    await userEvent.type(box(), '/')
    await screen.findByRole('option', { name: /\/undo/ })
    show({ status: 'exited' })
    show({ status: 'idle' })
    await userEvent.clear(box())
    await userEvent.type(box(), '/')
    await screen.findByRole('option', { name: /\/undo/ })
    expect(send).toHaveBeenCalledTimes(2)
  })
})

describe('keys and mouse', () => {
  it('arrows move and wrap; Tab and Enter insert /name without sending; Escape closes and keeps the text', async () => {
    await userEvent.type(box(), '/')
    await screen.findByRole('option', { name: /\/undo/ })
    const [first, second] = appNames('')
    expect(highlighted()).toBe(first)
    await userEvent.keyboard('{ArrowUp}')
    expect(highlighted()).toBe('/undo')
    await userEvent.keyboard('{ArrowDown}')
    expect(highlighted()).toBe(first)
    await userEvent.keyboard('{ArrowDown}')
    expect(highlighted()).toBe(second)
    expect(screen.getByRole('option', { name: new RegExp(`^${second}`) })).toHaveAttribute('aria-selected', 'true')

    await userEvent.keyboard('{Tab}')
    expect(box()).toHaveValue(`${second} `)
    expect(box()).toHaveFocus()
    expect(screen.queryByRole('listbox')).toBeNull()

    await userEvent.clear(box())
    await userEvent.type(box(), '/sk{Enter}')
    expect(box()).toHaveValue('/skill:review ')
    expect(actions.prompt).not.toHaveBeenCalled()

    await userEvent.clear(box())
    await userEvent.type(box(), '/u')
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(box()).toHaveValue('/u')
    await userEvent.type(box(), 'n')
    expect(names()[0]).toBe('/undo') // typing again reopens it

    // After Escape and a send, the same text typed again opens the list.
    await userEvent.keyboard('{Escape}{Enter}')
    expect(actions.prompt).toHaveBeenCalledWith('k', '/un', [])
    await userEvent.type(box(), '/un')
    expect(names()[0]).toBe('/undo')
  })

  it("Escape closing the list doesn't stop a run", async () => {
    show({ status: 'running' })
    await userEvent.type(box(), '/')
    await screen.findByRole('option', { name: /\/undo/ })
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(actions.abort).not.toHaveBeenCalled()
  })

  it('hover highlights and click inserts', async () => {
    await userEvent.type(box(), '/')
    const undo = await screen.findByRole('option', { name: /\/undo/ })
    fireEvent.mouseMove(undo)
    expect(highlighted()).toBe('/undo')
    await userEvent.click(undo)
    expect(box()).toHaveValue('/undo ')
    expect(actions.prompt).not.toHaveBeenCalled()
  })

  it('keys during IME composition are left to the IME', async () => {
    await userEvent.type(box(), '/')
    await screen.findByRole('option', { name: /\/undo/ })
    fireEvent.keyDown(box(), { key: 'ArrowDown', isComposing: true })
    expect(highlighted()).toBe(appNames('')[0])
    fireEvent.keyDown(box(), { key: 'Enter', isComposing: true })
    expect(box()).toHaveValue('/')
    fireEvent.keyDown(box(), { key: 'Escape', isComposing: true })
    expect(screen.getByRole('listbox')).toBeInTheDocument()
  })
})

describe('sending', () => {
  it('/permissions <valid level> goes through the setter, not to Pi; an invalid level is sent as typed', async () => {
    await userEvent.type(box(), '/permissions full ')
    await userEvent.keyboard('{Enter}')
    expect(setPermissionLevel).toHaveBeenCalledWith('full')
    expect(actions.prompt).not.toHaveBeenCalled()
    expect(box()).toHaveValue('')

    await userEvent.type(box(), '/permissions yolo{Enter}')
    expect(setPermissionLevel).toHaveBeenLastCalledWith('yolo')
    expect(actions.prompt).toHaveBeenCalledWith('k', '/permissions yolo', [])
  })

  it('during a run an extension command shows a note and is not sent; a prompt template steers', async () => {
    show({ status: 'running' })
    await userEvent.type(box(), '/')
    await screen.findByRole('option', { name: /\/undo/ })
    await userEvent.type(box(), 'undo {Enter}')
    expect(screen.getByRole('status')).toHaveTextContent('Wait for the run to finish to run /undo')
    expect(actions.steer).not.toHaveBeenCalled()
    expect(actions.prompt).not.toHaveBeenCalled()
    expect(box()).toHaveValue('/undo ')

    await userEvent.clear(box())
    expect(screen.queryByRole('status')).toBeNull()
    await userEvent.type(box(), '/fix-tests {Enter}')
    expect(actions.steer).toHaveBeenCalledWith('k', '/fix-tests', [], { text: '/fix-tests', attachments: [] })
  })

  it('a refused /permissions level shows the error under the box (the chip may not be on screen)', async () => {
    setPermissionLevel.mockReturnValueOnce(Promise.resolve("Couldn't set permissions to full: Pi has exited"))
    await userEvent.type(box(), '/permissions full{Enter}')
    expect(await screen.findByRole('status')).toHaveTextContent("Couldn't set permissions to full: Pi has exited")
    expect(actions.prompt).not.toHaveBeenCalled()
  })

  it("during a run, a pasted or restored extension command is checked against Pi's list though the list never opened", async () => {
    show({ status: 'running' })
    await userEvent.click(box())
    await userEvent.paste('/undo ') // the trailing space: the slash list never opens
    expect(screen.queryByRole('listbox')).toBeNull()
    await userEvent.keyboard('{Enter}')
    expect(await screen.findByRole('status')).toHaveTextContent('Wait for the run to finish to run /undo')
    expect(actions.steer).not.toHaveBeenCalled()

    // A draft restored when the composer mounts for the session again.
    cleanup()
    drafts.set('k', { text: '/undo ', attachments: [] })
    render(<Conversation controls={null} setPermissionLevel={setPermissionLevel} />)
    await userEvent.click(box())
    await userEvent.keyboard('{Enter}')
    expect(await screen.findByRole('status')).toHaveTextContent('Wait for the run to finish to run /undo')
    expect(actions.steer).not.toHaveBeenCalled()
  })

  it('Escape before Pi lists its commands still gets the note', async () => {
    let answer: (v: unknown) => void = () => {}
    send.mockImplementationOnce(() => new Promise((r) => (answer = r)))
    show({ status: 'running' })
    await userEvent.type(box(), '/undo')
    await userEvent.keyboard('{Escape}')
    await userEvent.keyboard('{Enter}')
    await act(async () => answer({ ok: true, data: { commands: COMMANDS } }))
    expect(await screen.findByRole('status')).toHaveTextContent('Wait for the run to finish to run /undo')
    expect(actions.steer).not.toHaveBeenCalled()
  })

  it('Alt+Enter with the list open queues a follow-up (same run rule), not an insert', async () => {
    show({ status: 'running' })
    await userEvent.type(box(), '/fix-tests')
    await screen.findByRole('option', { name: /\/fix-tests/ })
    await userEvent.keyboard('{Alt>}{Enter}{/Alt}')
    expect(actions.followUp).toHaveBeenCalledWith('k', '/fix-tests', [], { text: '/fix-tests', attachments: [] })
    expect(screen.queryByRole('listbox')).toBeNull()

    await userEvent.type(box(), '/undo')
    await screen.findByRole('option', { name: /\/undo/ })
    await userEvent.keyboard('{Alt>}{Enter}{/Alt}')
    expect(await screen.findByRole('status')).toHaveTextContent('Wait for the run to finish to run /undo')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(actions.followUp).toHaveBeenCalledTimes(1)
  })
})

describe('the cache', () => {
  it("a closed session's list is dropped, so the same key is asked again", async () => {
    await userEvent.type(box(), '/')
    await screen.findByRole('option', { name: /\/undo/ })
    act(() => usePiStore.setState({ sessions: {}, activeKey: undefined }))
    show()
    await userEvent.type(box(), '/')
    await screen.findByRole('option', { name: /\/undo/ })
    expect(send).toHaveBeenCalledTimes(2)
  })
})
