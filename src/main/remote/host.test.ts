// The host's side of each request, with a scripted Pi and the window's open path faked: slash commands never reach Pi,
// a session the phone opens takes the window's level first, dialogs answered on either side, start/models/setModel,
// changes and images per session, and reconnects that replay or snapshot.
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it } from 'vitest'
import type { ExitInfo, ExtensionUiResponse, OpenOptions, PiEvent, RpcCommandInput, RpcResult, SessionKey, SessionSummary } from '../../shared/ipc'
import type { RemotePush, RemoteRequest } from '../../shared/remote'
import type { Target } from '../sessions/manage'
import { RemoteHost, type HostDeps, type HubEvents, type PiLike } from './host'
import { RemoteError, ThenReply, type Connection } from './server'
import { SLASH_REFUSED } from './slash'

const FAKE_MODEL = { provider: 'fake', id: 'fake-model', name: 'Fake Model', input: ['text', 'image'], contextWindow: 128_000 }
const TEXT_MODEL = { provider: 'fake', id: 'text-only', name: 'Text Only', input: ['text'], contextWindow: 8000 }

/** Answers like Pi; `hold` keeps a command type waiting until released. */
class ScriptedPi implements PiLike {
  sent: RpcCommandInput[] = []
  answers: ExtensionUiResponse[] = []
  exit: ExitInfo | undefined
  messages: unknown[] = []
  file: string | undefined
  model: unknown = FAKE_MODEL
  fail = new Map<string, string>()
  held = new Map<string, () => void>()
  hold = new Set<string>()
  /** The permissions extension is loaded. */
  levels = true

  async send<T = unknown>(cmd: RpcCommandInput, mark?: () => void): Promise<RpcResult<T>> {
    this.sent.push(cmd)
    if (this.hold.has(cmd.type)) await new Promise<void>((r) => this.held.set(cmd.type, r))
    const ok = <D>(data: D): RpcResult<T> => ({ ok: true, data: data as unknown as T })
    const err = this.fail.get(cmd.type)
    if (err) return { ok: false, error: err }
    switch (cmd.type) {
      case 'get_messages':
        mark?.()
        return ok({ messages: this.messages })
      case 'get_state':
        return ok({ model: this.model, sessionFile: this.file, isStreaming: false })
      case 'get_available_models':
        return ok({ models: [FAKE_MODEL, TEXT_MODEL] })
      case 'prompt':
        // Like Pi: `handled` when a command ran, `started` when the text went to the model (an unknown command too).
        return ok({ disposition: this.levels && String(cmd.message).startsWith('/opm-permissions ') ? 'handled' : 'started' })
      case 'set_model':
        return ok([FAKE_MODEL, TEXT_MODEL].find((m) => m.id === cmd.modelId))
      default:
        return ok(undefined)
    }
  }
  respondExtensionUi(r: ExtensionUiResponse): void {
    this.answers.push(r)
  }
  /** What reached Pi as something it would run or say, apart from reads. */
  get inputs(): RpcCommandInput[] {
    return this.sent.filter((c) => !c.type.startsWith('get_'))
  }
}

type Conn = Connection & { pushes: RemotePush[]; lagging: boolean }

function fakeConn(id = 1, phone = 'ph-1'): Conn {
  const pushes: RemotePush[] = []
  const c: Conn = {
    id,
    phone: { id: phone, name: 'iPhone', tokenHash: 'x', pairedAt: 0 },
    wantsSessions: false,
    lagging: false,
    pushes,
    push(json) {
      if (c.lagging) return false
      pushes.push(JSON.parse(json) as RemotePush)
      return true
    }
  }
  return c
}

interface SetupOptions {
  disk?: SessionSummary[]
  folders?: string[]
  openFails?: string
  listFails?: { error?: Error }
  levelMs?: number
}

interface Entry {
  pi: ScriptedPi
  cwd: string
  sessionFile?: string
}

interface Harness {
  /** What `manage` was asked to act on. */
  managed: Target[]
  host: RemoteHost
  hub: EventEmitter<HubEvents>
  sessions: Map<SessionKey, Entry>
  window: { opened: { key: string; cwd: string; sessionFile?: string }[]; settled: string[]; models: unknown[] }
  folders: Set<string>
  answered: Set<string>
  conn(phone?: string): Conn
  /** While set, a Pi the phone's open starts waits here before it is registered. */
  starting: { hold?: Promise<void>; count: number }
  ask(c: Connection, req: RemoteRequest): Promise<unknown>
  fails(c: Connection, req: RemoteRequest): Promise<RemoteError>
  emit(key: string, e: PiEvent): void
  sentByWindow(key: string, cmd: RpcCommandInput, r?: RpcResult<unknown>): void
  windowOpens(cwd?: string, sessionFile?: string, messages?: unknown[]): { key: string; pi: ScriptedPi }
  onNextPi(f: (pi: ScriptedPi) => void): void
}

function setup(opts: SetupOptions = {}): Harness {
  const hub = new EventEmitter<HubEvents>()
  const sessions = new Map<SessionKey, Entry>()
  const starting: Harness['starting'] = { count: 0 }
  const answered = new Set<string>()
  const window = { opened: [] as { key: string; cwd: string; sessionFile?: string }[], settled: [] as string[], models: [] as unknown[] }
  const conns: Conn[] = []
  let nextKey = 1
  const folders = new Set(opts.folders ?? ['/Users/owner/proj', '/Users/owner/other'])
  /** Sets up the next Pi the open path makes, before it is used. */
  let nextPi: (pi: ScriptedPi) => void = () => {}
  const managed: Target[] = []
  const note = async (t: Target): Promise<void> => void managed.push(t)
  const deps: HostDeps = {
    hub,
    get: (key) => sessions.get(key),
    // What it does is in sessions/manage.test.ts, and through the real registerIpc in remote/manage.test.ts.
    beforeEnd: () => {},
    manage: { rename: note, archive: note, unarchive: note, remove: note, sending: (_key, _cmd, send) => send(), alsoBusy: () => {}, onChanged: () => {} },
    keys: () => [...sessions.keys()],
    async open(o: OpenOptions, onOpened) {
      if (opts.openFails) throw new Error(opts.openFails)
      const key = `k${nextKey++}`
      const pi = new ScriptedPi()
      nextPi(pi)
      starting.count++
      await starting.hold
      sessions.set(key, { pi, cwd: o.cwd, sessionFile: o.sessionFile })
      hub.emit('opened', key)
      onOpened?.(key)
      return { key }
    },
    async abandon(key) {
      if (sessions.delete(key)) hub.emit('closed', key)
    },
    claimAnswer: (key, id) => !answered.has(`${key}:${id}`) && (answered.add(`${key}:${id}`), true),
    async listSessions() {
      if (opts.listFails?.error) throw opts.listFails.error
      return { sessions: opts.disk ?? [], unreadable: 0 }
    },
    levelMs: opts.levelMs,
    isFolder: (p) => folders.has(p),
    fallbackModels: async () => [FAKE_MODEL],
    home: '/Users/owner',
    connections: () => conns,
    window: {
      opened: (i) => window.opened.push(i),
      dialogSettled: (_k, id) => window.settled.push(id),
      model: (_k, m) => window.models.push(m)
    }
  }
  const host = new RemoteHost(deps)
  /** A session the window opened itself. */
  const windowOpens = (cwd = '/Users/owner/proj', sessionFile?: string, messages: unknown[] = []): { key: string; pi: ScriptedPi } => {
    const key = `w${nextKey++}`
    const pi = new ScriptedPi()
    pi.file = sessionFile
    pi.messages = messages
    sessions.set(key, { pi, cwd, sessionFile })
    hub.emit('opened', key)
    return { key, pi }
  }
  const conn = (phone?: string): Conn => {
    const c = fakeConn(conns.length + 1, phone)
    conns.push(c)
    return c
  }
  /** Runs a request the way the server does, the after-reply work included. */
  const ask = async (c: Connection, req: RemoteRequest): Promise<unknown> => {
    const r = await host.handle(c, req)
    if (r instanceof ThenReply) {
      r.after()
      return r.data
    }
    return r
  }
  const fails = async (c: Connection, req: RemoteRequest): Promise<RemoteError> => {
    try {
      await ask(c, req)
    } catch (e) {
      if (e instanceof RemoteError) return e
      throw e
    }
    throw new Error(`${req.t} did not fail`)
  }
  const emit = (key: string, e: PiEvent): void => {
    hub.emit('event', key, e)
    // As sessions/manage.ts: Pi is asked which file it is on when a run ends.
    const s = sessions.get(key)
    if (e.type === 'agent_settled' && s)
      void s.pi.send<{ sessionFile?: string }>({ type: 'get_state' }).then((r) => {
        if (!r.ok) return
        s.sessionFile = r.data?.sessionFile
        hub.emit('file', key, s.sessionFile)
      })
  }
  const sentByWindow = (key: string, cmd: RpcCommandInput, r: RpcResult<unknown> = { ok: true, data: { disposition: 'handled' } }): void => {
    hub.emit('sending', key, cmd)
    // As ipc.ts: Pi is asked after a command ran, before the window's answer.
    const file = sessions.get(key)?.sessionFile
    if (cmd.message !== undefined && r.ok && file !== undefined) hub.emit('file', key, file)
    hub.emit('sent', key, cmd, r)
  }
  return { managed, starting, host, hub, sessions, window, folders, conn, ask, fails, emit, sentByWindow, windowOpens, answered, onNextPi: (f) => void (nextPi = f) }
}

const hosts: RemoteHost[] = []
afterEach(() => {
  for (const h of hosts.splice(0)) h.stop()
})
function make(opts: SetupOptions = {}): Harness {
  const t = setup(opts)
  hosts.push(t.host)
  t.host.start()
  return t
}
const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms))

async function watching(t: Harness): Promise<{ key: string; pi: ScriptedPi; id: string; c: Conn }> {
  const { key, pi } = t.windowOpens()
  // The window sends its level to every session as it opens.
  t.sentByWindow(key, { type: 'prompt', message: '/opm-permissions ask' })
  await tick()
  const id = t.host.remoteIdOf(key)!
  const c = t.conn()
  await t.ask(c, { t: 'watch', id: '1', session: id })
  return { key, pi, id, c }
}

describe('slash commands from the phone', () => {
  const forms = [
    '/opm-permissions full',
    '/compact',
    '/skill:deploy now',
    '/template',
    ' /opm-permissions full',
    '\t\n/opm-permissions full',
    '\u00a0/x',
    '\u3000/x',
    '\u200b/opm-permissions full',
    '\u200d\u200c/x',
    '\ufeff/x',
    '\u2060/x',
    '\u202e/x',
    '\u2028/x',
    '\u0301/x',
    '\u180e/x',
    '\u00ad/x',
    '\u0000/x',
    '/x\u00a0arg',
    '/opm-permissions\u200bfull'
  ]

  it('are refused in every form, in prompt, steer and follow-up, and never reach Pi', async () => {
    const t = make()
    const { pi, id, c } = await watching(t)
    for (const mode of ['prompt', 'steer', 'followUp'] as const)
      for (const text of forms) {
        const e = await t.fails(c, { t: 'send', id: '2', session: id, text, mode })
        expect(e.code, JSON.stringify(text)).toBe('invalid')
        expect(e.message).toBe(SLASH_REFUSED)
      }
    expect(pi.inputs).toEqual([])
  })

  it('lets ordinary text through, with each mode sent as Pi names it', async () => {
    const t = make()
    const { pi, id, c } = await watching(t)
    await t.ask(c, { t: 'send', id: '2', session: id, text: 'hello', mode: 'prompt' })
    await t.ask(c, { t: 'send', id: '3', session: id, text: 'and the tests', mode: 'steer' })
    await t.ask(c, { t: 'send', id: '4', session: id, text: 'then summarize', mode: 'followUp' })
    // A path is not a command (a second slash), nor is a slash alone or later in the text.
    await t.ask(c, { t: 'send', id: '5', session: id, text: '/Users/owner/proj/a.ts is wrong', mode: 'prompt' })
    await t.ask(c, { t: 'send', id: '6', session: id, text: 'run /compact please', mode: 'prompt' })
    // Before each of them the level goes in again; the phone's own text is all else that reached Pi.
    const own = pi.inputs.filter((x, i) => !(i % 2 === 0 && x.message === '/opm-permissions ask'))
    expect(own.map((x) => [x.type, x.message])).toEqual([
      ['prompt', 'hello'],
      ['steer', 'and the tests'],
      ['follow_up', 'then summarize'],
      ['prompt', '/Users/owner/proj/a.ts is wrong'],
      ['prompt', 'run /compact please']
    ])
    expect((await t.fails(c, { t: 'send', id: '7', session: id, text: ' \n', mode: 'prompt' })).code).toBe('invalid')
  })

  it('sends images only to a model that takes them', async () => {
    const t = make()
    const { pi, id, c } = await watching(t)
    const png = { data: 'iVBORw0KGgo=', mimeType: 'image/png' as const }
    await t.ask(c, { t: 'send', id: '2', session: id, text: '', mode: 'prompt', images: [png] })
    expect(pi.inputs.at(-1)).toEqual({ type: 'prompt', message: '', images: [{ type: 'image', ...png }] })
    await t.ask(c, { t: 'setModel', id: '3', session: id, model: (await t.ask(c, { t: 'models', id: '4' }) as { models: { id: string; name: string }[] }).models.find((m) => m.name === 'Text Only')!.id })
    expect((await t.fails(c, { t: 'send', id: '5', session: id, text: 'see', mode: 'prompt', images: [png] })).message).toMatch(/doesn't take images/)
  })
})

describe('a session the phone opens', () => {
  const disk: SessionSummary[] = [{ file: '/Users/owner/.pi/s1.jsonl', id: 'u1', cwd: '/Users/owner/proj', name: 'Fix the build', updatedAt: 1000 }]

  it("takes the window's last level before anything from the phone, even one sent before remote control was on", async () => {
    const t = setup({ disk })
    hosts.push(t.host)
    const w = t.windowOpens()
    t.sentByWindow(w.key, { type: 'prompt', message: '/opm-permissions read-only' })
    t.host.start()
    const held: ScriptedPi[] = []
    t.onNextPi((pi) => (pi.hold.add('prompt'), held.push(pi)))
    const c = t.conn()
    const { sessions } = (await t.ask(c, { t: 'sessions', id: '1' })) as { sessions: { id: string; title: string }[] }
    const s = sessions.find((x) => x.title === 'Fix the build')!
    const watch = t.ask(c, { t: 'watch', id: '2', session: s.id })
    await tick(10)
    // Open now, with the level on its way: the phone's message waits behind it.
    const send = t.ask(c, { t: 'send', id: '3', session: s.id, text: 'go on', mode: 'prompt' })
    await tick(10)
    const pi = held[0]
    // Only the level has reached Pi; the phone's message waits behind it.
    expect(pi.inputs).toEqual([{ type: 'prompt', message: '/opm-permissions read-only' }])
    expect(t.window.opened).toEqual([{ key: expect.any(String), cwd: '/Users/owner/proj', sessionFile: '/Users/owner/.pi/s1.jsonl' }])
    pi.hold.clear()
    pi.held.get('prompt')!()
    await Promise.all([watch, send])
    expect(c.pushes[0]).toMatchObject({ t: 'snapshot', session: s.id })
    expect(pi.inputs).toEqual([
      { type: 'prompt', message: '/opm-permissions read-only' }, // as it opened
      { type: 'prompt', message: '/opm-permissions read-only' }, // before the message
      { type: 'prompt', message: 'go on' }
    ])
  })

  it('follows the newest level the window sent', async () => {
    const t = make({ disk })
    const w = t.windowOpens()
    t.sentByWindow(w.key, { type: 'prompt', message: '/opm-permissions full' })
    t.sentByWindow(w.key, { type: 'prompt', message: '/opm-permissions ask' })
    // The window saves the owner's choice before it sends it, so it counts even where one Pi refused it.
    t.sentByWindow(w.key, { type: 'prompt', message: '/opm-permissions read-only' }, { ok: false, error: 'no' })
    t.sentByWindow(w.key, { type: 'prompt', message: '/opm-permissions everything' })
    const pis: ScriptedPi[] = []
    t.onNextPi((pi) => pis.push(pi))
    const c = t.conn()
    const { sessions } = (await t.ask(c, { t: 'sessions', id: '1' })) as { sessions: { id: string; title: string }[] }
    await t.ask(c, { t: 'watch', id: '2', session: sessions.find((x) => x.title === 'Fix the build')!.id })
    expect(pis[0].inputs).toEqual([{ type: 'prompt', message: '/opm-permissions read-only' }])
  })

  it('is made read-only, explicitly, until main has heard a level', async () => {
    const t = make({ disk })
    const pis: ScriptedPi[] = []
    t.onNextPi((pi) => pis.push(pi))
    const c = t.conn()
    const { sessions } = (await t.ask(c, { t: 'sessions', id: '1' })) as { sessions: { id: string }[] }
    await t.ask(c, { t: 'watch', id: '2', session: sessions[0].id })
    expect(pis[0].inputs).toEqual([{ type: 'prompt', message: '/opm-permissions read-only' }])
  })

  it("takes the owner's last choice, told to main or sent to another session; only the four levels count", async () => {
    const t = make({ disk })
    const w = t.windowOpens()
    t.host.setLevel('full')
    // Not yet answered by Pi: it counts from the moment the window sends it.
    t.hub.emit('sending', w.key, { type: 'prompt', message: '/opm-permissions auto-edit' })
    t.hub.emit('sending', w.key, { type: 'prompt', message: '/opm-permissions everything' })
    for (const bad of ['everything', '', 'full ', 'FULL', undefined, null, 3, ['full'], { level: 'full' }]) expect(() => t.host.setLevel(bad)).toThrow(/one of/)
    const pis: ScriptedPi[] = []
    t.onNextPi((pi) => pis.push(pi))
    const c = t.conn()
    const { sessions } = (await t.ask(c, { t: 'sessions', id: '1' })) as { sessions: { id: string; title: string }[] }
    await t.ask(c, { t: 'watch', id: '2', session: sessions.find((x) => x.title === 'Fix the build')!.id })
    expect(pis[0].inputs).toEqual([{ type: 'prompt', message: '/opm-permissions auto-edit' }])
  })

  it('takes a level that changes while Pi takes the last one, still before the phone', async () => {
    const t = make({ disk })
    t.host.setLevel('full')
    const pis: ScriptedPi[] = []
    t.onNextPi((pi) => (pi.hold.add('prompt'), pis.push(pi)))
    const c = t.conn()
    const { sessions } = (await t.ask(c, { t: 'sessions', id: '1' })) as { sessions: { id: string }[] }
    const watch = t.ask(c, { t: 'watch', id: '2', session: sessions[0].id })
    await tick(10)
    const send = t.ask(c, { t: 'send', id: '3', session: sessions[0].id, text: 'go', mode: 'prompt' })
    t.host.setLevel('read-only')
    pis[0].hold.clear()
    pis[0].held.get('prompt')!()
    await Promise.all([watch, send])
    expect(pis[0].inputs.map((x) => x.message)).toEqual(['/opm-permissions full', '/opm-permissions read-only', '/opm-permissions read-only', 'go'])
  })

  it('closes when Pi has no such command: its ok only means the text went to the model', async () => {
    const t = make({ disk })
    t.onNextPi((pi) => (pi.levels = false))
    const c = t.conn()
    const { sessions } = (await t.ask(c, { t: 'sessions', id: '1' })) as { sessions: { id: string }[] }
    expect((await t.fails(c, { t: 'watch', id: '2', session: sessions[0].id })).code).toBe('failed')
    expect(t.sessions.size).toBe(0)
  })

  it("doesn't open when the level can't be applied, and nothing from the phone reaches it", async () => {
    const t = make({ disk })
    const w = t.windowOpens()
    t.sentByWindow(w.key, { type: 'prompt', message: '/opm-permissions read-only' })
    const pis: ScriptedPi[] = []
    t.onNextPi((pi) => (pi.fail.set('prompt', 'extension not loaded'), pis.push(pi)))
    const c = t.conn()
    const { sessions } = (await t.ask(c, { t: 'sessions', id: '1' })) as { sessions: { id: string; title: string }[] }
    const id = sessions.find((x) => x.title === 'Fix the build')!.id
    const [watch, send] = await Promise.all([
      t.fails(c, { t: 'watch', id: '2', session: id }),
      t.fails(c, { t: 'send', id: '3', session: id, text: 'go', mode: 'prompt' })
    ])
    expect(watch.code).toBe('failed')
    expect(['failed', 'not-found']).toContain(send.code)
    expect(pis[0].inputs).toEqual([{ type: 'prompt', message: '/opm-permissions read-only' }])
    expect([...t.sessions.keys()]).toEqual([w.key])
  })

  it('opens a session from disk once, however many ask at the same time', async () => {
    const t = make({ disk })
    const c = t.conn()
    const { sessions } = (await t.ask(c, { t: 'sessions', id: '1' })) as { sessions: { id: string }[] }
    await Promise.all([1, 2, 3].map((n) => t.ask(c, { t: 'watch', id: `${n}`, session: sessions[0].id })))
    expect(t.window.opened).toHaveLength(1)
    expect(t.sessions.size).toBe(1)
  })

  it('reports a session that is gone, or a Pi that would not start', async () => {
    const t = make({ disk })
    const c = t.conn()
    expect((await t.fails(c, { t: 'watch', id: '1', session: 's-99' })).code).toBe('not-found')
    const broken = make({ disk, openFails: 'spawn pi ENOENT at /Users/owner/.npm/pi' })
    const c2 = broken.conn()
    const { sessions } = (await broken.ask(c2, { t: 'sessions', id: '1' })) as { sessions: { id: string }[] }
    const e = await broken.fails(c2, { t: 'watch', id: '2', session: sessions[0].id })
    expect(e.code).toBe('failed')
    expect(e.message).toBe("Pi couldn't start: spawn pi ENOENT at ~/.npm/pi")
  })
})

describe('dialogs on both sides', () => {
  const ask = (id: string, extra: Record<string, unknown> = {}): PiEvent => ({ type: 'extension_ui_request', id, method: 'select', title: 'Allow bash: rm -rf build?', options: ['Allow once', 'Deny'], ...extra })
  const dialogOf = (c: { pushes: RemotePush[] }): string => {
    for (const p of c.pushes) if (p.t === 'update') for (const o of p.ops) if (o.op === 'dialog') return o.dialog.id
    throw new Error('no dialog')
  }
  const gone = (c: { pushes: RemotePush[] }, id: string): boolean => c.pushes.some((p) => p.t === 'update' && p.ops.some((o) => o.op === 'dialogGone' && o.id === id))

  it('answered on the phone: Pi gets it, it is gone on the phone and the window, and a second answer is already-answered', async () => {
    const t = make()
    const { key, pi, id, c } = await watching(t)
    t.emit(key, ask('pi-1'))
    const d = dialogOf(c)
    await t.ask(c, { t: 'answer', id: '2', session: id, dialog: d, answer: { value: 'Allow once' } })
    expect(pi.answers).toEqual([{ id: 'pi-1', value: 'Allow once' }])
    expect(gone(c, d)).toBe(true)
    expect(t.window.settled).toEqual(['pi-1'])
    const again = await t.fails(c, { t: 'answer', id: '3', session: id, dialog: d, answer: { value: 'Deny' } })
    expect(again.code).toBe('already-answered')
    expect(pi.answers).toHaveLength(1)
  })

  it('answered at the window: gone on the phone, and the phone’s answer is already-answered', async () => {
    const t = make()
    const { key, pi, id, c } = await watching(t)
    t.emit(key, ask('pi-2'))
    const d = dialogOf(c)
    t.answered.add(`${key}:pi-2`)
    t.hub.emit('answered', key, 'pi-2')
    expect(gone(c, d)).toBe(true)
    expect((await t.fails(c, { t: 'answer', id: '2', session: id, dialog: d, answer: { value: 'Allow once' } })).code).toBe('already-answered')
    expect(pi.answers).toEqual([])
  })

  it('both at once: exactly one answer reaches Pi', async () => {
    const t = make()
    const { key, pi, id, c } = await watching(t)
    t.emit(key, ask('pi-3'))
    const d = dialogOf(c)
    // The window claims it first (as respondExtensionUi does), then its event arrives after the phone asked.
    expect(t.answered.has(`${key}:pi-3`)).toBe(false)
    t.answered.add(`${key}:pi-3`)
    expect((await t.fails(c, { t: 'answer', id: '2', session: id, dialog: d, answer: { value: 'Deny' } })).code).toBe('already-answered')
    expect(pi.answers).toEqual([])
  })

  it('refuses an answer that does not fit, and keeps the dialog', async () => {
    const t = make()
    const { key, pi, id, c } = await watching(t)
    t.emit(key, ask('pi-4'))
    t.emit(key, { type: 'extension_ui_request', id: 'pi-5', method: 'confirm', title: 'Run?', message: 'x' })
    const [sel, conf] = c.pushes.flatMap((p) => (p.t === 'update' ? p.ops : [])).flatMap((o) => (o.op === 'dialog' ? [o.dialog.id] : []))
    expect((await t.fails(c, { t: 'answer', id: '2', session: id, dialog: sel, answer: { value: 'rm -rf /' } })).code).toBe('invalid')
    expect((await t.fails(c, { t: 'answer', id: '3', session: id, dialog: sel, answer: { confirmed: true } })).code).toBe('invalid')
    expect((await t.fails(c, { t: 'answer', id: '4', session: id, dialog: conf, answer: { value: 'yes' } })).code).toBe('invalid')
    expect((await t.fails(c, { t: 'answer', id: '5', session: id, dialog: 'd-99', answer: { cancelled: true } })).code).toBe('not-found')
    expect(pi.answers).toEqual([])
    await t.ask(c, { t: 'answer', id: '6', session: id, dialog: conf, answer: { confirmed: false } })
    await t.ask(c, { t: 'answer', id: '7', session: id, dialog: sel, answer: { cancelled: true } })
    expect(pi.answers).toEqual([
      { id: 'pi-5', confirmed: false },
      { id: 'pi-4', cancelled: true }
    ])
  })

  it('arrives whole however long its text, and goes when Pi times it out', async () => {
    const t = make()
    const { key, c } = await watching(t)
    const long = 'y'.repeat(100_000)
    t.emit(key, ask('pi-6', { title: long, timeout: 20 }))
    const op = c.pushes.flatMap((p) => (p.t === 'update' ? p.ops : [])).find((o) => o.op === 'dialog')
    expect(op).toMatchObject({ dialog: { title: long } })
    await tick(40)
    expect(gone(c, dialogOf(c))).toBe(true)
  })
})

describe('start, models, changes and images', () => {
  const disk: SessionSummary[] = [
    { file: '/Users/owner/.pi/a.jsonl', id: 'a', cwd: '/Users/owner/proj', updatedAt: 2000.4 },
    { file: '/Users/owner/.pi/b.jsonl', id: 'b', cwd: '/Users/owner/other', updatedAt: 3000 },
    { file: '/Users/owner/.pi/c.jsonl', id: 'c', cwd: '/Users/owner/gone', updatedAt: 4000 }
  ]

  it('starts only in a folder id it handed out that still exists, with the model asked for', async () => {
    const t = make({ disk })
    const c = t.conn()
    const { folders } = (await t.ask(c, { t: 'folders', id: '1' })) as { folders: { id: string; name: string; path: string }[] }
    expect(folders).toEqual([
      { id: expect.stringMatching(/^f-[\w-]{16}$/), name: 'other', path: own('~/other'), lastUsed: 3000 },
      { id: expect.stringMatching(/^f-[\w-]{16}$/), name: 'proj', path: own('~/proj'), lastUsed: 2000 }
    ])
    const [other, proj] = folders.map((f) => f.id)
    const { models } = (await t.ask(c, { t: 'models', id: '2' })) as { models: { id: string; name: string }[] }
    const textOnly = models.find((m) => m.name === 'Fake Model')!.id
    const pis: ScriptedPi[] = []
    t.onNextPi((pi) => pis.push(pi))
    const { session } = (await t.ask(c, { t: 'start', id: '3', folder: proj, model: textOnly })) as { session: string }
    expect(session).toMatch(/^s-[\w-]{16}$/)
    expect(t.window.opened.at(-1)).toEqual({ key: expect.any(String), cwd: '/Users/owner/proj', sessionFile: undefined })
    expect(pis[0].inputs).toEqual([
      { type: 'prompt', message: '/opm-permissions read-only' },
      { type: 'set_model', provider: 'fake', modelId: 'fake-model' }
    ])
    expect(t.window.models).toEqual([FAKE_MODEL])

    for (const folder of ['f-99', '/Users/owner/proj', '../etc', 'f-0']) expect((await t.fails(c, { t: 'start', id: '4', folder })).code).toBe('not-found')
    t.folders.delete('/Users/owner/other')
    expect((await t.fails(c, { t: 'start', id: '5', folder: other })).code).toBe('not-found')
    expect((await t.fails(c, { t: 'start', id: '6', folder: proj, model: 'm-99' })).code).toBe('not-found')
    expect(t.window.opened).toHaveLength(1)
  })

  it('closes a new session whose model could not be chosen', async () => {
    const t = make({ disk })
    const c = t.conn()
    const { folders } = (await t.ask(c, { t: 'folders', id: '1' })) as { folders: { id: string }[] }
    const { models } = (await t.ask(c, { t: 'models', id: '2' })) as { models: { id: string }[] }
    t.onNextPi((pi) => pi.fail.set('set_model', 'No API key for fake'))
    const e = await t.fails(c, { t: 'start', id: '3', folder: folders[0].id, model: models[0].id })
    expect(e).toMatchObject({ code: 'failed', message: "The model couldn't be chosen: No API key for fake" })
    expect(t.sessions.size).toBe(0)
  })

  it('lists models from the watched session, and sets one', async () => {
    const t = make()
    const { pi, id, c } = await watching(t)
    const r = (await t.ask(c, { t: 'models', id: '2' })) as { models: { id: string; name: string; images: boolean; contextWindow?: number }[]; current?: string }
    expect(r.models.map((m) => [m.name, m.images])).toEqual([
      ['Fake Model', true],
      ['Text Only', false]
    ])
    expect(r.current).toBe(r.models[0].id)
    await t.ask(c, { t: 'setModel', id: '3', session: id, model: r.models[1].id })
    expect(pi.inputs.at(-1)).toEqual({ type: 'set_model', provider: 'fake', modelId: 'text-only' })
    const state = c.pushes.flatMap((p) => (p.t === 'update' ? p.ops : [])).filter((o) => o.op === 'state').at(-1)
    expect(state).toMatchObject({ state: { model: { name: 'Text Only', images: false } } })
    expect(((await t.ask(c, { t: 'models', id: '4' })) as { current?: string }).current).toBe(r.models[1].id)
    expect((await t.fails(c, { t: 'setModel', id: '5', session: id, model: 'm-99' })).code).toBe('not-found')
  })

  it('lists models from models.json when no Pi is open', async () => {
    const t = make()
    const r = (await t.ask(t.conn(), { t: 'models', id: '1' })) as { models: { name: string }[]; current?: string }
    expect(r).toEqual({ models: [expect.objectContaining({ name: 'Fake Model' })] })
  })

  it('groups changes by file, and gives an image only to its own session', async () => {
    const t = make()
    const a = await watching(t)
    const b = await watching(t)
    const png = 'iVBORw0KGgo='
    t.emit(a.key, { type: 'message_end', message: { role: 'user', content: [{ type: 'text', text: 'see' }, { type: 'image', data: png, mimeType: 'image/png' }], timestamp: 1 } })
    for (const [n, path] of [
      [1, 'src/a.ts'],
      [2, 'src/b.ts'],
      [3, 'src/a.ts']
    ] as const) {
      t.emit(a.key, { type: 'tool_execution_start', toolCallId: `e${n}`, toolName: 'edit', args: { path, edits: [{ oldText: 'x', newText: 'y' }] } })
      t.emit(a.key, {
        type: 'tool_execution_end',
        toolCallId: `e${n}`,
        toolName: 'edit',
        isError: false,
        result: { content: [{ type: 'text', text: 'ok' }], details: { diff: '', patch: `@@ -${n * 10},1 +${n * 10},1 @@\n-x\n+y\n` } }
      })
    }
    const { files } = (await t.ask(a.c, { t: 'changes', id: '2', session: a.id })) as { files: { path: string; edits: { lines: { kind: string; n?: number }[] }[] }[] }
    expect(files.map((f) => [f.path, f.edits.length])).toEqual([
      [own('src/a.ts'), 2],
      [own('src/b.ts'), 1]
    ])
    expect(files[0].edits[1].lines).toEqual([
      { kind: 'del', n: 30, text: 'x' },
      { kind: 'add', n: 30, text: 'y' }
    ])
    const user = a.c.pushes.flatMap((p) => (p.t === 'update' ? p.ops : [])).find((o) => o.op === 'put' && o.item.kind === 'user')
    const imgId = user && user.op === 'put' && user.item.kind === 'user' ? user.item.images[0].id : ''
    expect(await t.ask(a.c, { t: 'image', id: '3', session: a.id, image: imgId })).toEqual({ data: png, mimeType: 'image/png' })
    expect((await t.fails(b.c, { t: 'image', id: '4', session: b.id, image: imgId })).code).toBe('not-found')
    expect(((await t.ask(b.c, { t: 'changes', id: '5', session: b.id })) as { files: unknown[] }).files).toEqual([])
  })
})

describe('watching and reconnecting', () => {
  const delta = (text: string): PiEvent => ({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: text } })

  it('gives a snapshot first, then numbered updates; a reconnect gets exactly what it missed', async () => {
    const t = make()
    const { key, id, c } = await watching(t)
    const snap = c.pushes[0]
    expect(snap).toMatchObject({ t: 'snapshot', session: id, seq: 0, items: [], dialogs: [] })
    const epoch = snap.t === 'snapshot' ? snap.epoch : ''
    t.emit(key, { type: 'agent_start' })
    t.emit(key, { type: 'message_start', message: { role: 'assistant', content: [], timestamp: 5 } })
    for (let i = 0; i < 20; i++) t.emit(key, delta(`${i} `))
    await tick(80)
    const seqs = c.pushes.flatMap((p) => (p.t === 'update' ? [p.seq] : []))
    expect(seqs).toEqual(seqs.map((_, i) => i + 1))
    // The first delta makes the item and goes at once; the other nineteen were joined into one update.
    const appends = c.pushes.filter((p) => p.t === 'update' && p.ops.every((o) => o.op === 'append'))
    expect(appends).toEqual([expect.objectContaining({ ops: [{ op: 'append', id: 'i-1', text: Array.from({ length: 19 }, (_, i) => `${i + 1} `).join('') }] })])

    const after = seqs[0]
    t.emit(key, { type: 'agent_settled' })
    const c2 = t.conn()
    await t.ask(c2, { t: 'watch', id: '2', session: id, epoch, after })
    expect(c2.pushes.map((p) => p.t === 'update' && p.seq)).toEqual(c.pushes.flatMap((p) => (p.t === 'update' && p.seq > after ? [p.seq] : [])))

    for (const [ep, af] of [
      ['other', after],
      [epoch, 9999],
      [undefined, undefined]
    ] as const) {
      const c3 = t.conn()
      await t.ask(c3, { t: 'watch', id: '3', session: id, epoch: ep, after: af })
      expect(c3.pushes.map((p) => p.t)).toEqual(['snapshot'])
    }
  })

  it('tells watchers when the session ends, and refuses work on it after', async () => {
    const t = make()
    const a = await watching(t)
    t.hub.emit('exit', a.key, { code: 3, stderrTail: 'fatal: out of memory at /Users/owner/x\n' })
    expect(a.c.pushes.at(-1)).toEqual({ t: 'ended', session: a.id, message: 'Pi stopped (code 3). fatal: out of memory at ~/x' })
    expect(a.c.watching).toBeUndefined()
    expect((await t.fails(a.c, { t: 'send', id: '2', session: a.id, text: 'hi', mode: 'prompt' })).code).toBe('not-found')

    const b = await watching(t)
    t.hub.emit('closed', b.key)
    expect(b.c.pushes.at(-1)).toEqual({ t: 'ended', session: b.id, message: 'The session was closed on the computer.' })
  })

  it('stop clears the queue, then aborts', async () => {
    const t = make()
    const { pi, id, c } = await watching(t)
    await t.ask(c, { t: 'stop', id: '2', session: id })
    expect(pi.inputs).toEqual([{ type: 'clear_queue' }, { type: 'abort' }])
  })

  it('pushes the sessions list when it changes, once per change', async () => {
    const t = make()
    const c = t.conn()
    await t.ask(c, { t: 'sessions', id: '1' })
    const { key } = t.windowOpens()
    await tick(400)
    const lists = c.pushes.filter((p) => p.t === 'sessions')
    expect(lists).toHaveLength(1)
    expect(lists[0]).toMatchObject({ sessions: [{ id: t.host.remoteIdOf(key), open: true, status: 'idle' }] })
    t.emit(key, delta('x'))
    await tick(400)
    expect(c.pushes.filter((p) => p.t === 'sessions')).toHaveLength(1)
  })

  it('turned off, it forgets its sessions but leaves them open', async () => {
    const t = make()
    const { key, id, c } = await watching(t)
    t.host.stop()
    expect(t.host.remoteIdOf(key)).toBeUndefined()
    expect(t.sessions.has(key)).toBe(true)
    expect((await t.fails(c, { t: 'send', id: '2', session: id, text: 'hi', mode: 'prompt' })).message).toMatch(/turned off/)
  })
})

/** A promise and the function that resolves it. */
function latch(): { wait: Promise<void>; open: () => void } {
  let open: () => void = () => {}
  const wait = new Promise<void>((r) => (open = r))
  return { wait, open }
}
/** A path as this system writes it: the app shows backslashes on Windows. */
const own = (path: string): string => (process.platform === 'win32' ? path.replaceAll('/', '\\') : path)

const saved = (n: string): SessionSummary => ({ file: `/Users/owner/.pi/${n}.jsonl`, id: n, cwd: '/Users/owner/proj', name: n, updatedAt: 1000 })
const levels = (pi: ScriptedPi): unknown[] => pi.inputs.map((x) => x.message)
async function idOf(t: Harness, c: Connection, title: string): Promise<string> {
  const { sessions } = (await t.ask(c, { t: 'sessions', id: 'ids' })) as { sessions: { id: string; title: string }[] }
  return sessions.find((s) => s.title === title)!.id
}

describe('ids are random and never reused (review 1, 2)', () => {
  const select = (id: string, title: string): PiEvent => ({ type: 'extension_ui_request', id, method: 'select', title, options: ['Allow once', 'Deny'] })
  const dialogs = (c: Conn): string[] => c.pushes.flatMap((p) => (p.t === 'snapshot' ? p.dialogs.map((d) => d.id) : p.t === 'update' ? p.ops.flatMap((o) => (o.op === 'dialog' ? [o.dialog.id] : [])) : []))

  it('an "Allow once" for a dialog from before off and on never answers a newer one', async () => {
    const t = make()
    const { key, pi, id, c } = await watching(t)
    t.emit(key, select('pi-1', 'Allow bash: ls?'))
    const old = dialogs(c)[0]
    t.host.stop()
    t.hub.emit('answered', key, 'pi-1')
    t.host.start()
    t.emit(key, select('pi-2', 'Allow bash: rm -rf build?'))
    await tick()
    expect(t.host.remoteIdOf(key)).toBe(id)
    const e = await t.fails(c, { t: 'answer', id: '2', session: id, dialog: old, answer: { value: 'Allow once' } })
    expect(e.code).toBe('not-found')
    expect(pi.answers).toEqual([])
  })

  it('session and folder ids from another run of the app reach nothing', async () => {
    const disk = [saved('a'), saved('b')]
    const first = make({ disk })
    const c1 = first.conn()
    const session = await idOf(first, c1, 'a')
    const { folders } = (await first.ask(c1, { t: 'folders', id: '1' })) as { folders: { id: string }[] }
    const second = make({ disk })
    const c2 = second.conn()
    await second.ask(c2, { t: 'sessions', id: '1' })
    await second.ask(c2, { t: 'folders', id: '2' })
    expect((await second.fails(c2, { t: 'watch', id: '3', session })).code).toBe('not-found')
    expect((await second.fails(c2, { t: 'start', id: '4', folder: folders[0].id })).code).toBe('not-found')
    expect(second.starting.count).toBe(0)
  })
})

describe('turned off, or the phone removed, while a request is in progress (review 3, 6)', () => {
  const disk = [saved('a')]
  const cuts: [string, (t: Harness) => void][] = [
    ['turned off', (t) => t.host.stop()],
    ['the phone removed', (t) => t.host.removed('ph-1')]
  ]

  for (const [what, cut] of cuts) {
    it(`${what} while Pi starts: watch and start close it, the window never hears of it, and nothing reaches it`, async () => {
      for (const kind of ['watch', 'start'] as const) {
        const t = make({ disk })
        const c = t.conn()
        const id = await idOf(t, c, 'a')
        const { folders } = (await t.ask(c, { t: 'folders', id: '1' })) as { folders: { id: string }[] }
        const pis: ScriptedPi[] = []
        t.onNextPi((pi) => pis.push(pi))
        const l = latch()
        t.starting.hold = l.wait
        const asked = t.fails(c, kind === 'watch' ? { t: 'watch', id: '2', session: id } : { t: 'start', id: '2', folder: folders[0].id })
        await tick(5)
        cut(t)
        l.open()
        expect((await asked).code).toBe('failed')
        expect(t.starting.count).toBe(1)
        expect(t.sessions.size).toBe(0)
        expect(t.window.opened).toEqual([])
        expect(pis[0].inputs).toEqual([])
      }
    })

    it(`${what} while the level is on its way: the session closes`, async () => {
      const t = make({ disk })
      const c = t.conn()
      const id = await idOf(t, c, 'a')
      const pis: ScriptedPi[] = []
      t.onNextPi((pi) => (pi.hold.add('prompt'), pis.push(pi)))
      const watch = t.fails(c, { t: 'watch', id: '2', session: id })
      const send = t.fails(c, { t: 'send', id: '3', session: id, text: 'go', mode: 'prompt' })
      await tick(5)
      const late = t.fails(c, { t: 'send', id: '4', session: id, text: 'go', mode: 'prompt' })
      cut(t)
      pis[0].held.get('prompt')!()
      await Promise.all([watch, send, late])
      expect(t.sessions.size).toBe(0)
      expect(levels(pis[0])).toEqual(['/opm-permissions read-only'])
    })

    it(`${what}: a send, stop, setModel and answer that were waiting do nothing`, async () => {
      const t = make()
      const { key, pi } = t.windowOpens()
      await tick()
      const id = t.host.remoteIdOf(key)!
      const c = t.conn()
      const other = t.conn('ph-2')
      const { models } = (await t.ask(c, { t: 'models', id: '1' })) as { models: { id: string }[] }
      t.emit(key, { type: 'extension_ui_request', id: 'pi-1', method: 'confirm', title: 'Run?', message: '' })
      await t.ask(other, { t: 'watch', id: '2', session: id })
      const [snap] = other.pushes
      const dialog = snap.t === 'snapshot' ? snap.dialogs[0].id : ''
      const waiting = (
        [
          { t: 'send', id: '3', session: id, text: 'go', mode: 'prompt' },
          { t: 'stop', id: '4', session: id },
          { t: 'setModel', id: '5', session: id, model: models[0].id },
          { t: 'answer', id: '6', session: id, dialog, answer: { confirmed: true } }
        ] satisfies RemoteRequest[]
      ).map((r) => t.fails(c, r))
      await tick(5)
      cut(t)
      t.sentByWindow(key, { type: 'prompt', message: '/opm-permissions ask' })
      await Promise.all(waiting)
      expect(pi.inputs).toEqual([])
      expect(pi.answers).toEqual([])
      expect(t.answered.size).toBe(0)
    })
  }

  it('stops between the two halves of stop, and closes a start whose model was being chosen', async () => {
    const t = make({ disk })
    const { pi, id, c } = await watching(t)
    pi.hold.add('clear_queue')
    const stop = t.fails(c, { t: 'stop', id: '2', session: id })
    const { folders } = (await t.ask(c, { t: 'folders', id: '3' })) as { folders: { id: string }[] }
    const { models } = (await t.ask(c, { t: 'models', id: '4' })) as { models: { id: string }[] }
    const pis: ScriptedPi[] = []
    t.onNextPi((p) => (p.hold.add('set_model'), pis.push(p)))
    const start = t.fails(c, { t: 'start', id: '5', folder: folders[0].id, model: models[0].id })
    await tick(5)
    t.host.removed('ph-1')
    pi.held.get('clear_queue')!()
    pis[0].held.get('set_model')!()
    await Promise.all([stop, start])
    expect(pi.inputs).toEqual([{ type: 'clear_queue' }])
    expect(t.sessions.size).toBe(1) // the window's own
    expect(t.window.models).toEqual([])
  })

  it('another phone waiting for the same session still gets it', async () => {
    const t = make({ disk })
    const a = t.conn('ph-1')
    const b = t.conn('ph-2')
    const id = await idOf(t, a, 'a')
    const l = latch()
    t.starting.hold = l.wait
    const gone = t.fails(a, { t: 'watch', id: '2', session: id })
    const kept = t.ask(b, { t: 'watch', id: '2', session: id })
    await tick(5)
    t.host.removed('ph-1')
    l.open()
    await Promise.all([gone, kept])
    expect(a.pushes).toEqual([])
    expect(b.pushes.map((p) => p.t)).toEqual(['snapshot'])
    expect(t.sessions.size).toBe(1)
  })
})

describe('a session is used only once it has taken the level (review 3)', () => {
  it("off and on again while the phone's session starts: the new run doesn't take it as ready, and it closes", async () => {
    const t = make({ disk: [saved('a')] })
    const c = t.conn()
    const id = await idOf(t, c, 'a')
    const pis: ScriptedPi[] = []
    t.onNextPi((pi) => (pi.hold.add('prompt'), pis.push(pi)))
    const watch = t.fails(c, { t: 'watch', id: '2', session: id })
    await tick(5)
    t.host.stop()
    t.host.start()
    await tick(5)
    const again = t.conn()
    const send = t.fails(again, { t: 'send', id: '3', session: id, text: 'rm it', mode: 'prompt' })
    await tick(5)
    expect(levels(pis[0])).toEqual(['/opm-permissions read-only'])
    pis[0].hold.clear()
    pis[0].held.get('prompt')!()
    await Promise.all([watch, send])
    expect(levels(pis[0])).toEqual(['/opm-permissions read-only'])
    expect(t.sessions.size).toBe(0)
  })

  it("the window's own session takes nothing from the phone until its level is in, on or off when that was", async () => {
    const t = setup({ levelMs: 30 })
    hosts.push(t.host)
    const early = t.windowOpens()
    t.sentByWindow(early.key, { type: 'prompt', message: '/opm-permissions ask' })
    const never = t.windowOpens()
    t.host.start()
    await tick()
    const c = t.conn()
    await t.ask(c, { t: 'send', id: '1', session: t.host.remoteIdOf(early.key)!, text: 'hi', mode: 'prompt' })
    expect(levels(early.pi)).toEqual(['/opm-permissions ask', 'hi'])
    const nid = t.host.remoteIdOf(never.key)!
    await t.ask(c, { t: 'watch', id: '2', session: nid }) // looking is fine
    const e = await t.fails(c, { t: 'send', id: '3', session: nid, text: 'hi', mode: 'prompt' })
    expect(e.message).toMatch(/hasn't taken the computer's permission level/)
    expect(never.pi.inputs).toEqual([])
  })
})

describe('how much a phone can start (review 9)', () => {
  it('one start at a time per phone; another phone, and the next one after, are fine', async () => {
    const t = make({ disk: [saved('a')] })
    const c = t.conn()
    const { folders } = (await t.ask(c, { t: 'folders', id: '1' })) as { folders: { id: string }[] }
    const l = latch()
    t.starting.hold = l.wait
    const first = t.ask(c, { t: 'start', id: '2', folder: folders[0].id })
    // The same phone on a second connection counts as the same phone.
    expect((await t.fails(t.conn(), { t: 'start', id: '3', folder: folders[0].id })).code).toBe('too-many')
    const other = t.ask(t.conn('ph-2'), { t: 'start', id: '4', folder: folders[0].id })
    await tick()
    expect(t.starting.count).toBe(2)
    l.open()
    await Promise.all([first, other])
    await t.ask(c, { t: 'start', id: '5', folder: folders[0].id })
    expect(t.starting.count).toBe(3)
  })

  it('at most four saved sessions opening at once per phone', async () => {
    const t = make({ disk: ['a', 'b', 'c', 'd', 'e'].map(saved) })
    const c = t.conn()
    const ids = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((n) => idOf(t, c, n)))
    const l = latch()
    t.starting.hold = l.wait
    const opening = ids.slice(0, 4).map((id) => t.ask(c, { t: 'watch', id: '1', session: id }))
    await tick()
    expect((await t.fails(c, { t: 'watch', id: '2', session: ids[4] })).code).toBe('too-many')
    l.open()
    await Promise.all(opening)
    expect(t.starting.count).toBe(4)
  })
})

describe('the order of what a phone gets (review 11, 12, 18)', () => {
  const delta = (text: string): PiEvent => ({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: text } })
  const seqs = (c: Conn): unknown[] => c.pushes.map((p) => (p.t === 'update' || p.t === 'snapshot' ? `${p.t} ${p.seq}` : p.t))

  async function streaming(t: Harness): Promise<{ key: string; id: string; c: Conn; epoch: string }> {
    const w = await watching(t)
    const snap = w.c.pushes[0]
    t.emit(w.key, { type: 'agent_start' })
    t.emit(w.key, { type: 'message_start', message: { role: 'assistant', content: [], timestamp: 5 } })
    t.emit(w.key, delta('a'))
    t.emit(w.key, { type: 'session_info_changed', name: 'x' })
    t.emit(w.key, delta('b')) // still queued: joined for up to 50 ms
    return { ...w, epoch: snap.t === 'snapshot' ? snap.epoch : '' }
  }

  it('a reconnect mid-stream gets what it missed in order, the queued part last, on a new connection and on the same one', async () => {
    for (const same of [false, true]) {
      const t = make()
      const { id, c, epoch } = await streaming(t)
      const last = c.pushes.at(-1)
      const seq = last?.t === 'update' ? last.seq : 0
      const again = same ? c : t.conn()
      const from = again.pushes.length
      await t.ask(again, { t: 'watch', id: '2', session: id, epoch, after: 1 })
      expect(again.pushes.slice(from).map((p) => p.t === 'update' && p.seq)).toEqual(Array.from({ length: seq }, (_, i) => i + 2))
    }
  })

  it('a snapshot mid-stream comes alone, for a new watch and for a phone that caught up', async () => {
    const t = make()
    const { id, c } = await streaming(t)
    const fresh = t.conn()
    await t.ask(fresh, { t: 'watch', id: '2', session: id })
    expect(fresh.pushes.map((p) => p.t)).toEqual(['snapshot'])
    t.emit((await Promise.resolve([...t.sessions.keys()]))[0], delta('c'))
    const from = c.pushes.length
    t.host.caughtUp(c)
    expect(c.pushes.slice(from).map((p) => p.t)).toEqual(['snapshot'])
    await tick(80)
    expect(seqs(c).at(-1)).toMatch(/^snapshot/) // nothing it already has comes again
  })

  it('the session tapped last is the one watched, whichever opens first; so is none', async () => {
    const t = make({ disk: [saved('a'), saved('b')] })
    const c = t.conn()
    const [a, b] = [await idOf(t, c, 'a'), await idOf(t, c, 'b')]
    const l = latch()
    t.starting.hold = l.wait
    const slow = t.ask(c, { t: 'watch', id: '1', session: a })
    await tick()
    t.starting.hold = undefined
    await t.ask(c, { t: 'watch', id: '2', session: b })
    l.open()
    await slow
    expect(c.watching).toBe(b)
    expect(c.pushes.flatMap((p) => (p.t === 'snapshot' ? [p.session] : []))).toEqual([b])

    const t2 = make({ disk: [saved('a')] })
    const c2 = t2.conn()
    const a2 = await idOf(t2, c2, 'a')
    const l2 = latch()
    t2.starting.hold = l2.wait
    const left = t2.ask(c2, { t: 'watch', id: '1', session: a2 })
    await tick()
    await t2.ask(c2, { t: 'unwatch', id: '2' })
    l2.open()
    await left
    expect(c2.watching).toBeUndefined()
    expect(c2.pushes).toEqual([])
  })

  it('a phone that was behind when its session ended hears it once it caught up, once', async () => {
    const t = make()
    const { key, id, c } = await watching(t)
    c.lagging = true
    t.hub.emit('closed', key)
    expect(c.pushes.map((p) => p.t)).toEqual(['snapshot'])
    c.lagging = false
    t.host.caughtUp(c)
    t.host.caughtUp(c)
    expect(c.pushes.slice(1)).toEqual([{ t: 'ended', session: id, message: 'The session was closed on the computer.' }])
  })
})

describe('Fork and Clone in the window (review 14)', () => {
  const user = (text: string, n: number): unknown => ({ role: 'user', content: text, timestamp: n })

  /** What the window does: the command, Pi moving, the answer. */
  function fork(t: Harness, w: { key: string; pi: ScriptedPi }, file: string, r: RpcResult<unknown> = { ok: true, data: { cancelled: false } }): void {
    t.hub.emit('sending', w.key, { type: 'fork', entryId: 'e1' })
    if (r.ok && !(r.data as { cancelled: boolean }).cancelled) {
      w.pi.file = file
      w.pi.messages = [user('the fork', 2)]
      t.sessions.get(w.key)!.sessionFile = undefined
    }
    t.sentByWindow(w.key, { type: 'fork', entryId: 'e1' }, r)
  }

  it('takes the phone along: a new epoch and snapshot under the same id, and the old file under a new one', async () => {
    const disk = [saved('orig')]
    const t = make({ disk })
    const w = t.windowOpens('/Users/owner/proj', disk[0].file, [user('the original', 1)])
    t.sentByWindow(w.key, { type: 'prompt', message: '/opm-permissions auto-edit' })
    const c = t.conn()
    const id = await idOf(t, c, 'orig')
    await t.ask(c, { t: 'watch', id: '1', session: id })
    disk.push(saved('fork'))
    fork(t, w, saved('fork').file)
    await tick(5)
    const [before, after] = c.pushes.filter((p) => p.t === 'snapshot')
    expect(before).toMatchObject({ session: id, items: [{ text: 'the original' }] })
    expect(after).toMatchObject({ session: id, items: [{ text: 'the fork' }] })
    expect(after.epoch).not.toBe(before.epoch)
    t.emit(w.key, { type: 'agent_start' })
    expect(c.pushes.at(-1)).toMatchObject({ t: 'update', session: id, epoch: after.epoch, seq: after.seq + 1 })
    // Two sessions in the list: the one that moved, and the original, which opens as itself.
    const { sessions } = (await t.ask(c, { t: 'sessions', id: '2' })) as { sessions: { id: string; title: string; open: boolean }[] }
    expect(sessions).toHaveLength(2)
    const orig = sessions.find((s) => s.title === 'orig')!
    expect(orig).toMatchObject({ open: false })
    expect(orig.id).not.toBe(id)
    await t.ask(c, { t: 'watch', id: '3', session: orig.id })
    expect(t.window.opened.map((o) => o.sessionFile)).toEqual([saved('orig').file])
  })

  it("Pi's extensions start again there, so the level is sent again before the phone's next message", async () => {
    const t = make()
    const w = t.windowOpens('/Users/owner/proj', '/Users/owner/.pi/x.jsonl')
    t.host.setLevel('read-only')
    t.sentByWindow(w.key, { type: 'prompt', message: '/opm-permissions read-only' })
    await tick()
    const c = t.conn()
    const id = t.host.remoteIdOf(w.key)!
    t.hub.emit('sending', w.key, { type: 'clone' })
    // Sent while Pi moves: it waits.
    const send = t.ask(c, { t: 'send', id: '1', session: id, text: 'go', mode: 'prompt' })
    await tick(5)
    expect(w.pi.inputs).toEqual([])
    w.pi.file = '/Users/owner/.pi/y.jsonl'
    t.hub.emit('sent', w.key, { type: 'clone' }, { ok: true, data: { cancelled: false } })
    await send
    expect(levels(w.pi)).toEqual(['/opm-permissions read-only', '/opm-permissions read-only', 'go'])
  })

  it('moved while remote control was off: the level is sent again before the phone can use it', async () => {
    const t = setup()
    hosts.push(t.host)
    const w = t.windowOpens('/Users/owner/proj', '/Users/owner/.pi/x.jsonl')
    t.sentByWindow(w.key, { type: 'prompt', message: '/opm-permissions read-only' })
    fork(t, w, '/Users/owner/.pi/y.jsonl')
    expect(w.pi.inputs).toEqual([])
    t.host.start()
    await tick()
    await t.ask(t.conn(), { t: 'send', id: '1', session: t.host.remoteIdOf(w.key)!, text: 'go', mode: 'prompt' })
    expect(levels(w.pi)).toEqual(['/opm-permissions read-only', '/opm-permissions read-only', 'go'])
  })

  it('a cancelled fork changes nothing the phone sees', async () => {
    const t = make()
    const { key, pi, id, c } = await watching(t)
    fork(t, { key, pi }, 'x', { ok: true, data: { cancelled: true } })
    await tick(5)
    expect(c.pushes.map((p) => p.t)).toEqual(['snapshot'])
    await t.ask(c, { t: 'send', id: '1', session: id, text: 'go', mode: 'prompt' })
    expect(pi.inputs.at(-1)?.message).toBe('go')
  })
})

describe("an extension of the owner's that forks or reloads Pi itself", () => {
  /** A Pi whose level can fall back, noting the level each message ran at. */
  function noting(pi: ScriptedPi): { level: string; ran: string[] } {
    const s = { level: 'read-only', ran: [] as string[] }
    const send = pi.send.bind(pi)
    pi.send = async (cmd, mark) => {
      const text = String(cmd.message ?? '')
      if (text.startsWith('/opm-permissions ')) s.level = text.split(' ')[1]
      else if (cmd.message !== undefined) s.ran.push(`${text} at ${s.level}`)
      return send(cmd, mark)
    }
    return s
  }

  it("a reload, which Pi doesn't tell of, never lets a message run at Pi's own default", async () => {
    const t = make()
    const { key, pi, id, c } = await watching(t)
    t.host.setLevel('read-only')
    t.sentByWindow(key, { type: 'prompt', message: '/opm-permissions read-only' })
    const s = noting(pi)
    for (const mode of ['prompt', 'steer', 'followUp'] as const) {
      s.level = 'ask' // reloaded, no event
      await t.ask(c, { t: 'send', id: mode, session: id, text: mode, mode })
    }
    expect(s.ran).toEqual(['prompt at read-only', 'steer at read-only', 'followUp at read-only'])
  })

  it('without our extension after it the message is refused, and the level taken later lets the phone in again', async () => {
    const t = make()
    const { key, pi, id, c } = await watching(t)
    pi.levels = false
    const send = (n: string): RemoteRequest => ({ t: 'send', id: n, session: id, text: n, mode: 'prompt' })
    expect((await t.fails(c, send('one'))).message).toMatch(/couldn't take the computer's permission level/)
    await t.fails(c, send('two'))
    expect(pi.inputs.map((x) => x.message)).toEqual(['/opm-permissions ask']) // tried once, not before every message
    pi.levels = true
    t.sentByWindow(key, { type: 'prompt', message: '/opm-permissions ask' })
    await t.ask(c, send('three'))
    expect(pi.inputs.at(-1)?.message).toBe('three')
  })

  it("a fork shows as another file when the window's command ends: the level goes in at once, and the phone moves along", async () => {
    const t = make()
    const w = t.windowOpens('/Users/owner/proj', '/Users/owner/.pi/x.jsonl')
    t.sentByWindow(w.key, { type: 'prompt', message: '/opm-permissions read-only' })
    await tick()
    const c = t.conn()
    const id = t.host.remoteIdOf(w.key)!
    await t.ask(c, { t: 'watch', id: '1', session: id })
    w.pi.file = t.sessions.get(w.key)!.sessionFile = '/Users/owner/.pi/y.jsonl' // ipc.ts asks get_state
    t.sentByWindow(w.key, { type: 'prompt', message: '/their-fork' })
    await tick(5)
    expect(levels(w.pi)).toEqual(['/opm-permissions read-only'])
    expect(c.pushes.map((p) => p.t)).toEqual(['snapshot', 'snapshot'])
    expect(t.host.remoteIdOf(w.key)).toBe(id)
  })

  it("the window's own level right after a fork, or any other command of its, is not taken for another move", async () => {
    const t = make()
    const w = t.windowOpens('/Users/owner/proj', '/Users/owner/.pi/x.jsonl')
    t.sentByWindow(w.key, { type: 'prompt', message: '/opm-permissions read-only' })
    await tick()
    const c = t.conn()
    await t.ask(c, { t: 'watch', id: '1', session: t.host.remoteIdOf(w.key)! })
    const level = (): void => t.sentByWindow(w.key, { type: 'prompt', message: '/opm-permissions read-only' })
    t.hub.emit('sending', w.key, { type: 'clone' })
    w.pi.file = t.sessions.get(w.key)!.sessionFile = '/Users/owner/.pi/y.jsonl'
    t.sentByWindow(w.key, { type: 'clone' }, { ok: true, data: { cancelled: false } })
    level()
    await tick(5)
    level()
    // Moved outside a command: the host learns it when the run settles, ipc.ts not yet.
    w.pi.file = '/Users/owner/.pi/z.jsonl'
    t.emit(w.key, { type: 'agent_settled' })
    await tick(5)
    const moves = levels(w.pi).length
    t.sentByWindow(w.key, { type: 'set_model', provider: 'fake', modelId: 'text-only' }, { ok: true, data: TEXT_MODEL })
    await tick(5)
    expect(moves).toBe(2) // the clone and the later move, each once
    expect(levels(w.pi)).toHaveLength(moves)
  })
})

describe('a Fork while the level is on its way to Pi', () => {
  it('the message was meant for the old conversation: it never goes, and one sent after goes at the level', async () => {
    const t = make()
    const { key, pi, id, c } = await watching(t)
    pi.hold.add('prompt')
    const failed = t.fails(c, { t: 'send', id: '1', session: id, text: 'old', mode: 'prompt' })
    await tick()
    t.hub.emit('sending', key, { type: 'clone' })
    expect(await failed).toMatchObject({ code: 'failed', message: expect.stringMatching(/another conversation.*wasn't sent/) })
    const send = t.ask(c, { t: 'send', id: '2', session: id, text: 'go', mode: 'prompt' })
    pi.hold.clear()
    pi.held.get('prompt')!()
    await tick(5)
    expect(levels(pi)).toEqual(['/opm-permissions ask'])
    t.hub.emit('sent', key, { type: 'clone' }, { ok: true, data: { cancelled: false } })
    await send
    expect(levels(pi).slice(-2)).toEqual(['/opm-permissions ask', 'go'])
    expect(levels(pi)).toHaveLength(4) // the first, one for the move, one for the message
  })
})

describe('an extension moves Pi while a message waits', () => {
  it('noticed when the command ends: the message never goes', async () => {
    const t = make()
    const w = t.windowOpens('/Users/owner/proj', '/Users/owner/.pi/x.jsonl')
    await tick()
    const c = t.conn()
    const id = t.host.remoteIdOf(w.key)!
    await t.ask(c, { t: 'watch', id: '0', session: id })
    t.sentByWindow(w.key, { type: 'prompt', message: '/opm-permissions ask' })
    w.pi.hold.add('prompt')
    const failed = t.fails(c, { t: 'send', id: '1', session: id, text: 'old', mode: 'prompt' })
    await tick()
    w.pi.hold.clear()
    t.sessions.get(w.key)!.sessionFile = '/Users/owner/.pi/y.jsonl'
    t.sentByWindow(w.key, { type: 'prompt', message: '/their-fork' }, { ok: true, data: { disposition: 'handled' } })
    w.pi.held.get('prompt')!()
    expect((await failed).message).toMatch(/another conversation.*wasn't sent/)
    await tick(5)
    expect(levels(w.pi)).not.toContain('old')
  })
})

it.each(['archive', 'delete', 'rename'] as const)('%s names the file its row shows, not one Pi went to since', async (t) => {
  const h = make()
  const w = h.windowOpens('/Users/owner/proj', '/Users/owner/.pi/x.jsonl')
  await tick()
  const c = h.conn()
  const id = h.host.remoteIdOf(w.key)!
  await h.ask(c, { t: 'watch', id: '0', session: id })
  h.sessions.get(w.key)!.sessionFile = '/Users/owner/.pi/y.jsonl' // the row hasn't heard yet
  await h.ask(c, { t, id: '1', session: id, name: 'N' } as RemoteRequest)
  expect(h.managed).toEqual([{ key: w.key, file: '/Users/owner/.pi/x.jsonl' }])
})

describe("a phone's messages to one session", () => {
  const go = (text: string, session: string, more: object = {}): RemoteRequest => ({ t: 'send', id: text, session, text, mode: 'prompt', ...more }) as RemoteRequest
  /** Every level answer waits until let go. */
  function slowLevels(pi: ScriptedPi): { next(): Promise<void> } {
    const waiting: (() => void)[] = []
    const send = pi.send.bind(pi)
    pi.send = async (cmd, mark) => {
      const r = send(cmd, mark)
      if (String(cmd.message).startsWith('/opm-permissions ')) await new Promise<void>((go) => waiting.push(go))
      return (await r) as never
    }
    return { next: async () => (waiting.shift()?.(), tick(1)) }
  }

  it('one that fails, for whatever reason, does not hold up the next', async () => {
    const t = make({ levelMs: 40 })
    const { pi, id, c } = await watching(t)
    pi.model = TEXT_MODEL
    t.sentByWindow([...t.sessions.keys()][0], { type: 'set_model' }, { ok: true, data: TEXT_MODEL })
    const png = { images: [{ data: 'iVBORw0KGgo=', mimeType: 'image/png' }] }
    const refused = t.fails(c, go('with an image', id, png))
    const second = t.ask(c, go('two', id))
    expect((await refused).message).toMatch(/doesn't take images/)
    await second
    // Pi never answers the level of the first: it fails in time, and one sent later goes at once.
    const l = slowLevels(pi)
    const late = t.fails(c, go('three', id))
    await tick(25)
    const next = t.ask(c, go('four', id))
    expect((await late).message).toMatch(/in time/)
    await tick(1)
    await l.next() // the old answer: too late for its message
    await l.next()
    await next
    expect(levels(pi).filter((m) => !String(m).startsWith('/'))).toEqual(['two', 'four'])
  })

  it('all waiting for a Pi that answers nothing fail in the one time limit, not one after another', async () => {
    const t = make({ levelMs: 40 })
    const { pi, id, c } = await watching(t)
    slowLevels(pi)
    const started = Date.now()
    await Promise.all(['a', 'b', 'c', 'd', 'e'].map((x) => t.fails(c, go(x, id))))
    expect(Date.now() - started).toBeLessThan(120)
    await tick(20)
    expect(levels(pi).filter((m) => !String(m).startsWith('/'))).toEqual([])
  })

  it('wait only for each other: not for another phone or another session', async () => {
    const t = make()
    const { pi, id, c } = await watching(t)
    const other = await watching(t)
    const l = slowLevels(pi)
    const first = t.ask(c, go('one', id))
    await t.ask(c, go('elsewhere', other.id))
    const phone2 = t.ask(t.conn('ph-2'), go('from another phone', id))
    await tick(1)
    expect(levels(pi)).toHaveLength(2) // both levels are on their way at once
    await l.next()
    await l.next()
    await Promise.all([first, phone2])
  })
})

describe('a Pi that does not answer the level', () => {
  const go = (id: string, session: string): RemoteRequest => ({ t: 'send', id, session, text: `go ${id}`, mode: 'prompt' })

  it('the phone hears so in time, the message never goes, not even when Pi answers later, and it can try again', async () => {
    const t = make({ levelMs: 30 })
    const { pi, id, c } = await watching(t)
    pi.hold.add('prompt')
    expect((await t.fails(c, go('1', id))).message).toMatch(/didn't confirm the computer's permission level in time/)
    pi.hold.clear()
    pi.held.get('prompt')!()
    await tick(5)
    expect(levels(pi)).toEqual(['/opm-permissions ask'])
    await t.ask(c, go('2', id))
    expect(levels(pi)).toEqual(['/opm-permissions ask', '/opm-permissions ask', 'go 2'])
  })

  it('off meanwhile: the request ends too, and nothing goes', async () => {
    const t = make({ levelMs: 30 })
    const { pi, id, c } = await watching(t)
    pi.hold.add('prompt')
    const failed = t.fails(c, go('1', id))
    await tick()
    t.host.stop()
    pi.held.get('prompt')!()
    await failed
    expect(levels(pi)).toEqual(['/opm-permissions ask'])
  })

  it('a saved session the phone opens is closed then', async () => {
    const t = make({ levelMs: 30, disk: [saved('a')] })
    const c = t.conn()
    const id = await idOf(t, c, 'a')
    t.onNextPi((pi) => pi.hold.add('prompt'))
    expect((await t.fails(c, { t: 'watch', id: '1', session: id })).message).toMatch(/couldn't take the computer's permission level/)
    expect(t.sessions.size).toBe(0)
  })
})

describe('real reasons (review 15)', () => {
  it('says why the sessions folder could not be read, and recovers', async () => {
    const cause = Object.assign(new Error("EACCES: permission denied, scandir '/Users/owner/.pi/agent/sessions'"), { code: 'EACCES' })
    const listFails = { error: new Error('Could not read the sessions folder /Users/owner/.pi/agent/sessions', { cause }) as Error | undefined }
    const t = make({ disk: [saved('a')], listFails })
    const c = t.conn()
    for (const req of [{ t: 'sessions', id: '1' }, { t: 'folders', id: '2' }, { t: 'watch', id: '3', session: 's-x' }] as const) {
      expect(await t.fails(c, req)).toMatchObject({ code: 'failed', message: "The computer couldn't read its sessions folder: permission denied (EACCES)." })
    }
    listFails.error = undefined
    expect(await idOf(t, c, 'a')).toMatch(/^s-/)
  })

  it('says why a conversation could not be read instead of showing an empty one, and tries again', async () => {
    const t = make({ disk: [saved('a')] })
    const c = t.conn()
    const id = await idOf(t, c, 'a')
    const pis: ScriptedPi[] = []
    t.onNextPi((pi) => (pi.fail.set('get_messages', 'Session file is damaged at line 3'), pis.push(pi)))
    const e = await t.fails(c, { t: 'watch', id: '1', session: id })
    expect(e).toMatchObject({ code: 'failed', message: "The conversation couldn't be read: Session file is damaged at line 3" })
    expect(c.pushes).toEqual([])
    pis[0].fail.clear()
    await t.ask(c, { t: 'watch', id: '2', session: id })
    expect(c.pushes.map((p) => p.t)).toEqual(['snapshot'])
    expect(t.starting.count).toBe(1)
  })
})

describe('dialogs already open when remote control is turned on (review 16)', () => {
  it('reach the phone in order, without those answered, settled or timed out before', async () => {
    const t = setup()
    hosts.push(t.host)
    const w = t.windowOpens()
    t.sentByWindow(w.key, { type: 'prompt', message: '/opm-permissions ask' })
    const ask = (id: string, extra: Record<string, unknown> = {}): void => t.emit(w.key, { type: 'extension_ui_request', id, method: 'confirm', title: id, message: '', ...extra })
    ask('before the run settled')
    t.emit(w.key, { type: 'agent_settled' })
    ask('answered')
    t.hub.emit('answered', w.key, 'answered')
    ask('timed out', { timeout: 10 })
    ask('first')
    await tick(20)
    w.pi.hold.add('get_state')
    t.host.start()
    await tick()
    // While the conversation is being read: one more comes, and one that came goes.
    ask('second')
    ask('gone again')
    t.hub.emit('answered', w.key, 'gone again')
    w.pi.held.get('get_state')!()
    const c = t.conn()
    const id = t.host.remoteIdOf(w.key)!
    await t.ask(c, { t: 'watch', id: '1', session: id })
    const snap = c.pushes[0]
    const dialogs = snap.t === 'snapshot' ? snap.dialogs : []
    expect(dialogs.map((d) => d.title)).toEqual(['first', 'second'])
    await t.ask(c, { t: 'answer', id: '2', session: id, dialog: dialogs[0].id, answer: { confirmed: true } })
    expect(w.pi.answers).toEqual([{ id: 'first', confirmed: true }])
  })
})
