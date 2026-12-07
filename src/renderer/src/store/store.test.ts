import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PiApi, PiEvent, SessionKey } from '../../../shared/ipc'
import { connectPi, usePiStore } from '.'

function fakeApi(): PiApi & { emit: (k: SessionKey, e: PiEvent) => void } {
  let onEvent: ((k: SessionKey, e: PiEvent) => void) | undefined
  return {
    open: vi.fn(async () => ({ key: 'k1' })),
    close: vi.fn(async () => {}),
    send: vi.fn(async (_k, cmd) =>
      cmd.type === 'get_state'
        ? { ok: true as const, data: { sessionName: 'n', thinkingLevel: 'low', isStreaming: false, isCompacting: false } }
        : cmd.type === 'get_messages'
          ? { ok: true as const, data: { messages: [{ role: 'user', content: 'old', timestamp: 1 }] } }
          : { ok: false as const, error: 'Agent is streaming' }
    ) as PiApi['send'],
    onEvent: (cb) => {
      onEvent = cb
      return () => (onEvent = undefined)
    },
    onExit: () => () => {},
    listSessions: async () => [],
    renameSession: async () => {},
    deleteSession: async () => {},
    pickFolder: async () => null,
    readFile: async () => ({ error: 'Not implemented yet' }),
    emit: (k, e) => onEvent?.(k, e)
  }
}

describe('store actions', () => {
  let pi: ReturnType<typeof fakeApi>
  beforeEach(() => {
    pi = fakeApi()
    vi.stubGlobal('window', { pi })
    usePiStore.setState({ sessions: {}, activeKey: undefined, error: undefined })
  })

  it('opens a session, refreshes state and loads messages when resuming', async () => {
    const key = await usePiStore.getState().openSession({ cwd: 'C:\\w', sessionFile: 'C:\\s.jsonl' })
    const s = usePiStore.getState().sessions[key!]
    expect(usePiStore.getState().activeKey).toBe('k1')
    expect(s).toMatchObject({ name: 'n', thinkingLevel: 'low', status: 'idle' })
    expect(s.messages).toHaveLength(1)
  })

  it('a failed send lands in state.error', async () => {
    await usePiStore.getState().openSession({ cwd: 'C:\\w' })
    await usePiStore.getState().prompt('k1', 'hi')
    expect(usePiStore.getState().sessions.k1.error).toBe('Agent is streaming')
  })

  it('a rejected send lands in state.error', async () => {
    await usePiStore.getState().openSession({ cwd: 'C:\\w' })
    vi.mocked(pi.send).mockRejectedValueOnce(new Error('ipc down'))
    await usePiStore.getState().abort('k1')
    expect(usePiStore.getState().sessions.k1.error).toBe('ipc down')
  })

  it('a process exit sets status exited with the stderr tail', async () => {
    await usePiStore.getState().openSession({ cwd: 'C:\\w' })
    usePiStore.getState().applyExit('k1', { code: 1, stderrTail: 'model not found' })
    expect(usePiStore.getState().sessions.k1).toMatchObject({ status: 'exited' })
    expect(usePiStore.getState().sessions.k1.error).toContain('model not found')
  })

  it('connectPi routes events through the reducer', async () => {
    await usePiStore.getState().openSession({ cwd: 'C:\\w' })
    const off = connectPi(pi)
    pi.emit('k1', { type: 'agent_start' })
    expect(usePiStore.getState().sessions.k1.status).toBe('running')
    off()
  })

  it('an open failure lands in the store error', async () => {
    vi.mocked(pi.open).mockRejectedValueOnce(new Error('Folder does not exist.'))
    expect(await usePiStore.getState().openSession({ cwd: 'nope' })).toBeUndefined()
    expect(usePiStore.getState().error).toBe('Folder does not exist.')
  })
})
