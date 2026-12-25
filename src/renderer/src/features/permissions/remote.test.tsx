// @vitest-environment jsdom
// The phone's side of permissions and dialogs: main hears the level first, and a dialog answered there goes here.
import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PiApi, PiEvent, RpcCommandInput } from '../../../../shared/ipc'
import { emptySession, usePiStore } from '../../store'
import { ExtensionUiCard, ExtensionUiHost } from '.'
import { applyLevel, tellMain } from './level'
import { usePending, usePendingApprovals } from './pending'

let emit: (key: string, e: PiEvent) => void
let settled: (key: string, id: string) => void
let calls: string[]
let respond: ReturnType<typeof vi.fn<PiApi['respondExtensionUi']>>
let setRemoteLevel: ReturnType<typeof vi.fn<NonNullable<PiApi['setRemoteLevel']>>>

beforeEach(() => {
  localStorage.clear()
  calls = []
  respond = vi.fn(async () => {})
  setRemoteLevel = vi.fn(async (l) => void calls.push(`main ${l}`))
  window.pi = {
    send: async (key: string, c: RpcCommandInput) => (calls.push(`${key} ${String(c.message)}`), { ok: true, data: { disposition: 'handled' } }),
    respondExtensionUi: respond,
    setRemoteLevel,
    onEvent: (cb: typeof emit) => ((emit = cb), () => {}),
    onDialogSettled: (cb: typeof settled) => ((settled = cb), () => {})
  } as unknown as PiApi
  usePiStore.setState({ sessions: { a: { ...emptySession('a', '/p'), status: 'running' }, b: emptySession('b', '/p') }, activeKey: 'a' })
  usePending.setState({ dialogs: {}, toasts: [] })
})
afterEach(cleanup)

const ask = (id: string): PiEvent => ({ type: 'extension_ui_request', id, method: 'select', title: `Allow ${id}`, options: ['Allow once', 'Allow bash for this session', 'Deny'] })
function App(): React.JSX.Element {
  const waiting = usePendingApprovals()
  return (
    <div>
      <ExtensionUiHost />
      <div>
        <ExtensionUiCard />
        <textarea aria-label="Message" />
      </div>
      <output>{JSON.stringify(waiting)}</output>
    </div>
  )
}

it('tells main the saved level, and a change before any session gets it, without waiting for main', () => {
  localStorage.setItem('opm.permissionLevel', 'read-only')
  void tellMain()
  expect(calls).toEqual(['main read-only'])
  setRemoteLevel.mockImplementationOnce((l) => (calls.push(`main ${l}`), new Promise(() => {})))
  void applyLevel('full')
  // All in the same tick: main goes by the order of the calls.
  expect(calls.slice(1)).toEqual(['main full', 'a /opm-permissions full', 'b /opm-permissions full'])
})

it('says so when main refuses the level', async () => {
  setRemoteLevel.mockRejectedValueOnce(new Error("Error invoking remote method 'remote:level': Error: no"))
  expect(await applyLevel('full')).toBe("Couldn't set the phone's permissions to full: no")
})

it('a dialog answered on the phone goes, with its approval count; the next one, then the message box, gets the focus', () => {
  render(<App />)
  act(() => (emit('a', ask('one')), emit('a', ask('two'))))
  expect(screen.getByRole('status')).toHaveTextContent('{"a":2}')
  act(() => settled('a', 'one'))
  expect(screen.getByRole('dialog', { name: 'Allow two' })).toHaveFocus()
  expect(screen.getByRole('status')).toHaveTextContent('{"a":1}')
  act(() => settled('a', 'two'))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveFocus()
  expect(screen.getByRole('status')).toHaveTextContent('{}')
})

it('a dialog that goes while the focus is elsewhere leaves it there', () => {
  render(<><App /><button>other</button></>)
  act(() => emit('a', ask('one')))
  screen.getByRole('button', { name: 'other' }).focus()
  act(() => settled('a', 'one'))
  expect(screen.getByRole('button', { name: 'other' })).toHaveFocus()
})

it('a late answer here says "Already answered" quietly and the card goes', async () => {
  respond.mockRejectedValueOnce(new Error("Error invoking remote method 'pi:respond-extension-ui': Error: Already answered"))
  render(<App />)
  act(() => emit('a', ask('one')))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Deny' })).not.toHaveAttribute('aria-disabled'))
  await userEvent.click(screen.getByRole('button', { name: 'Deny' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByText('Already answered').closest('[role=status]')).not.toBeNull()
})
