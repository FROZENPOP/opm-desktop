// The host's side of each request, with a scripted Pi and the window's open path faked: slash commands never reach Pi,
// a session the phone opens takes the window's level first, dialogs answered on either side, start/models/setModel,
// changes and images per session, and reconnects that replay or snapshot.
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it } from 'vitest'
import type { ExitInfo, ExtensionUiResponse, OpenOptions, PiEvent, RpcCommandInput, RpcResult, SessionKey, SessionSummary } from '../../shared/ipc'
import type { RemotePush, RemoteRequest } from '../../shared/remote'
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
        return ok({ model: this.model, sessionFile: undefined, isStreaming: false })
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

type Conn = Connection & { pushes: RemotePush[] }

function fakeConn(id = 1): Conn {
  const pushes: RemotePush[] = []
  return {
    id,
    phone: { id: 'ph-1', name: 'iPhone', tokenHash: 'x', pairedAt: 0 },
    wantsSessions: false,
    lagging: false,
    pushes,
    push: (json) => void pushes.push(JSON.parse(json) as RemotePush)
  }
}

interface SetupOptions {
  disk?: SessionSummary[]
  folders?: string[]
  openFails?: string
}

interface Harness {
  host: RemoteHost
  hub: EventEmitter<HubEvents>
  sessions: Map<SessionKey, { pi: ScriptedPi; cwd: string }>
  window: { opened: { key: string; cwd: string; sessionFile?: string }[]; settled: string[]; models: unknown[] }
  folders: Set<string>
  answered: Set<string>
  conn(): Conn
  ask(c: Connection, req: RemoteRequest): Promise<unknown>
  fails(c: Connection, req: RemoteRequest): Promise<RemoteError>
  emit(key: string, e: PiEvent): void
  sentByWindow(key: string, cmd: RpcCommandInput, r?: RpcResult<unknown>): void
  windowOpens(cwd?: string): { key: string; pi: ScriptedPi }
  onNextPi(f: (pi: ScriptedPi) => void): void
}

function setup(opts: SetupOptions = {}): Harness {
  const hub = new EventEmitter<HubEvents>()
  const sessions = new Map<SessionKey, { pi: ScriptedPi; cwd: string }>()
  const answered = new Set<string>()
  const window = { opened: [] as { key: string; cwd: string; sessionFile?: string }[], settled: [] as string[], models: [] as unknown[] }
  const conns: (Connection & { pushes: RemotePush[] })[] = []
  let nextKey = 1
  const folders = new Set(opts.folders ?? ['/Users/owner/proj', '/Users/owner/other'])
  /** Sets up the next Pi the open path makes, before it is used. */
  let nextPi: (pi: ScriptedPi) => void = () => {}
  const deps: HostDeps = {
    hub,
    get: (key) => sessions.get(key),
    keys: () => [...sessions.keys()],
    async open(o: OpenOptions, onOpened) {
      if (opts.openFails) throw new Error(opts.openFails)
      const key = `k${nextKey++}`
      const pi = new ScriptedPi()
      nextPi(pi)
      sessions.set(key, { pi, cwd: o.cwd })
      hub.emit('opened', key)
      onOpened?.(key)
      return { key }
    },
    async close(key) {
      if (sessions.delete(key)) hub.emit('closed', key)
    },
    claimAnswer: (key, id) => !answered.has(`${key}:${id}`) && (answered.add(`${key}:${id}`), true),
    listSessions: async () => ({ sessions: opts.disk ?? [], unreadable: 0 }),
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
  const windowOpens = (cwd = '/Users/owner/proj'): { key: string; pi: ScriptedPi } => {
    const key = `w${nextKey++}`
    const pi = new ScriptedPi()
    sessions.set(key, { pi, cwd })
    hub.emit('opened', key)
    return { key, pi }
  }
  const conn = (): Connection & { pushes: RemotePush[] } => {
    const c = fakeConn(conns.length + 1)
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
  const emit = (key: string, e: PiEvent): void => void hub.emit('event', key, e)
  const sentByWindow = (key: string, cmd: RpcCommandInput, r: RpcResult<unknown> = { ok: true, data: { disposition: 'handled' } }): void => void hub.emit('sent', key, cmd, r)
  return { host, hub, sessions, window, folders, conn, ask, fails, emit, sentByWindow, windowOpens, answered, onNextPi: (f) => void (nextPi = f) }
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
    expect(pi.inputs.map((x) => [x.type, x.message])).toEqual([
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
      { type: 'prompt', message: '/opm-permissions read-only' },
      { type: 'prompt', message: 'go on' }
    ])
  })

  it('follows the newest level the window sent', async () => {
    const t = make({ disk })
    const w = t.windowOpens()
    t.sentByWindow(w.key, { type: 'prompt', message: '/opm-permissions full' })
    t.sentByWindow(w.key, { type: 'prompt', message: '/opm-permissions ask' })
    // A level Pi refused, or took as a prompt for the model, is not the window's level; nor is an unknown one.
    t.sentByWindow(w.key, { type: 'prompt', message: '/opm-permissions full' }, { ok: true, data: { disposition: 'started' } })
    t.sentByWindow(w.key, { type: 'prompt', message: '/opm-permissions everything' })
    t.sentByWindow(w.key, { type: 'prompt', message: '/opm-permissions full' }, { ok: false, error: 'no' })
    const pis: ScriptedPi[] = []
    t.onNextPi((pi) => pis.push(pi))
    const c = t.conn()
    const { sessions } = (await t.ask(c, { t: 'sessions', id: '1' })) as { sessions: { id: string; title: string }[] }
    await t.ask(c, { t: 'watch', id: '2', session: sessions.find((x) => x.title === 'Fix the build')!.id })
    expect(pis[0].inputs).toEqual([{ type: 'prompt', message: '/opm-permissions ask' }])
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

  it('takes the level the window told main over any seen in passing, before or after; only the four levels count', async () => {
    const t = make({ disk })
    const w = t.windowOpens()
    t.sentByWindow(w.key, { type: 'prompt', message: '/opm-permissions full' })
    t.host.setLevel('auto-edit')
    t.sentByWindow(w.key, { type: 'prompt', message: '/opm-permissions full' })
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
    expect(pis[0].inputs.map((x) => x.message)).toEqual(['/opm-permissions full', '/opm-permissions read-only', 'go'])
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
      { id: 'f-1', name: 'other', path: '~/other', lastUsed: 3000 },
      { id: 'f-2', name: 'proj', path: '~/proj', lastUsed: 2000 }
    ])
    const { models } = (await t.ask(c, { t: 'models', id: '2' })) as { models: { id: string; name: string }[] }
    const textOnly = models.find((m) => m.name === 'Fake Model')!.id
    const pis: ScriptedPi[] = []
    t.onNextPi((pi) => pis.push(pi))
    const { session } = (await t.ask(c, { t: 'start', id: '3', folder: 'f-2', model: textOnly })) as { session: string }
    expect(session).toMatch(/^s-\d+$/)
    expect(t.window.opened.at(-1)).toEqual({ key: expect.any(String), cwd: '/Users/owner/proj', sessionFile: undefined })
    expect(pis[0].inputs).toEqual([
      { type: 'prompt', message: '/opm-permissions read-only' },
      { type: 'set_model', provider: 'fake', modelId: 'fake-model' }
    ])
    expect(t.window.models).toEqual([FAKE_MODEL])

    for (const folder of ['f-99', '/Users/owner/proj', '../etc', 'f-0']) expect((await t.fails(c, { t: 'start', id: '4', folder })).code).toBe('not-found')
    t.folders.delete('/Users/owner/other')
    expect((await t.fails(c, { t: 'start', id: '5', folder: 'f-1' })).code).toBe('not-found')
    expect((await t.fails(c, { t: 'start', id: '6', folder: 'f-2', model: 'm-99' })).code).toBe('not-found')
    expect(t.window.opened).toHaveLength(1)
  })

  it('closes a new session whose model could not be chosen', async () => {
    const t = make({ disk })
    const c = t.conn()
    await t.ask(c, { t: 'folders', id: '1' })
    const { models } = (await t.ask(c, { t: 'models', id: '2' })) as { models: { id: string }[] }
    t.onNextPi((pi) => pi.fail.set('set_model', 'No API key for fake'))
    const e = await t.fails(c, { t: 'start', id: '3', folder: 'f-1', model: models[0].id })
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
      ['src/a.ts', 2],
      ['src/b.ts', 1]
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
    expect((await t.fails(c, { t: 'send', id: '2', session: id, text: 'hi', mode: 'prompt' })).code).toBe('not-found')
  })
})
