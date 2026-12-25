// What a phone does (remote control), as main tells the window through onRemoteOpened and onRemoteModel.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExitInfo, PiApi, PiEvent, RemoteOpenedSession, RpcCommandInput } from '../../../shared/ipc'
import { connectPi, isEmpty, usePiStore } from '.'

let opened: (s: RemoteOpenedSession) => void
let picked: (key: string, model: unknown) => void
let event: (key: string, e: PiEvent) => void
let exit: (key: string, i: ExitInfo) => void
let open: ReturnType<typeof vi.fn<PiApi['open']>>
const model = { provider: 'lab', id: 'phone-model', input: ['text'], contextWindow: 9000 }
let state: Record<string, unknown>

beforeEach(() => {
  state = { sessionFile: '/p.jsonl', isStreaming: false }
  open = vi.fn(async () => ({ key: 'w' }))
  const pi = {
    open,
    close: vi.fn(async () => {}),
    send: vi.fn(async (_k: string, c: RpcCommandInput) =>
      c.type === 'get_messages' ? { ok: true, data: { messages: [{ role: 'user', content: 'from disk', timestamp: 1 }] } } : { ok: true, data: state }
    ),
    onEvent: (cb: typeof event) => ((event = cb), () => {}),
    onExit: (cb: typeof exit) => ((exit = cb), () => {}),
    onRemoteOpened: (cb: typeof opened) => ((opened = cb), () => {}),
    onRemoteModel: (cb: typeof picked) => ((picked = cb), () => {})
  }
  vi.stubGlobal('window', { pi })
  usePiStore.setState({ sessions: {}, activeKey: undefined, error: undefined, opening: undefined, composerFocus: 0, launched: false })
  connectPi(pi as unknown as PiApi)
})
const st = (): ReturnType<typeof usePiStore.getState> => usePiStore.getState()

describe('a session the phone opens', () => {
  it('appears with its messages, and takes neither the active session nor the focus', async () => {
    await st().openSession({ cwd: '/w', sessionFile: '/w.jsonl' })
    const focus = st().composerFocus
    opened({ key: 'p', cwd: '/w', sessionFile: '/p.jsonl' })
    await vi.waitFor(() => expect(st().sessions.p?.messages).toHaveLength(1))
    expect(st().activeKey).toBe('w')
    expect(st().composerFocus).toBe(focus)
    event('p', { type: 'agent_start' })
    expect(st().sessions.p.status).toBe('running')
  })

  it('is never closed as an unused one', async () => {
    opened({ key: 'p', cwd: '/w' })
    st().setActive('p')
    expect(isEmpty({ ...st().sessions.p, messages: [] })).toBe(false)
  })

  it('told twice, or opened here too, stays one session with what it holds', async () => {
    opened({ key: 'p', cwd: '/w', sessionFile: '/p.jsonl' })
    await vi.waitFor(() => expect(st().sessions.p.messages).toHaveLength(1))
    event('p', { type: 'agent_start' })
    opened({ key: 'p', cwd: '/w', sessionFile: '/p.jsonl' })
    open.mockResolvedValueOnce({ key: 'p' })
    expect(await st().openSession({ cwd: '/w', sessionFile: '/p.jsonl' })).toBe('p')
    expect(Object.keys(st().sessions)).toEqual(['p'])
    expect(st().sessions.p).toMatchObject({ status: 'running', messages: [{ content: 'from disk' }] })
    expect(st().activeKey).toBe('p')
    expect(st().opening).toBeUndefined()
  })

  it("doesn't stand in for the window's own session at launch", async () => {
    opened({ key: 'p', cwd: '/w' })
    await st().startAtLaunch('/w')
    expect(open).toHaveBeenCalledWith({ cwd: '/w' })
    expect(st().activeKey).toBe('w')
  })

  it('goes when it ends cleanly unseen; a crash, or one on screen, stays with its reason', async () => {
    for (const key of ['a', 'b', 'c']) opened({ key, cwd: '/w' })
    st().setActive('c')
    exit('a', { code: 0, stderrTail: '' })
    exit('b', { code: 1, stderrTail: 'boom' })
    exit('c', { code: 0, stderrTail: '' })
    expect(Object.keys(st().sessions)).toEqual(['b', 'c'])
    expect(st().sessions.b.error).toContain('boom')
  })
})

describe('a model the phone picks', () => {
  it('shows in the session, with what Pi says of it', async () => {
    opened({ key: 'p', cwd: '/w' })
    state = { ...state, model, thinkingLevel: 'off' }
    picked('p', model)
    expect(st().sessions.p.model).toEqual({ provider: 'lab', id: 'phone-model', input: ['text'] })
    await vi.waitFor(() => expect(st().sessions.p.usage?.contextWindow).toBe(9000))
    picked('p', null)
    picked('gone', model)
    expect(st().sessions.p.model?.id).toBe('phone-model')
    expect(st().sessions.gone).toBeUndefined()
  })
})
