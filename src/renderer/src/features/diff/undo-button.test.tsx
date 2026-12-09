// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssistantMessage, PiApi } from '../../../../shared/ipc'
import { emptySession, usePiStore, type SessionState, type ToolRun, type UiMessage } from '../../store'
import { DiffPane } from '.'

const send = vi.fn<PiApi['send']>()

const assistant = (calls: { id: string; name: string }[]): AssistantMessage => ({
  role: 'assistant',
  content: calls.map((c) => ({ type: 'toolCall', id: c.id, name: c.name, arguments: { path: 'a.ts' } })),
  api: 'fake',
  provider: 'fake',
  model: 'm',
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  stopReason: 'toolUse',
  timestamp: 1
})
const user = (text: string): UiMessage => ({ role: 'user', content: text, timestamp: 1 })
const tool = (id: string, toolName: string, isError = false): ToolRun => ({
  toolCallId: id,
  toolName,
  args: { path: 'a.ts' },
  result: { content: [] },
  isError,
  state: isError ? 'error' : 'done'
})

function setSession(messages: UiMessage[], tools: ToolRun[], status: SessionState['status'] = 'idle'): void {
  const s: SessionState = { ...emptySession('k1', 'C:\\work'), status, messages, tools: Object.fromEntries(tools.map((t) => [t.toolCallId, t])) }
  usePiStore.setState({ sessions: { k1: s }, activeKey: 'k1' })
}
const button = (): HTMLElement | null => screen.queryByRole('button', { name: 'Undo last run' })

beforeEach(() => {
  send.mockReset()
  send.mockResolvedValue({ ok: true, data: undefined })
  ;(window as unknown as { pi: Partial<PiApi> }).pi = { send: send as unknown as PiApi['send'], readFile: vi.fn() }
})
afterEach(cleanup)

describe('Undo last run', () => {
  it('shows when idle after a run with a successful edit, and sends exactly the /opm-undo prompt', async () => {
    setSession([user('fix it'), assistant([{ id: 'e1', name: 'edit' }])], [tool('e1', 'edit')])
    render(<DiffPane />)
    await act(async () => void fireEvent.click(button()!))
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith('k1', { type: 'prompt', message: '/opm-undo' })
  })

  it('shows for a successful write, also beside an open diff', () => {
    setSession([user('x'), assistant([{ id: 'w1', name: 'write' }])], [tool('w1', 'write')])
    usePiStore.setState((s) => ({ sessions: { k1: { ...s.sessions.k1, diffTarget: 'w1' } } }))
    render(<DiffPane />)
    expect(button()).toBeInTheDocument()
  })

  it('is hidden while running, after only failed or non-file tools, and when the edit was in an earlier run', () => {
    const edited = [user('x'), assistant([{ id: 'e1', name: 'edit' }])]
    setSession(edited, [tool('e1', 'edit')], 'running')
    const { rerender } = render(<DiffPane />)
    expect(button()).toBeNull()

    setSession([user('x'), assistant([{ id: 'e1', name: 'edit' }, { id: 'b1', name: 'bash' }])], [tool('e1', 'edit', true), tool('b1', 'bash')])
    rerender(<DiffPane />)
    expect(button()).toBeNull()

    setSession([...edited, user('now just answer'), assistant([{ id: 'r1', name: 'read' }])], [tool('e1', 'edit'), tool('r1', 'read')])
    rerender(<DiffPane />)
    expect(button()).toBeNull()
  })

  it('is hidden once the undo message follows the run', () => {
    const undone: UiMessage = { role: 'custom', customType: 'opm-undo', content: 'The user undid the last run.', display: true, timestamp: 2 }
    setSession([user('x'), assistant([{ id: 'e1', name: 'edit' }]), undone], [tool('e1', 'edit')])
    render(<DiffPane />)
    expect(button()).toBeNull()
  })

  it('shows the error when the prompt is refused', async () => {
    send.mockResolvedValue({ ok: false, error: 'Pi is not running' })
    setSession([user('x'), assistant([{ id: 'e1', name: 'edit' }])], [tool('e1', 'edit')])
    render(<DiffPane />)
    await act(async () => void fireEvent.click(button()!))
    expect(screen.getByRole('alert')).toHaveTextContent('Pi is not running')
  })
})
