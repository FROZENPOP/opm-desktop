// The name a session shows is the newest one, in whichever order the answers arrive.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PiApi, PiEvent, RpcCommandInput, RpcResult, SessionSummary } from '../../../shared/ipc'
import { connectPi, emptySession, onDropped, usePiStore } from '.'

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
  st().dropSession('k') // with what the store still waits for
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

  it('a message held back until the level is set, and Pi goes on meanwhile: it is refused, not sent to the other one', async () => {
    st().wentOn('k', 'C:\\s\\2.jsonl') // the level is on its way
    const sent = [st().steer('k', 'for two'), st().prompt('k', 'for two as well')]
    st().wentOn('k', 'C:\\s\\3.jsonl')
    await new Promise((r) => setTimeout(r))
    asked.filter((a) => a.what === 'prompt').forEach((a) => a.answer({ ok: true, data: { disposition: 'handled' } }))
    expect(await Promise.all(sent)).toEqual([false, false])
    expect(send.mock.calls.flatMap(([, c]) => (c as RpcCommandInput).message ?? []).filter((m) => String(m).startsWith('for'))).toEqual([])
  })

  it('messages put back in the queue after one was taken out are not put in the other one', async () => {
    event('k', { type: 'queue_update', steering: ['a', 'b'], followUp: ['c'] } as unknown as PiEvent)
    const left = st().removeQueued('k', 'steering', 0, 'a')
    st().wentOn('k', 'C:\\s\\2.jsonl')
    await answer('clear_queue', { ok: true, data: { steering: ['a', 'b'], followUp: ['c'] } })
    await answer('prompt', { ok: true, data: { disposition: 'handled' } })
    expect(await left).toEqual([{ text: 'b', attachments: [] }, { text: 'c', attachments: [] }])
    expect(asked.map((a) => a.what)).not.toContain('steer')
  })

  it.each([
    ['cancelled', { ok: true, data: { cancelled: true } }],
    ['refused', { ok: false, error: 'No.' }]
  ] as [string, RpcResult<unknown>][])("main's news of it during a Clone that is then %s: the window follows at once", async (_, r) => {
    void st().clone('k')
    st().wentOn('k', 'C:\\s\\2.jsonl')
    expect(st().sessions.k.sessionFile).toBe(FILE) // it may be the Clone's own
    await answer('clone', r)
    if (!r.ok) await answer('prompt', { ok: true, data: { disposition: 'handled' } }) // the level, which may be lost
    await answer('get_state', other('Two'))
    expect(st().sessions.k).toMatchObject({ sessionFile: 'C:\\s\\2.jsonl', name: 'Two', switches: 1 })
  })

  it('a state given during a Clone never puts the new file over the old messages', async () => {
    usePiStore.setState((s) => ({ sessions: { k: { ...s.sessions.k, messages: [{ role: 'user', content: 'one', timestamp: 1 }] } } }))
    void st().clone('k')
    void st().refreshState('k')
    await answer('get_state', other('Two'))
    expect(st().sessions.k).toMatchObject({ sessionFile: FILE, name: 'Old' })
    await answer('clone', { ok: true, data: { cancelled: true } })
    await answer('get_state', other('Two'))
    expect(st().sessions.k).toMatchObject({ sessionFile: 'C:\\s\\2.jsonl', messages: [], switches: 1 })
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

  it.each((['clone', 'fork'] as const).flatMap((what) => (['prompt', 'steer', 'followUp'] as const).map((how) => [how, what] as const)))('a %s right after a %s: it is for the new file, and goes once the window knows that', async (how, what) => {
    const NEW = 'C:\\s\\--w--\\2.jsonl'
    void (what === 'clone' ? st().clone('k') : st().fork('k', 'e'))
    const sent = st()[how]('k', 'right away')
    const messages = (): unknown[] => send.mock.calls.filter(([, c]) => c.message === 'right away').map(([, , on]) => on)
    await answer(what, { ok: true, data: { cancelled: false } })
    await answer('prompt', { ok: true, data: { disposition: 'handled' } }) // the level
    expect(messages()).toEqual([])
    await answer('get_state', { ok: true, data: { sessionFile: NEW } })
    await answer('get_messages', { ok: true, data: { messages: [] } })
    expect(messages()).toEqual([NEW])
    await answer({ prompt: 'prompt', steer: 'steer', followUp: 'follow_up' }[how])
    expect(await sent).toBe(true)
  })

  it('a message right after a clone that is cancelled goes to the one it was written in', async () => {
    void st().clone('k')
    void st().prompt('k', 'right away')
    await answer('clone', { ok: true, data: { cancelled: true } })
    expect(send).toHaveBeenLastCalledWith('k', { type: 'prompt', message: 'right away' }, FILE)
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

// Real Pi 1.8.0 drops the queue of the conversation it leaves, says nothing of it, and has none when it comes back.
describe("messages in Pi's queue when it goes on in another conversation", () => {
  let dropped: string[][]
  let off: () => void
  const queue = (...steering: string[]): void => event('k', { type: 'queue_update', steering, followUp: [] } as unknown as PiEvent)
  const waiting = (pendingMessageCount: number): RpcResult<unknown> => ({ ok: true, data: { sessionFile: 'C:\\s\\2.jsonl', pendingMessageCount } })
  const shownQueue = (): string[] => st().sessions.k.queue.steering
  beforeEach(() => {
    dropped = []
    off = onDropped((s, back) => void dropped.push([s.sessionFile!, ...back.map((d) => [d.text, ...d.attachments.map((a) => a.name)].join(' + '))]))
    queue('a', 'b')
  })
  afterEach(() => off())

  it.each(['the state says so', 'main says so'])('it has none now: they are given back, once (%s)', async (how) => {
    if (how === 'main says so') st().wentOn('k', 'C:\\s\\2.jsonl')
    else void st().refreshState('k')
    await answer('get_state', waiting(0))
    expect(dropped).toEqual([[FILE, 'a', 'b']])
    expect(shownQueue()).toEqual([])
    void st().refreshState('k')
    await answer('get_state', waiting(0))
    expect(dropped).toHaveLength(1)
  })

  it('it has some: the window heard of those last, so they are still there, and stay in view', async () => {
    st().wentOn('k', 'C:\\s\\2.jsonl')
    await answer('get_state', waiting(2))
    expect(shownQueue()).toEqual(['a', 'b'])
    expect(dropped).toEqual([])
  })

  it.each([[['b']], [[]]])("the other one's queue goes on, to %j: nothing is given back that Pi has delivered", async (next) => {
    st().wentOn('k', 'C:\\s\\2.jsonl')
    queue(...next)
    await answer('get_state', waiting(next.length))
    expect(shownQueue()).toEqual(next)
    expect(dropped).toEqual([])
  })

  it('the other one gets a queue of its own meanwhile: that is shown, and the first are given back', async () => {
    st().wentOn('k', 'C:\\s\\2.jsonl')
    queue('new')
    await answer('get_state', waiting(1))
    expect(shownQueue()).toEqual(['new'])
    expect(dropped).toEqual([[FILE, 'a', 'b']])
  })

  it('on to a third one before Pi has said anything: both queues are given back, each to its own', async () => {
    st().wentOn('k', 'C:\\s\\2.jsonl')
    queue('new')
    st().wentOn('k', 'C:\\s\\3.jsonl')
    expect(dropped).toEqual([[FILE, 'a', 'b']])
    st().dropSession('k')
    expect(dropped).toEqual([[FILE, 'a', 'b'], ['C:\\s\\2.jsonl', 'new']])
  })

  const image = { type: 'image', data: 'x', mimeType: 'image/png' } as const
  /** Pi's list as each of these leaves it. */
  let list: string[]
  const send2 = async (text: string, photos: string[], ok = true): Promise<void> => {
    const attachments = photos.map((name, id) => ({ ...image, id, kind: 'image' as const, name, size: 1, file: new Blob() }))
    const sent = st().steer('k', text, photos.map((data) => ({ ...image, data })), { text, attachments })
    if (ok) queue(...(list = [...list, text]))
    await answer('steer', ok ? { ok: true, data: { disposition: 'queued' } } : { ok: false, error: 'No.' })
    await sent
  }

  it('they are given back with their photos: not those Pi has, nor those it refused', async () => {
    list = []
    queue()
    await send2('delivered', ['1'])
    queue()
    list = []
    event('k', { type: 'message_start', message: { role: 'user', content: [{ type: 'text', text: 'delivered' }, { type: 'image', data: '1' }] } } as unknown as PiEvent)
    await send2('two', ['2', '3'])
    await send2('refused', ['4'], false)
    await send2('none', [])
    queue('two', 'none', "a phone's")
    st().wentOn('k', 'C:\\s\\2.jsonl')
    await answer('get_state', waiting(0))
    expect(dropped).toEqual([[FILE, 'two + 2 + 3', 'none', "a phone's"]])
    queue('two')
    st().wentOn('k', 'C:\\s\\3.jsonl')
    st().dropSession('k')
    expect(dropped.at(-1)).toEqual(['C:\\s\\2.jsonl', 'two']) // not that one's
  })

  it('Pi never says: gone with it, or with the session', async () => {
    st().wentOn('k', 'C:\\s\\2.jsonl')
    await answer('get_state', { ok: false, error: 'Pi is not running.' })
    expect(dropped).toEqual([[FILE, 'a', 'b']])
    queue('c')
    st().wentOn('k', 'C:\\s\\3.jsonl')
    st().dropSession('k')
    expect(dropped.at(-1)).toEqual(['C:\\s\\2.jsonl', 'c'])
  })

  it('a run that begins with messages still queued: the window asks where Pi is', async () => {
    event('k', { type: 'agent_start' } as PiEvent)
    await answer('get_state', waiting(0))
    expect(st().sessions.k.sessionFile).toBe('C:\\s\\2.jsonl')
    expect(dropped).toEqual([[FILE, 'a', 'b']])
    event('k', { type: 'agent_start' } as PiEvent)
    expect(asked.map((a) => a.what)).not.toContain('get_state')
  })
})

describe('the folder Pi runs in', () => {
  const main = (): Record<'open' | 'close' | 'getEnvironment' | 'moveSession', ReturnType<typeof vi.fn>> => {
    const m = { open: vi.fn(async () => ({ key: 'new' })), close: vi.fn(async () => {}), getEnvironment: vi.fn(async () => ({ error: 'x' })), moveSession: vi.fn() }
    Object.assign(window.pi, m)
    return m
  }

  it.each([
    ['another one', 'D:\\other', 'D:\\other'],
    ['not known', null, undefined]
  ])('told before the window has the session (%s): it opens with that', async (_, cwd, shown) => {
    main()
    st().setFolder('new', cwd)
    void st().openSession({ cwd: 'C:\\w', sessionFile: 'C:\\s\\2.jsonl' })
    await vi.waitFor(() => expect(st().sessions.new).toBeDefined())
    expect(st().sessions.new.cwd).toBe(shown)
  })

  it.each(['reload', 'move'])('%s without a known one: refused, with the reason, and nothing closes', async (what) => {
    const { open, close, moveSession } = main()
    st().setFolder('k', null)
    await expect(what === 'reload' ? st().reload('k') : st().moveSession('k', 'E:\\x')).rejects.toThrow("The folder this session runs in isn't known right now, so nothing was changed. Try again.")
    expect(close).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
    expect(moveSession).not.toHaveBeenCalled()
  })

  describe.each(['reload', 'move'] as const)('%s, while main is asked for it', (what) => {
    let hears: () => void
    let m: ReturnType<typeof main>
    let done: Promise<unknown>
    beforeEach(() => {
      m = main()
      st().setFolder('k', null)
      m.getEnvironment.mockImplementation(() => new Promise((r) => (hears = () => (st().setFolder('k', 'D:\\other'), r({ error: 'x' })))))
      done = what === 'reload' ? st().reload('k') : st().moveSession('k', 'E:\\x')
      done.catch(() => {})
    })
    const refused = async (why: string): Promise<void> => {
      hears()
      await expect(done).rejects.toThrow(why)
      expect(m.close).not.toHaveBeenCalled()
      expect(m.open).not.toHaveBeenCalled()
      expect(m.moveSession).not.toHaveBeenCalled()
      expect(st().opening).toBeUndefined()
    }
    const SENT = 'You sent a message meanwhile, so nothing was changed. Try again once the run has ended.'

    it('a run starts: refused, and it goes on', async () => {
      event('k', { type: 'agent_start' } as PiEvent)
      await refused(SENT)
      expect(st().sessions.k.status).toBe('running')
    })

    it('a message is on its way, and no run has begun yet: refused', async () => {
      void st().prompt('k', 'hello')
      await vi.waitFor(() => expect(asked.map((a) => a.what)).toContain('prompt'))
      await refused(SENT)
    })

    it('Pi goes on in another conversation: refused', async () => {
      st().wentOn('k', 'C:\\s\\2.jsonl')
      await refused('Pi went on in another conversation meanwhile, so nothing was changed.')
    })

    it('a Clone is under way: refused', async () => {
      const clone = st().clone('k')
      await refused('Pi went on in another conversation meanwhile, so nothing was changed.')
      await answer('clone', { ok: true, data: { cancelled: true } })
      await clone
    })

    it('a message was sent and answered: it goes on, in the folder it hears, with that message', async () => {
      const sent = st().prompt('k', 'hello')
      await answer('prompt', { ok: true, data: { disposition: 'started' } })
      await sent
      event('k', { type: 'agent_start' } as PiEvent)
      event('k', { type: 'message_end', message: { role: 'user', content: 'hello', timestamp: 1 } } as unknown as PiEvent)
      event('k', { type: 'agent_settled' } as PiEvent)
      m.moveSession.mockResolvedValue({ file: 'E:\\moved.jsonl' })
      hears()
      await vi.waitFor(() => expect(m.open).toHaveBeenCalledWith(what === 'reload' ? { cwd: 'D:\\other', sessionFile: FILE } : { cwd: 'E:\\x', sessionFile: 'E:\\moved.jsonl' }))
    })
  })

  it('reload asks main once more, and starts in the one it hears', async () => {
    const { open, getEnvironment } = main()
    st().setFolder('k', null)
    getEnvironment.mockImplementation(async () => (st().setFolder('k', 'D:\\other'), { error: 'x' }))
    void st().reload('k')
    await vi.waitFor(() => expect(open).toHaveBeenCalledWith(expect.objectContaining({ cwd: 'D:\\other' })))
  })

  it('a session with nothing in it and no known folder does not stand in for a new one', async () => {
    const { open } = main()
    void st().openSession({ cwd: 'C:\\w' })
    await vi.waitFor(() => expect(st().sessions.new).toBeDefined())
    for (let i = 0; i < 3; i++) {
      asked.splice(0).forEach((a) => a.answer({ ok: true, data: a.what === 'get_messages' ? { messages: [] } : {} }))
      await new Promise((r) => setTimeout(r))
    }
    st().setFolder('new', null)
    open.mockResolvedValue({ key: 'newer' })
    void st().openSession({ cwd: 'C:\\w' })
    await vi.waitFor(() => expect(st().sessions.newer).toBeDefined())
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
