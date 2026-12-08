// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PiApi, PiEvent, RpcCommandInput } from '../../../../shared/ipc'
import { emptySession, usePiStore, type SessionState } from '../../store'
import { ExtensionUiCard, ExtensionUiHost, PermissionPicker } from '.'
import { usePending, usePendingApprovals } from './pending'

let emit: (key: string, event: PiEvent) => void
let pi: {
  send: ReturnType<typeof vi.fn<(key: string, cmd: RpcCommandInput) => Promise<unknown>>>
  respondExtensionUi: ReturnType<typeof vi.fn<(key: string, response: unknown) => Promise<void>>>
  onEvent: ReturnType<typeof vi.fn>
}

beforeEach(() => {
  localStorage.clear()
  pi = {
    send: vi.fn(async () => ({ ok: true, data: { disposition: 'handled' } })),
    respondExtensionUi: vi.fn(async () => {}),
    onEvent: vi.fn((cb: typeof emit) => {
      emit = cb
      return () => {}
    })
  }
  window.pi = pi as unknown as PiApi
  usePiStore.setState({ sessions: {}, activeKey: undefined })
  usePending.setState({ dialogs: {}, toasts: [] })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const session = (key: string, patch: Partial<SessionState> = {}): SessionState => ({ ...emptySession(key, 'C:\\p'), ...patch })
function openSessions(active: string, ...keys: string[]): void {
  usePiStore.setState({ sessions: Object.fromEntries(keys.map((k) => [k, session(k, { status: 'running' })])), activeKey: active })
}
const levelPrompts = (): [string, string][] =>
  pi.send.mock.calls
    .filter(([, c]) => c.type === 'prompt' && String(c.message).startsWith('/opm-permissions '))
    .map(([k, c]) => [k, String(c.message)])

const select = (id: string, extra: Record<string, unknown> = {}): PiEvent => ({
  type: 'extension_ui_request',
  id,
  method: 'select',
  title: 'Allow bash: rm -rf build',
  options: ['Allow once', 'Allow bash for this session', 'Deny'],
  ...extra
})

function App(): React.JSX.Element {
  return (
    <>
      <ExtensionUiHost />
      <ExtensionUiCard />
    </>
  )
}

describe('PermissionPicker', () => {
  it('shows the saved level, and choosing one saves it and sends the command to the active session', async () => {
    localStorage.setItem('opm.permissionLevel', 'auto-edit')
    openSessions('a', 'a', 'b')
    render(<PermissionPicker />)
    const button = screen.getByRole('button', { name: 'Permissions: Auto-accept edits' })
    await userEvent.click(button)
    const list = screen.getByRole('listbox', { name: 'Permission level' })
    expect(within(list).getAllByRole('option').map((o) => o.textContent)).toHaveLength(4)
    expect(screen.getByText(/not a sandbox/)).toBeInTheDocument()
    await userEvent.click(within(list).getByRole('option', { name: /Full access/ }))
    expect(localStorage.getItem('opm.permissionLevel')).toBe('full')
    expect(levelPrompts()).toEqual([['a', '/opm-permissions full']])
    expect(screen.getByRole('button', { name: 'Permissions: Full access' })).toHaveFocus()
  })

  it('is keyboard operable and Esc closes it without reaching the window', async () => {
    const onWindowEsc = vi.fn()
    const onKey = (e: KeyboardEvent): void => void (e.key === 'Escape' && onWindowEsc())
    window.addEventListener('keydown', onKey)
    openSessions('a', 'a')
    render(<PermissionPicker />)
    screen.getByRole('button', { name: 'Permissions: Ask' }).focus()
    await userEvent.keyboard('{ArrowDown}')
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(onWindowEsc).not.toHaveBeenCalled()
    await userEvent.keyboard('{ArrowDown}{ArrowUp}{ArrowUp}{Enter}')
    expect(localStorage.getItem('opm.permissionLevel')).toBe('read-only')
    window.removeEventListener('keydown', onKey)
  })

  it('shows an error when Pi refuses the level', async () => {
    pi.send.mockResolvedValueOnce({ ok: false, error: 'Pi has exited' })
    openSessions('a', 'a')
    render(<PermissionPicker />)
    await userEvent.click(screen.getByRole('button', { name: 'Permissions: Ask' }))
    await userEvent.click(screen.getByRole('option', { name: /Read only/ }))
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't set permissions to read-only: Pi has exited")
  })

  it('a newly opened session receives the saved level', async () => {
    localStorage.setItem('opm.permissionLevel', 'read-only')
    render(<App />)
    openSessions('a', 'a')
    await act(async () => usePiStore.setState((s) => ({ sessions: { ...s.sessions, b: session('b') } })))
    expect(levelPrompts()).toEqual([
      ['a', '/opm-permissions read-only'],
      ['b', '/opm-permissions read-only']
    ])
  })
})

describe('ExtensionUiHost and ExtensionUiCard', () => {
  it('a select renders a card with its options, focus moves to it, and the chosen value goes back', async () => {
    openSessions('a', 'a')
    render(<App />)
    act(() => emit('a', select('ui1')))
    const card = screen.getByRole('dialog', { name: 'Allow bash: rm -rf build' })
    const buttons = within(card).getAllByRole('button')
    expect(buttons.map((b) => b.textContent)).toEqual(['Allow once', 'Allow for session', 'Deny'])
    expect(buttons[0]).toHaveFocus()
    expect(buttons.map((b) => b.dataset.style)).toEqual(['primary', 'secondary', 'danger'])
    await userEvent.click(buttons[1])
    expect(pi.respondExtensionUi).toHaveBeenCalledWith('a', { id: 'ui1', value: 'Allow bash for this session' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('confirm, input and editor answer with the right field; requests queue one at a time', async () => {
    openSessions('a', 'a')
    render(<App />)
    act(() => {
      emit('a', { type: 'extension_ui_request', id: 'c', method: 'confirm', title: 'Clear?', message: 'All lost.' })
      emit('a', { type: 'extension_ui_request', id: 'i', method: 'input', title: 'Name', placeholder: 'type' })
      emit('a', { type: 'extension_ui_request', id: 'e', method: 'editor', title: 'Edit', prefill: 'one' })
    })
    expect(screen.getByText('All lost.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'No' }))
    expect(pi.respondExtensionUi).toHaveBeenLastCalledWith('a', { id: 'c', confirmed: false })
    const input = screen.getByRole('textbox', { name: 'Name' })
    expect(input).toHaveFocus()
    await userEvent.type(input, 'hello{Enter}')
    expect(pi.respondExtensionUi).toHaveBeenLastCalledWith('a', { id: 'i', value: 'hello' })
    const editor = screen.getByRole('textbox', { name: 'Edit' })
    await userEvent.type(editor, '{End}{Enter}two')
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }))
    expect(pi.respondExtensionUi).toHaveBeenLastCalledWith('a', { id: 'e', value: 'one\ntwo' })
  })

  it('Esc and Cancel answer cancelled: true, and Esc does not reach the window (no abort)', async () => {
    const onWindowEsc = vi.fn()
    const onKey = (e: KeyboardEvent): void => void (e.key === 'Escape' && onWindowEsc())
    window.addEventListener('keydown', onKey)
    openSessions('a', 'a')
    render(<App />)
    act(() => emit('a', select('s1')))
    await userEvent.keyboard('{Escape}')
    expect(pi.respondExtensionUi).toHaveBeenLastCalledWith('a', { id: 's1', cancelled: true })
    expect(onWindowEsc).not.toHaveBeenCalled()
    act(() => emit('a', { type: 'extension_ui_request', id: 'c1', method: 'confirm', title: 'Sure?', message: '' }))
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(pi.respondExtensionUi).toHaveBeenLastCalledWith('a', { id: 'c1', cancelled: true })
    window.removeEventListener('keydown', onKey)
  })

  it('a request for an inactive session waits until it is active, and counts as pending', async () => {
    openSessions('a', 'a', 'b')
    const counts: Record<string, number>[] = []
    function Count(): null {
      counts.push(usePendingApprovals())
      return null
    }
    render(
      <>
        <App />
        <Count />
      </>
    )
    act(() => emit('b', select('ui1')))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(counts.at(-1)).toEqual({ b: 1 })
    act(() => usePiStore.setState({ activeKey: 'b' }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('drops a session’s requests when its run settles, it exits or it closes', () => {
    openSessions('a', 'a', 'b', 'c')
    render(<App />)
    act(() => {
      for (const k of ['a', 'b', 'c']) emit(k, select(`${k}1`))
    })
    const store = usePiStore
    act(() => store.setState((s) => ({ sessions: { ...s.sessions, a: { ...s.sessions.a, status: 'idle' } } })))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    act(() => store.setState((s) => ({ sessions: { ...s.sessions, b: { ...s.sessions.b, status: 'exited' } } })))
    act(() => store.setState((s) => ({ sessions: { c: s.sessions.c } })))
    expect(usePending.getState().dialogs).toEqual({ c: [expect.objectContaining({ id: 'c1' })] })
    act(() => store.setState({ sessions: {} }))
    expect(usePending.getState().dialogs).toEqual({})
  })

  it('drops a request whose timeout passes', () => {
    vi.useFakeTimers()
    openSessions('a', 'a')
    render(<App />)
    act(() => emit('a', select('t', { timeout: 1000 })))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    act(() => vi.advanceTimersByTime(1000))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('notify shows a toast that fades after 5 s; errors stay until dismissed', async () => {
    vi.useFakeTimers()
    openSessions('a', 'a')
    render(<App />)
    act(() => {
      emit('a', { type: 'extension_ui_request', id: 'n1', method: 'notify', message: 'Saved', notifyType: 'info' })
      emit('a', { type: 'extension_ui_request', id: 'n2', method: 'notify', message: 'Broke', notifyType: 'error' })
      emit('a', { type: 'extension_ui_request', id: 's', method: 'setStatus', statusKey: 'x', statusText: 'y' })
    })
    expect(screen.getByRole('status')).toHaveTextContent('Saved')
    expect(screen.getByRole('alert')).toHaveTextContent('Broke')
    act(() => vi.advanceTimersByTime(5000))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Broke')
    vi.useRealTimers()
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
