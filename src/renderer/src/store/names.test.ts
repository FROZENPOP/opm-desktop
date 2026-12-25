// The name a session shows is the newest one, in whichever order the answers arrive.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PiApi, PiEvent, RpcCommandInput, RpcResult, SessionSummary } from '../../../shared/ipc'
import { connectPi, emptySession, usePiStore } from '.'

interface Asked {
  what: string
  answer: (r: unknown) => void
  refuse: (e: Error) => void
}
const FILE = 'C:\\s\\--w--\\1.jsonl'
/** What the window asked and main hasn't answered yet, by type and name. */
let asked: Asked[]
let event: (key: string, e: PiEvent) => void
let listed: string | undefined
let send: ReturnType<typeof vi.fn>
let renameSession: ReturnType<typeof vi.fn>
const st = (): ReturnType<typeof usePiStore.getState> => usePiStore.getState()
const shown = (): string | undefined => st().sessions.k?.name

const wait = <T>(what: string): Promise<T> => new Promise((answer, refuse) => asked.push({ what, answer: answer as Asked['answer'], refuse }))
const settle = async (what: string, how: (a: Asked) => void): Promise<void> => {
  const i = asked.findIndex((a) => a.what === what)
  how(asked.splice(i, 1)[0])
  await new Promise((r) => setTimeout(r))
}
const answer = (what: string, r: RpcResult<unknown> = { ok: true, data: undefined }): Promise<void> => settle(what, (a) => a.answer(r))
const state = (sessionName?: string): RpcResult<unknown> => ({ ok: true, data: { sessionName, sessionFile: FILE, isStreaming: false } })
/** Pi says this of every new name, whoever set it, and before it answers the rename. */
const named = (name?: string): void => event('k', { type: 'session_info_changed', name } as PiEvent)

beforeEach(() => {
  asked = []
  listed = undefined
  send = vi.fn((_k: string, c: RpcCommandInput) => wait(c.type))
  renameSession = vi.fn((_f: string, name: string) => wait(`rename ${name}`))
  const pi = {
    send,
    renameSession,
    listSessions: async () => ({ sessions: [{ file: 'c:/s/--w--/1.jsonl', id: '1', cwd: 'C:\\w', name: listed, updatedAt: 0 } as SessionSummary], unreadable: 0 }),
    onEvent: (cb: typeof event) => ((event = cb), () => {}),
    onExit: () => () => {}
  }
  vi.stubGlobal('window', { pi })
  usePiStore.setState({ sessions: { k: { ...emptySession('k', 'C:\\w', FILE), name: 'Old' } }, activeKey: 'k' })
  connectPi(pi as unknown as PiApi)
})

describe('an open session', () => {
  it.each([
    ['last', ['rename B', 'rename A']],
    ['first', ['rename A', 'rename B']]
  ])('two renames, the older one answered %s: the newer name stays', async (_, order) => {
    const both = [st().renameSession('k', 'A'), st().renameSession('k', 'B')]
    named('A')
    named('B')
    for (const what of order) {
      await answer(what)
      expect(shown()).toBe('B')
    }
    expect(await Promise.all(both)).toEqual([{ ok: true, data: undefined }, { ok: true, data: undefined }])
  })

  it('a newer rename that Pi refuses changes nothing', async () => {
    void st().renameSession('k', 'A')
    const b = st().renameSession('k', 'B')
    named('A')
    await settle('rename B', (a) => a.refuse(new Error("Error invoking remote method 'sessions:rename': Error: No.")))
    expect(shown()).toBe('A')
    await answer('rename A')
    expect(shown()).toBe('A')
    expect(await b).toEqual({ ok: false, error: 'No.' })
  })

  it("the window's late answer doesn't replace a name the phone set meanwhile", async () => {
    void st().renameSession('k', 'A')
    named('A')
    named('Phone')
    await answer('rename A')
    expect(shown()).toBe('Phone')
  })

  it('goes through main, which looks where Pi is; a session with no file yet goes to its Pi', async () => {
    void st().renameSession('k', 'A')
    expect(renameSession).toHaveBeenCalledWith(FILE, 'A')
    expect(send).not.toHaveBeenCalled()
    usePiStore.setState((s) => ({ sessions: { k: { ...s.sessions.k, sessionFile: undefined } } }))
    void st().renameSession('k', 'B')
    expect(renameSession).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith('k', { type: 'set_session_name', name: 'B' })
  })

  it('whose Pi had gone on elsewhere is renamed in its file: no Pi says so, and the name shows', async () => {
    void st().renameSession('k', 'A')
    await answer('rename A')
    expect(shown()).toBe('A')
  })

  it('a state Pi gave before a rename, arriving after it, leaves the new name', async () => {
    void st().refreshState('k')
    named('B')
    await answer('get_state', state('Old'))
    expect(shown()).toBe('B')
    void st().refreshState('k')
    await answer('get_state', state('B, says Pi'))
    expect(shown()).toBe('B, says Pi')
  })

  it.each([
    ['last', [1, 0]],
    ['first', [0, 0]]
  ])('of two states, the one asked for later counts, the older one arriving %s (a fork tells no name)', async (_, order) => {
    void st().refreshState('k')
    void st().refreshState('k')
    const states = asked.splice(0)
    const say = ['Before the fork', 'After the fork']
    for (const i of order) {
      states.splice(i, 1)[0].answer(state(say.splice(i, 1)[0]))
      await new Promise((r) => setTimeout(r))
    }
    expect(shown()).toBe('After the fork')
  })
})

describe('an exited session, renamed in its file', () => {
  beforeEach(() => usePiStore.setState((s) => ({ sessions: { k: { ...s.sessions.k, status: 'exited' } } })))

  it.each([
    ['last', ['rename B', 'rename A']],
    ['first', ['rename A', 'rename B']]
  ])('two renames, the older one answered %s: the newer name stays', async (_, order) => {
    listed = 'B'
    void st().renameSession('k', 'A')
    void st().renameSession('k', 'B')
    for (const what of order) await answer(what)
    expect(shown()).toBe('B')
  })

  it.each([
    ['last', ['rename B', 'rename A']],
    ['first', ['rename A', 'rename B']]
  ])('the newer rename fails, the older one answered %s: the older name shows', async (_, order) => {
    void st().renameSession('k', 'A')
    const b = st().renameSession('k', 'B')
    for (const what of order) await settle(what, (a) => (what === 'rename B' ? a.refuse(new Error('disk full')) : a.answer(undefined)))
    expect(shown()).toBe('A')
    expect(await b).toEqual({ ok: false, error: 'disk full' })
  })

  it.each(['Phone', 'A'])('the phone renames it meanwhile: the name the file ended up with shows (%s)', async (last) => {
    listed = last
    void st().renameSession('k', 'A')
    st().adoptName('k', 'Phone')
    expect(shown()).toBe('Phone')
    await answer('rename A')
    expect(shown()).toBe(last)
  })

  it('a state asked for before Pi exited leaves the new name', async () => {
    usePiStore.setState((s) => ({ sessions: { k: { ...s.sessions.k, status: 'idle' } } }))
    void st().refreshState('k')
    usePiStore.setState((s) => ({ sessions: { k: { ...s.sessions.k, status: 'exited' } } }))
    void st().renameSession('k', 'B')
    await answer('rename B')
    await answer('get_state', state('Old'))
    expect(shown()).toBe('B')
  })
})
