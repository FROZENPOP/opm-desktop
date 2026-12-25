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

  it("main's news that the file has no name after all takes the name away", () => {
    named('A')
    st().adoptName('k', '')
    expect(st().sessions.k.name).toBeUndefined()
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

describe('a session whose Pi goes on in another conversation', () => {
  const other = (sessionName: string): RpcResult<unknown> => ({ ok: true, data: { sessionName, sessionFile: 'C:\\s\\2.jsonl', isStreaming: false } })

  it.each([
    ['last', ['get_state', 'rename A']],
    ['first', ['rename A', 'get_state']]
  ])("the first one's rename, answered %s, never names the second", async (_, order) => {
    void st().refreshState('k')
    void st().renameSession('k', 'A')
    for (const what of order) await answer(what, what === 'get_state' ? other('Two') : undefined)
    expect(st().sessions.k).toMatchObject({ sessionFile: 'C:\\s\\2.jsonl', name: 'Two' })
  })

  it('a state asked for earlier, arriving later, does not bring the first one back', async () => {
    void st().refreshState('k')
    void st().refreshState('k')
    const [older, newer] = asked.splice(0)
    newer.answer(other('Two'))
    await new Promise((r) => setTimeout(r))
    older.answer(state('Old'))
    await new Promise((r) => setTimeout(r))
    expect(st().sessions.k).toMatchObject({ sessionFile: 'C:\\s\\2.jsonl', name: 'Two', switches: 1 })
  })

  it("main's news of it counts over a state on its way, and the permission level is set again before any message", async () => {
    void st().refreshState('k')
    st().wentOn('k', 'C:\\s\\2.jsonl')
    await answer('get_state', state('Old'))
    expect(st().sessions.k).toMatchObject({ sessionFile: 'C:\\s\\2.jsonl', switches: 1 })
    void st().steer('k', 'hello')
    await new Promise((r) => setTimeout(r))
    expect(asked.map((a) => a.what)).not.toContain('steer')
    await answer('prompt', { ok: true, data: { disposition: 'handled' } })
    expect(send.mock.calls.flatMap(([, c]) => (c as RpcCommandInput).message ?? [])).toEqual([expect.stringMatching(/^\/opm-permissions /), 'hello'])
  })

  it('a move to another folder the model asked for in the first one is not done to the second', async () => {
    const moveSession = vi.fn()
    Object.assign(window.pi, { moveSession, close: async () => {}, open: async () => ({ key: 'k2' }) })
    event('k', { type: 'tool_execution_end', toolCallId: 't', toolName: 'move_session', isError: false, result: { details: { moveTo: 'C:\\x' } } } as unknown as PiEvent)
    st().wentOn('k', 'C:\\s\\2.jsonl')
    event('k', { type: 'agent_settled' } as PiEvent)
    await new Promise((r) => setTimeout(r, 10))
    expect(moveSession).not.toHaveBeenCalled()
  })

  it('its messages are loaded, and the ones asked for before are not shown over them', async () => {
    void st().refreshState('k', true)
    await answer('get_state', state('Old'))
    st().wentOn('k', 'C:\\s\\2.jsonl')
    expect(st().sessions.k.messages).toEqual([])
    await answer('get_state', other('Two'))
    const said = (content: string): RpcResult<unknown> => ({ ok: true, data: { messages: [{ role: 'user', content, timestamp: 1 }] } })
    await answer('get_messages', said('one'))
    expect(st().sessions.k.messages).toEqual([])
    await answer('get_messages', said('two'))
    expect(st().sessions.k.messages).toMatchObject([{ content: 'two' }])
  })

  it('/reload before its messages came opens it again, not a new session', async () => {
    const open = vi.fn(async () => ({ key: 'k2' }))
    Object.assign(window.pi, { open, close: async () => {} })
    st().wentOn('k', 'C:\\s\\2.jsonl')
    void st().reload('k')
    await vi.waitFor(() => expect(open).toHaveBeenCalledWith({ cwd: 'C:\\w', sessionFile: 'C:\\s\\2.jsonl' }))
  })

  it.each(['clone', 'fork'] as const)('renamed right after a %s: the new one gets the name, once the window shows it', async (what) => {
    renameSession.mockImplementation(async () => {})
    void (what === 'clone' ? st().clone('k') : st().fork('k', 'e'))
    const renamed = st().renameSession('k', 'Mine')
    await answer(what, { ok: true, data: { cancelled: false } })
    if (asked[0].what === 'prompt') await answer('prompt') // the permission level
    expect(renameSession).not.toHaveBeenCalled()
    await answer('get_state', other('Copy'))
    await answer('get_messages', { ok: true, data: { messages: [] } })
    expect(await renamed).toEqual({ ok: true, data: undefined })
    expect(renameSession).toHaveBeenCalledWith('C:\\s\\2.jsonl', 'Mine')
    expect(st().sessions.k.switches).toBeUndefined() // ours: the draft stays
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

  it('a list read before a newer rename, arriving after it, leaves the newer name', async () => {
    let read: (name: string) => void = () => {}
    window.pi.listSessions = () => new Promise((r) => (read = (name) => r({ sessions: [{ file: FILE, id: '1', cwd: 'C:\\w', name, updatedAt: 0 }], unreadable: 0 })))
    for (const name of ['A', 'B', 'C']) void st().renameSession('k', name)
    await answer('rename B')
    await answer('rename A') // out of date: the file is asked
    await answer('rename C')
    expect(shown()).toBe('C')
    read('B')
    await new Promise((r) => setTimeout(r))
    expect(shown()).toBe('C')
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
