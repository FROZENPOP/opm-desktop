// Renaming, archiving and deleting through the real registerIpc, sessions folder and remote host, with Electron and Pi
// faked: from two phones and the window, on open and closed sessions, and at the same moment as a message.
import { EventEmitter } from 'node:events'
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Channels, type SessionChange, type SessionKey, type SessionList, type PiEvent } from '../../shared/ipc'
import type { BeforeEndRun } from '../pi/pi-process'
import type { RemotePush, RemoteRequest, RemoteSession } from '../../shared/remote'
import { RemoteHost } from './host'
import { parseRequest } from './requests'
import type { Connection } from './server'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  startPi: vi.fn(),
  userData: '',
  /** Runs just before a file is saved, and between a listing and its use. */
  saving: undefined as (() => void) | undefined,
  listed: undefined as (() => Promise<void>) | undefined,
  toWindow: [] as [string, ...unknown[]][]
}))
vi.mock('electron', () => ({
  app: { getPath: () => h.userData, quit: vi.fn() },
  BrowserWindow: class {},
  Notification: class {
    on = vi.fn()
    show = vi.fn()
    close = vi.fn()
  },
  clipboard: {},
  shell: { trashItem: () => Promise.reject(new Error('a test reached the real Trash')) },
  dialog: {},
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => h.handlers.set(channel, fn) }
}))
vi.mock('../atomic', async (original) => {
  const real = await original<typeof import('../atomic')>()
  return { writeAtomic: (path: string, data: string) => (h.saving?.(), real.writeAtomic(path, data)) }
})
vi.mock('../voice', () => ({ voiceStatus: vi.fn(), transcribe: vi.fn() }))
vi.mock('../env', () => ({ getEnvironment: vi.fn() }))
vi.mock('../pi/pi-process', () => ({ startPi: h.startPi }))

type Command = { type: string; message?: string; name?: string; images?: unknown[] }
interface FakePi extends EventEmitter {
  file: string
  sent: { type: string; message?: string; name?: string }[]
  /** How long each kind of reply takes; a prompt's run lasts until `end`. */
  slow: Record<string, number>
  /** Replies at once, without a timer: a thousand of those take 15 s on Windows. */
  quick?: boolean
  closed: boolean
  /** What clear_queue answers, and whether Pi dies on an abort. */
  queue?: unknown
  dies?: boolean
  /** An event right behind the next get_state's answer. */
  behind?: PiEvent
  /** Doesn't say which file it is on. */
  mute?: boolean
  /** Runs just before and just after it takes a new name. */
  naming?: { before?(): void; after?(): void }
  exit?: object
  take(cmd: Command, mark?: () => void): Promise<unknown>
  emitPi(e: { type: string; [k: string]: unknown }): void
  end(): void
}
let pis: FakePi[] = []
let dir: string
let root: string
let trash: (path: string) => Promise<void>
let archiveFile: string
const cwd = process.cwd()

const { registerIpc, closeAll } = await import('../ipc')
const window = { isDestroyed: () => false, isFocused: () => true, webContents: { send: (...a: [string, ...unknown[]]) => h.toWindow.push(a) } }
// Each test is an app of its own: the archive is read again, as after a restart.
const boot = (): ReturnType<typeof registerIpc> => {
  // The app registers once: what an earlier test registered would act on this one's sessions too.
  access?.hub.removeAllListeners()
  return registerIpc(() => window as never, undefined, undefined, undefined, (p) => trash(p))
}
let access: ReturnType<typeof registerIpc>
const ipc = <T>(channel: string, ...args: unknown[]): Promise<T> => Promise.resolve(h.handlers.get(channel)!({}, ...args)) as Promise<T>
/** Opens it and sends the permission level, as the window does. */
const windowOpens = async (sessionFile?: string): Promise<SessionKey> => {
  const { key } = await ipc<{ key: SessionKey }>(Channels.open, { cwd, sessionFile })
  await windowSends(key, '/opm-permissions ask')
  return key
}
const windowSends = (key: SessionKey, message: string, type = 'prompt'): Promise<{ ok: boolean }> => ipc(Channels.send, key, { type, message })
const listed = async (): Promise<Record<string, boolean>> =>
  Object.fromEntries((await ipc<SessionList>(Channels.listSessions)).sessions.map((s) => [basename(s.file), s.archived === true]))
const changes = (): SessionChange[] => h.toWindow.filter(([c]) => c === Channels.sessionChanged).map(([, c]) => c as SessionChange)

function session(name: string, folder = 'proj'): string {
  mkdirSync(join(root, folder), { recursive: true })
  const file = join(root, folder, name)
  const lines = [{ type: 'session', version: 3, id: name, cwd }, { type: 'message', id: 'u1', parentId: null, message: { role: 'user', content: `About ${name}` } }]
  writeFileSync(file, lines.map((l) => JSON.stringify(l) + '\n').join(''))
  return file
}

const messagesIn = (file: string): unknown[] =>
  !existsSync(file) ? [] : readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { message?: unknown }).flatMap((e) => (e.message ? [e.message] : []))

const nameIn = (file: string): string | undefined =>
  !existsSync(file) ? undefined : readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { type: string; name?: string }).findLast((e) => e.type === 'session_info')?.name

type Phone = Connection & { pushes: RemotePush[] }
type Ask = RemoteRequest extends infer R ? (R extends { id: string } ? Omit<R, 'id'> : never) : never
interface Remote {
  host: RemoteHost
  phones: Phone[]
  ask<T = unknown>(req: Ask, phone?: number): Promise<T>
  /** The error code, or 'ok'. */
  code(req: Ask, phone?: number): Promise<string>
  id(file: string): Promise<string>
}
const hosts: RemoteHost[] = []
function remote(): Remote {
  const phones = [1, 2].map((n): Phone => {
    const pushes: RemotePush[] = []
    return { id: n, phone: { id: `p${n}`, name: 'p', tokenHash: '', pairedAt: 0 }, wantsSessions: false, lagging: false, pushes, push: (j) => pushes.push(JSON.parse(j) as RemotePush) > 0 }
  })
  const host = new RemoteHost({
    ...access,
    listSessions: async () => {
      const list = await access.manage.list()
      await h.listed?.()
      return list
    },
    isFolder: () => true,
    fallbackModels: async () => [],
    home: '/home',
    connections: () => phones,
    window: { opened: () => {}, dialogSettled: () => {}, model: () => {} }
  })
  host.start()
  host.setLevel('ask')
  hosts.push(host)
  // In the app the host is there before any session, and hears each one take its level.
  for (const key of access.keys()) void windowSends(key, '/opm-permissions ask')
  let n = 0
  const ask = async <T>(req: Ask, phone = 0): Promise<T> => {
    const parsed = parseRequest(JSON.stringify({ ...req, id: `r${n++}` }))
    if (!parsed.ok) throw Object.assign(new Error(parsed.message), { code: 'invalid' })
    return (await host.handle(phones[phone], parsed.req)) as T
  }
  return {
    host,
    phones,
    ask,
    code: (req, phone) => ask(req, phone).then(() => 'ok', (e: { code?: string }) => e.code ?? String(e)),
    async id(file) {
      const { sessions } = await ask<{ sessions: RemoteSession[] }>({ t: 'sessions' })
      const s = sessions.find((x) => x.title.includes(basename(file)))
      if (!s) throw new Error(`${file} isn't listed`)
      return s.id
    }
  }
}
/** The last list this phone was sent. */
const lastList = (p: Phone): RemoteSession[] | undefined => p.pushes.flatMap((x) => (x.t === 'sessions' ? [x.sessions] : [])).at(-1)
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

beforeEach(async () => {
  await closeAll()
  dir = mkdtempSync(join(tmpdir(), 'opm-manage-'))
  root = join(dir, 'sessions')
  h.userData = dir
  h.saving = h.listed = undefined
  archiveFile = join(dir, 'opm-archive.json')
  mkdirSync(root)
  mkdirSync(join(dir, 'trash'))
  vi.stubEnv('PI_CODING_AGENT_SESSION_DIR', root)
  trash = async (p) => renameSync(p, join(dir, 'trash', basename(p)))
  h.toWindow = []
  pis = []
  h.startPi.mockReset().mockImplementation(async (_cwd: string, file: string | undefined, opts: { onSpawn?: (p: unknown) => void }) => {
    const pi = new EventEmitter() as FakePi
    pis.push(pi)
    let ending: (() => void) | undefined
    Object.assign(pi, {
      file: file ?? join(root, 'proj', `new-${pis.length}.jsonl`),
      sent: [],
      slow: {},
      closed: false,
      exit: undefined,
      respondExtensionUi: vi.fn(),
      emitPi: (e: object) => pi.emit('event', e),
      end: () => ending?.(),
      close: async (_ms?: number, first?: BeforeEndRun) => {
        if (first) await Promise.race([first.done.catch(() => {}), sleep(50).then(() => first.late())])
        pi.closed = true
        await sleep(pi.slow.close ?? 1)
        if (pi.exit) return
        pi.exit = { code: 0, signal: null, stderrTail: '' }
        pi.emit('exit', pi.exit)
      },
      send: async (cmd: Command, mark?: () => void) => {
        if (pi.closed) return { ok: false, error: 'Pi has exited.' }
        pi.emit('sent', cmd)
        const r = await pi.take(cmd, mark)
        pi.emit('answer', cmd, r, false)
        return r
      },
      take: async (cmd: Command, mark?: () => void) => {
        const level = cmd.message?.startsWith('/opm-permissions ')
        if (!level && !cmd.type.startsWith('get_')) pi.sent.push(cmd)
        if (!pi.quick) await sleep(pi.slow[level ? 'level' : cmd.type] ?? 0)
        switch (cmd.type) {
          case 'get_state':
            mark?.()
            if (pi.behind) {
              const news = pi.behind
              pi.behind = undefined
              pi.emitPi(news)
            }
            return pi.mute ? { ok: false, error: 'no' } : { ok: true, data: { sessionFile: pi.file, sessionName: nameIn(pi.file) } }
          case 'steer':
          case 'follow_up': {
            // As in Pi: the news of the queue before the answer. Here nothing takes it from the queue by itself.
            const held = (pi.queue ??= { steering: [], followUp: [] }) as Record<string, string[]>
            held[cmd.type === 'steer' ? 'steering' : 'followUp'].push(cmd.message!)
            pi.emitPi({ type: 'queue_update', ...held })
            return { ok: true, data: { disposition: 'queued' } }
          }
          case 'get_messages':
            return { ok: true, data: { messages: messagesIn(pi.file) } }
          case 'clear_queue': {
            const held = pi.queue
            pi.queue = undefined
            pi.emitPi({ type: 'queue_update', steering: [], followUp: [] })
            return { ok: true, data: held }
          }
          case 'abort':
            return pi.dies ? Promise.reject(new Error('Pi has exited.')) : { ok: true }
          case 'set_session_name':
            pi.naming?.before?.()
            if (existsSync(pi.file)) appendFileSync(pi.file, JSON.stringify({ type: 'session_info', id: 'n', name: cmd.name }) + '\n')
            pi.emitPi({ type: 'session_info_changed', name: cmd.name })
            pi.naming?.after?.()
            return { ok: true }
          case 'prompt': {
            if (level || cmd.message?.startsWith('/quiet')) return { ok: true, data: { disposition: 'handled' } }
            mkdirSync(dirname(pi.file), { recursive: true })
            appendFileSync(pi.file, JSON.stringify({ type: 'message', id: 'm', message: { role: 'user', content: cmd.message } }) + '\n')
            // As in Pi: the answer first, then the run.
            setTimeout(() => {
              pi.emitPi({ type: 'agent_start' })
              ending = () => pi.emitPi({ type: 'agent_settled' })
              if (cmd.message === 'short') ending()
            }, 1)
            return { ok: true, data: { disposition: 'started' } }
          }
          default:
            return { ok: true }
        }
      }
    })
    opts.onSpawn?.(pi)
    await sleep(1)
    return pi
  })
  access = boot()
})
afterEach(() => {
  for (const x of hosts.splice(0)) x.stop()
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

describe('from the phone', () => {
  it('archives and brings back a closed session; the other phone and the window hear at once, and asking twice does no harm', async () => {
    const [a, b] = [session('a.jsonl'), session('b.jsonl')]
    const r = remote()
    const id = await r.id(a)
    await r.ask({ t: 'sessions' }, 1)
    expect(await Promise.all([r.code({ t: 'archive', session: id }), r.code({ t: 'archive', session: id }, 1)])).toEqual(['ok', 'ok'])
    expect(changes()).toEqual([{ file: a, key: undefined, what: 'archived' }])
    // Within the pause that collects changes, and not only after the 3 s the list is kept for.
    await vi.waitFor(() => expect(r.phones.map((p) => lastList(p)?.find((s) => s.id === id)?.archived)).toEqual([true, true]), { timeout: 1000 })
    expect(await listed()).toEqual({ 'a.jsonl': true, 'b.jsonl': false })
    expect(existsSync(b)).toBe(true)

    expect([await r.code({ t: 'unarchive', session: id }), await r.code({ t: 'unarchive', session: id })]).toEqual(['ok', 'ok'])
    expect(changes().slice(1)).toEqual([{ file: a, key: undefined, what: 'unarchived' }])
    await vi.waitFor(() => expect(r.phones.map((p) => lastList(p)?.find((s) => s.id === id)?.archived)).toEqual([undefined, undefined]), { timeout: 1000 })
  })

  it('deletes a closed session to the Trash; asked again it answers the same, and a restored one can be deleted again', async () => {
    const a = session('a.jsonl')
    const r = remote()
    const id = await r.id(a)
    await r.ask({ t: 'sessions' }, 1)
    expect(await Promise.all([r.code({ t: 'delete', session: id }), r.code({ t: 'delete', session: id }), r.code({ t: 'delete', session: id })])).toEqual(['ok', 'ok', 'ok'])
    expect([existsSync(a), readdirSync(join(dir, 'trash'))]).toEqual([false, ['a.jsonl']])
    expect(changes()).toEqual([{ file: a, key: undefined, what: 'deleted' }])
    await vi.waitFor(() => expect(r.phones.map((p) => lastList(p)?.length)).toEqual([0, 0]), { timeout: 1000 })
    expect(await r.code({ t: 'delete', session: id })).toBe('ok')
    expect(await r.code({ t: 'archive', session: id })).toBe('not-found')
    renameSync(join(dir, 'trash', 'a.jsonl'), a)
    expect(await r.code({ t: 'delete', session: id })).toBe('ok')
    expect(existsSync(a)).toBe(false)
  })

  it.each(['archive', 'delete'] as const)('%s closes an open quiet session; both watching phones and the window hear it', async (t) => {
    const a = session('a.jsonl')
    const key = await windowOpens(a)
    const r = remote()
    const id = await r.id(a)
    for (const p of [0, 1]) await r.ask({ t: 'watch', session: id }, p)
    for (const p of r.phones) p.watching = id
    expect(await r.code({ t, session: id })).toBe('ok')
    expect(access.keys()).toEqual([])
    expect(pis[0].closed).toBe(true)
    for (const p of r.phones) expect(p.pushes.filter((x) => x.t === 'ended')).toEqual([{ t: 'ended', session: id, message: t === 'archive' ? 'This session was archived.' : 'This session is being deleted.' }])
    expect(changes()).toEqual([{ file: a, key, what: t === 'archive' ? 'archived' : 'deleted' }])
    // The window drops it: it isn't also told that Pi stopped.
    await sleep(10)
    expect(h.toWindow.filter(([c]) => c === Channels.exit)).toEqual([])
    expect([existsSync(a), (await listed())['a.jsonl']]).toEqual(t === 'archive' ? [true, true] : [false, undefined])
    if (t === 'archive') expect(await r.id(a)).toBe(id)
  })

  it('renames a closed session in its file, and an open one through its Pi', async () => {
    const [a, b] = [session('a.jsonl'), session('b.jsonl')]
    const r = remote()
    const [ia, ib] = [await r.id(a), await r.id(b)]
    const key = await windowOpens(b)
    await r.ask({ t: 'rename', session: ia, name: '  First\r\nname\t ' })
    await r.ask({ t: 'rename', session: ib, name: 'Second' })
    expect(readFileSync(a, 'utf8')).toContain('"name":"First name"')
    expect(pis[0].sent).toEqual([{ type: 'set_session_name', name: 'Second' }])
    expect(changes()).toEqual([
      { file: a, key: undefined, what: 'renamed', name: 'First name' },
      { file: b, key, what: 'renamed', name: 'Second' }
    ])
    await vi.waitFor(() => expect(lastList(r.phones[0])?.map((s) => s.title).sort()).toEqual(['First name', 'Second']), { timeout: 1000 })
    expect(await r.code({ t: 'rename', session: ia, name: 'First name' })).toBe('ok')
  })

  it('a name is one line of 1 to 200 characters', async () => {
    const r = remote()
    const id = await r.id(session('a.jsonl'))
    const rename = (name: unknown): Promise<string> => r.code({ t: 'rename', session: id, name } as Ask)
    expect([await rename(''), await rename(' \n '), await rename('é'.repeat(201)), await rename(7), await rename(undefined)]).toEqual(Array(5).fill('invalid'))
    expect([await rename('🙂'.repeat(200)), await rename(`  ${'x'.repeat(200)}  `)]).toEqual(['ok', 'ok'])
  })

  it('a session with nothing said in it has no file: delete closes it, archive says so and leaves it open', async () => {
    const key = await windowOpens()
    const r = remote()
    await vi.waitFor(() => expect(r.host.remoteIdOf(key)).toBeDefined())
    const id = r.host.remoteIdOf(key)!
    await expect(r.ask({ t: 'archive', session: id })).rejects.toMatchObject({ code: 'failed', message: 'Send a message first.' })
    expect(access.keys()).toEqual([key])
    expect(await r.code({ t: 'delete', session: id })).toBe('ok')
    expect(access.keys()).toEqual([])
    expect(changes()).toMatchObject([{ key, what: 'deleted' }])
    expect(await r.code({ t: 'delete', session: id })).toBe('ok')
  })

  it('an id it never had, and a file that is no session of this folder, are refused', async () => {
    const r = remote()
    for (const t of ['archive', 'unarchive', 'delete'] as const) expect(await r.code({ t, session: '../../etc/passwd' })).toBe('not-found')
    // An extension took Pi to a file outside the sessions folder.
    const key = await windowOpens()
    const outside = join(dir, 'notes.jsonl')
    writeFileSync(outside, 'mine')
    await vi.waitFor(() => expect(pis[0].file).toBeDefined())
    pis[0].file = outside
    await access.manage.learn(key)
    for (const t of ['archive', 'delete'] as const) expect(await r.code({ t, session: r.host.remoteIdOf(key)! })).toBe('failed')
    expect([existsSync(outside), access.keys(), readdirSync(join(dir, 'trash'))]).toEqual([true, [key], []])
  })

  it('nothing takes effect once remote control is off or the phone removed', async () => {
    for (const end of ['stop', 'removed'] as const) {
      const a = session(`${end}.jsonl`)
      await windowOpens(a)
      const r = remote()
      const id = await r.id(a)
      const asked = [r.code({ t: 'delete', session: id }), r.code({ t: 'archive', session: id }), r.code({ t: 'rename', session: id, name: 'x' })]
      if (end === 'stop') r.host.stop()
      else r.host.removed('p1')
      expect(await Promise.all(asked)).toEqual(['failed', 'failed', 'failed'])
      expect([existsSync(a), pis.at(-1)!.closed, pis.at(-1)!.sent, (await listed())[`${end}.jsonl`]]).toEqual([true, false, [], false])
    }
  })
})

describe('busy', () => {
  /** What keeps a session busy, and what ends it. */
  const reasons: [string, (key: SessionKey, r: Remote, id: string) => Promise<() => void> | (() => void)][] = [
    ['a run', async (key) => (await windowSends(key, 'work'), await sleep(5), () => pis[0].end())],
    ['a prompt Pi has taken, before its run begins', async (key) => (await windowSends(key, 'work'), () => void setTimeout(() => pis[0].end(), 5))],
    ['a run waiting for a retry', () => (pis[0].emitPi({ type: 'agent_start' }), pis[0].emitPi({ type: 'agent_end', messages: [], willRetry: true }), pis[0].emitPi({ type: 'auto_retry_start', attempt: 1 }), () => pis[0].emitPi({ type: 'agent_settled' }))],
    ['compaction by itself', () => (pis[0].emitPi({ type: 'compaction_start' }), () => pis[0].emitPi({ type: 'compaction_end' }))],
    ['a question', () => (pis[0].emitPi({ type: 'extension_ui_request', id: 'q', method: 'confirm', title: 'Sure?' }), () => void ipc(Channels.respondExtensionUi, access.keys()[0], { id: 'q', confirmed: true }))],
    ['a question that times out', () => (pis[0].emitPi({ type: 'extension_ui_request', id: 'q', method: 'input', title: 'Name?', timeout: 40 }), () => {})],
    ['a message of the window on its way', (key) => ((pis[0].slow.prompt = 30), void windowSends(key, 'short'), () => {})],
    [
      'a command of the window on its way',
      async (key) => {
        const { take } = pis[0]
        let answer = (): void => {}
        const answered = new Promise<void>((r) => (answer = r))
        pis[0].take = async (cmd, mark) => (cmd.type === 'compact' && (await answered), take(cmd, mark))
        const had = new Promise((r) => pis[0].on('sent', (cmd: Command) => cmd.type === 'compact' && r(undefined)))
        void ipc(Channels.send, key, { type: 'compact' })
        await had
        return answer
      }
    ],
    ['a message of a phone that waits for the level', (_key, r, id) => ((pis[0].slow.level = 30), void r.ask({ t: 'send', session: id, text: 'short', mode: 'prompt' }, 1), () => {})],
    ['a message of a phone on its way', async (_key, r, id) => ((pis[0].slow.prompt = 300), void r.ask({ t: 'send', session: id, text: 'short', mode: 'prompt' }, 1), await vi.waitFor(() => expect(pis[0].sent).toHaveLength(1)), () => {})]
  ]
  it.each(reasons)('%s', async (_what, begin) => {
    const a = session('a.jsonl')
    const key = await windowOpens(a)
    const r = remote()
    const id = await r.id(a)
    await r.ask({ t: 'watch', session: id }, 1)
    const end = await begin(key, r, id)
    expect([await r.code({ t: 'archive', session: id }), await r.code({ t: 'delete', session: id })]).toEqual(['busy', 'busy'])
    expect([access.keys(), pis[0].closed, existsSync(a), (await listed())['a.jsonl'], changes()]).toEqual([[key], false, true, false, []])
    end()
    await vi.waitFor(async () => expect(await r.code({ t: 'archive', session: id })).toBe('ok'))
    expect(access.keys()).toEqual([])
  })

  // Not a message, which would bring it back by itself.
  it('work that begins while the archive is being saved: it stays open and is not put away', async () => {
    const a = session('a.jsonl')
    const key = await windowOpens(a)
    const r = remote()
    const id = await r.id(a)
    h.saving = () => {
      h.saving = undefined
      pis[0].emitPi({ type: 'compaction_start' })
    }
    expect(await r.code({ t: 'archive', session: id })).toBe('busy')
    expect([h.saving, access.keys(), pis[0].closed, await listed(), changes()]).toEqual([undefined, [key], false, { 'a.jsonl': false }, []])
  })

  it('a rename is taken while it works', async () => {
    const a = session('a.jsonl')
    const key = await windowOpens(a)
    const r = remote()
    const id = await r.id(a)
    await windowSends(key, 'work')
    expect(await r.code({ t: 'rename', session: id, name: 'N' })).toBe('ok')
  })

  // Both sides of the race, at every distance: the message goes and the session stays, or the session goes and the
  // message was refused.
  it.each(['archive', 'delete'] as const)('a message at the same moment as %s: never both', async (t) => {
    const r = remote()
    const seen = new Set<string>()
    for (let n = 0; n < 60; n++) {
      const a = session(`s${n}.jsonl`)
      const key = await windowOpens(a)
      const pi = pis.at(-1)!
      const id = await r.id(a)
      await r.ask({ t: 'watch', session: id }, 1)
      const byPhone = n % 2 === 0
      const say = async (): Promise<boolean> => (byPhone ? (await r.code({ t: 'send', session: id, text: 'work', mode: 'prompt' }, 1)) === 'ok' : (await windowSends(key, 'work')).ok)
      const go = (): Promise<string> => r.code({ t, session: id })
      const gap = [0, 1, 3, 8, 15][n % 5]
      const later = async <T>(f: () => Promise<T>): Promise<T> => (gap ? sleep(gap) : Promise.resolve()).then(f)
      const [said, went] = n % 4 < 2 ? await Promise.all([say(), later(go)]) : await Promise.all([later(say), go()])
      await sleep(5)
      const ran = pi.sent.some((c) => c.type === 'prompt')
      expect({ n, said, went, ran, open: access.keys().includes(key), file: existsSync(a), away: (await listed())[`s${n}.jsonl`] ?? false }).toEqual(
        went === 'ok'
          ? { n, said: false, went, ran: false, open: false, file: t === 'archive', away: t === 'archive' }
          : { n, said: true, went: 'busy', ran: true, open: true, file: true, away: false }
      )
      seen.add(went)
      if (access.get(key)) await ipc(Channels.close, key)
    }
    expect([...seen].sort()).toEqual(['busy', 'ok']) // both happened, or this tested nothing
  }, 30_000)
})

// An extension can take Pi to another session at any time, and Pi says nothing of it.
describe('Pi went to another session unseen', () => {
  const setUp = async (): Promise<{ a: string; b: string; key: SessionKey; r: Remote; id: string; pi: FakePi; message(req: Ask): Promise<string> }> => {
    const [a, b] = [session('a.jsonl'), session('b.jsonl')]
    const key = await windowOpens(a)
    const r = remote()
    const id = await r.id(a)
    await r.ask({ t: 'watch', session: id })
    return { a, b, key, r, id, pi: pis[0], message: (req) => r.ask(req).then(() => 'ok', (e: Error) => e.message) }
  }
  const trashed = (): string[] => readdirSync(join(dir, 'trash'))
  const names = (file: string): boolean => readFileSync(file, 'utf8').includes('session_info')

  it.each(['archive', 'delete', 'rename'] as const)('%s changes nothing while the row shows the old one, and the row then shows the new one', async (t) => {
    const { a, b, key, r, id, pi, message } = await setUp()
    pi.file = b
    expect(await message({ t, session: id, name: 'N' } as Ask)).toBe('This session went on in another conversation, so nothing was changed. Look at it again first.')
    expect([existsSync(a), existsSync(b), names(a), names(b), trashed(), pi.closed, access.keys(), await listed()]).toEqual([true, true, false, false, [], false, [key], { 'a.jsonl': false, 'b.jsonl': false }])
    expect(access.get(key)?.sessionFile).toBe(b)
    expect((await r.ask<{ sessions: RemoteSession[] }>({ t: 'sessions' })).sessions.filter((s) => s.open).map((s) => s.id)).toEqual([id])
  })

  it.each(['archive', 'delete', 'rename'] as const)('%s acts on the new one once a run of it has shown there', async (t) => {
    const { a, b, r, id, pi } = await setUp()
    pi.file = b
    pi.emitPi({ type: 'agent_start' })
    pi.emitPi({ type: 'agent_settled' })
    await sleep(20)
    expect(await r.code({ t, session: id, name: 'N' } as Ask)).toBe('ok')
    expect([existsSync(a), names(a), trashed(), (await listed())['a.jsonl']]).toEqual([true, false, t === 'delete' ? ['b.jsonl'] : [], false])
    if (t === 'archive') expect((await listed())['b.jsonl']).toBe(true)
    if (t === 'rename') expect(names(b)).toBe(true)
  })

  it('a move in the middle of a run shows when the run ends', async () => {
    const { a, b, r, id, pi } = await setUp()
    pi.emitPi({ type: 'agent_start' })
    await sleep(10)
    pi.file = b
    pi.emitPi({ type: 'agent_settled' })
    await sleep(20)
    expect(await r.code({ t: 'delete', session: id })).toBe('ok')
    expect([existsSync(a), trashed()]).toEqual([true, ['b.jsonl']])
  })

  it('while the archive is being saved: the mark comes off again and it stays open', async () => {
    const { b, key, r, id, pi } = await setUp()
    h.saving = () => {
      h.saving = undefined
      pi.file = b
    }
    expect(await r.code({ t: 'archive', session: id })).toBe('failed')
    expect([await listed(), access.keys(), pi.closed]).toEqual([{ 'a.jsonl': false, 'b.jsonl': false }, [key], false])
  })

  it.each(['archive', 'delete', 'rename'] as const)('%s changes nothing when Pi does not say where it is', async (t) => {
    const { a, key, id, pi, message } = await setUp()
    pi.mute = true
    expect(await message({ t, session: id, name: 'N' } as Ask)).toBe("Pi didn't say which session it is on, so nothing was changed. Try again.")
    expect([existsSync(a), names(a), pi.closed, access.keys(), (await listed())['a.jsonl']]).toEqual([true, false, false, [key], false])
  })

  it('a Pi that never answers is waited for only so long', async () => {
    const { a, r, id, pi } = await setUp()
    pi.slow.get_state = 8000
    expect(await r.code({ t: 'delete', session: id })).toBe('failed')
    expect([existsSync(a), pi.closed]).toEqual([true, false])
  }, 12_000)

  describe('one Pi is frozen', () => {
    const frozen = async (): Promise<{ a: string; b: string; key: SessionKey; r: Remote; id: string }> => {
      const [a, b] = [session('a.jsonl'), session('b.jsonl')]
      const key = await windowOpens(a)
      await windowOpens(b)
      const r = remote()
      const id = await r.id(a)
      await sleep(50) // what was asked while it opened is answered: from here on only a new question tells where it is
      pis[1].slow.get_state = 60_000
      return { a, b, key, r, id }
    }
    const took = async (act: () => Promise<unknown>): Promise<number> => {
      const at = performance.now()
      await act()
      return performance.now() - at
    }

    it('renaming another open session does not wait for it: its own Pi does that, and says where it is', async () => {
      const { a, r, id } = await frozen()
      expect(await took(() => r.ask({ t: 'rename', session: id, name: 'One' }))).toBeLessThan(1000)
      expect(await took(() => ipc(Channels.renameSession, a, 'Two'))).toBeLessThan(1000)
      expect([nameIn(a), pis[1].sent]).toEqual(['Two', []])
    })

    it('what closes a session or touches its file waits: the frozen one may be on that file', async () => {
      const { a, r, id } = await frozen()
      // It went there by itself, and says so only late.
      pis[1].file = a
      pis[1].slow.get_state = 1500
      expect(await r.code({ t: 'delete', session: id })).toBe('failed')
      expect([existsSync(a), pis.map((p) => p.closed)]).toEqual([true, [false, false]])
    })

    it('delete and move refuse and name it, on both sides; archive goes ahead; closing it clears the way', async () => {
      const c = session('c.jsonl')
      const { a, b, r, id } = await frozen()
      const idc = await r.id(c)
      pis[1].slow = {}
      pis[1].mute = true // as silent as a frozen one, without the wait
      const before = [a, b, c].map((f) => readFileSync(f, 'utf8'))
      const why = "Nothing was changed: “About b.jsonl” doesn't answer, and this session may be open there by now. Close it in OPM Desktop on the computer first."
      for (const session of [id, idc]) await expect(r.ask({ t: 'delete', session })).rejects.toMatchObject({ code: 'failed', message: why })
      await expect(ipc(Channels.deleteSession, c)).rejects.toThrow(why)
      await expect(ipc(Channels.moveSession, c, dir)).rejects.toThrow(why)
      expect([[a, b, c].map((f) => readFileSync(f, 'utf8')), readdirSync(join(dir, 'trash')), pis.map((p) => p.closed), changes()]).toEqual([before, [], [false, false], []])
      expect(await r.code({ t: 'archive', session: id })).toBe('ok')
      expect((await listed())['a.jsonl']).toBe(true)
      await ipc(Channels.close, access.keys()[0])
      expect(await r.code({ t: 'delete', session: id })).toBe('ok')
      const moved = await ipc<{ file: string }>(Channels.moveSession, c, dir)
      expect([existsSync(a), existsSync(c), existsSync(moved.file)]).toEqual([false, false, true])
    })

    it('a Pi that never answers is waited for once, then named; one that dies meanwhile is not in the way', async () => {
      const { a } = await frozen()
      const c = session('c.jsonl')
      const at = performance.now()
      await expect(ipc(Channels.deleteSession, c)).rejects.toThrow('“About b.jsonl” doesn')
      expect(performance.now() - at).toBeGreaterThan(4500)
      const again = ipc(Channels.deleteSession, c)
      await sleep(20)
      await ipc(Channels.close, access.keys()[1])
      await again
      expect([existsSync(a), existsSync(c)]).toEqual([true, false])
    }, 15_000)

    it('one that was closed is waited for until it is gone: it may wake up before', async () => {
      const { r, id } = await frozen()
      pis[1].slow.close = 300
      const closing = ipc(Channels.close, access.keys()[1])
      expect(await took(() => r.ask({ t: 'delete', session: id }))).toBeGreaterThan(200)
      await closing
    })

    it.each(['the session itself', 'another one'])('closed while it is asked, %s: nothing is taken away before its Pi is gone', async (which) => {
      const { a, r, id } = await frozen()
      // Its Pi still runs when the wait for its answer is over.
      const n = which === 'another one' ? 1 : 0
      pis[1].slow = {}
      pis[n].slow = { get_state: 200, close: 700 }
      const alive: boolean[] = []
      trash = async (p) => {
        alive.push(pis[n].exit === undefined)
        renameSync(p, join(dir, 'trash', basename(p)))
      }
      const deleting = r.ask({ t: 'delete', session: id })
      await sleep(50)
      const closing = ipc(Channels.close, access.keys()[n])
      await deleting
      await closing
      expect([alive, existsSync(a)]).toEqual([[false], false])
      // The same for a move, whose file is written anew.
      const [c, d] = [session('c.jsonl'), session('d.jsonl')]
      const key = await windowOpens(d)
      const last = pis.length - 1
      await sleep(50)
      pis[last].slow = { get_state: 200, close: 700 }
      trash = async (p) => {
        alive.push(pis[last].exit === undefined)
        renameSync(p, join(dir, 'trash', basename(p)))
      }
      const moving = ipc(Channels.moveSession, c, dir)
      await sleep(50)
      void ipc(Channels.close, key)
      await moving
      expect(alive).toEqual([false, false])
    })

    it.each(['delete', 'move'] as const)('one that answers and goes to the file while another is waited for: %s', async (what) => {
      const { b } = await frozen()
      const c = session('c.jsonl')
      pis[1].slow.get_state = 500
      const acting = what === 'delete' ? ipc(Channels.deleteSession, c) : ipc(Channels.moveSession, c, dir)
      acting.catch(() => {})
      await sleep(200)
      expect(existsSync(c)).toBe(true)
      pis[0].file = c // it said long ago that it was elsewhere
      const alive: boolean[] = []
      const to = trash
      trash = async (p) => (alive.push(!pis[0].exit), to(p))
      if (what === 'delete') await acting
      else await expect(acting).rejects.toThrow('This session is open. Close it first.')
      expect([alive, existsSync(c), existsSync(b), pis.map((p) => p.closed)]).toEqual(what === 'delete' ? [[false], false, true, [true, false]] : [[], true, true, [false, false]])
    })

    it('one that goes to the file while the session is being closed: nothing is taken away', async () => {
      const { a, r, id } = await frozen()
      pis[1].slow = {}
      pis[0].slow.close = 400
      const deleting = r.ask({ t: 'delete', session: id })
      deleting.catch(() => {})
      await sleep(200)
      pis[1].file = a
      await expect(deleting).rejects.toMatchObject({ code: 'failed', message: 'This session is open. Close it first.' })
      expect([existsSync(a), pis.map((p) => p.closed)]).toEqual([true, [true, false]])
      // Asked again, for the one that is there now, it goes.
      const now = (await r.ask<{ sessions: RemoteSession[] }>({ t: 'sessions' })).sessions.find((s) => s.open)!
      expect(await r.code({ t: 'delete', session: now.id })).toBe('ok')
      expect([existsSync(a), pis[1].closed]).toEqual([false, true])
    })

    it('slow is not silent: two that take different times are asked so that they answer together', async () => {
      const { a, r, id } = await frozen()
      pis[0].slow.get_state = 120
      pis[1].slow.get_state = 500
      expect(await took(() => r.ask({ t: 'delete', session: id }))).toBeLessThan(4000)
      expect([existsSync(a), pis.map((p) => p.closed)]).toEqual([false, [true, false]])
    })

    it('two whose answers are never new at the same time: not asked for ever, and called slow', async () => {
      const { a, r, id } = await frozen()
      let n = 0
      for (const [i, p] of pis.entries()) Object.defineProperty(p.slow, 'get_state', { get: () => ((n++ >> 1) + i) % 2 ? 350 : 0 })
      await expect(r.ask({ t: 'delete', session: id })).rejects.toMatchObject({ code: 'failed', message: expect.stringMatching(/^Nothing was changed: .* slow to answer, and this session may be open there by now\. Try again, or close (it|them) in OPM Desktop/) as string })
      expect([existsSync(a), pis.map((p) => p.closed)]).toEqual([true, [false, false]])
    }, 10_000)

    it('a long title is cut between characters', async () => {
      const { b, r, id } = await frozen()
      pis[1].slow = {}
      pis[1].mute = true
      appendFileSync(b, JSON.stringify({ type: 'session_info', id: 'n', name: 'x'.repeat(58) + '😀 and more' }) + '\n')
      await expect(r.ask({ t: 'delete', session: id })).rejects.toMatchObject({ message: expect.stringContaining(`“${'x'.repeat(58)}…” doesn`) as string })
    })

    it('one opened while the others are asked is asked too', async () => {
      const { a, r, id } = await frozen()
      const c = session('c.jsonl')
      pis[1].slow.get_state = 600
      const deleting = r.ask({ t: 'delete', session: id })
      await sleep(50)
      await windowOpens(c)
      await sleep(50)
      pis[2].mute = true
      await expect(deleting).rejects.toMatchObject({ message: expect.stringContaining('“About c.jsonl” doesn') as string })
      expect([existsSync(a), pis.map((p) => p.closed)]).toEqual([true, [false, false, false]])
    })

    it('a title that reads like an error or is a path reaches the phone so that its row can be found; the window has it whole', async () => {
      const { b, r, id } = await frozen()
      pis[1].slow = {}
      const why = (t: string): string => `Nothing was changed: “${t}” doesn't answer, and this session may be open there by now. Close it in OPM Desktop on the computer first.`
      for (const [title, told] of [
        ['Fix EACCES: permission denied, open x', 'Fix EACCES: permission denied, open x'],
        ['/srv/shop/notes.md', '…/notes.md']
      ]) {
        pis[1].mute = false
        await ipc(Channels.renameSession, b, title)
        pis[1].mute = true
        await expect(r.ask({ t: 'delete', session: id })).rejects.toMatchObject({ code: 'failed', message: why(told) })
        await expect(ipc(Channels.deleteSession, session('c.jsonl'))).rejects.toThrow(why(title))
      }
      // Three long ones, which make more than the 300 characters an error of Pi may have.
      pis[1].mute = false
      await ipc(Channels.renameSession, b, 'x'.repeat(80))
      for (const f of ['d.jsonl', 'e.jsonl']) {
        const file = session(f)
        await windowOpens(file)
        await ipc(Channels.renameSession, file, 'x'.repeat(80))
      }
      await sleep(20)
      for (const p of pis.slice(1)) p.mute = true
      await expect(r.ask({ t: 'delete', session: id })).rejects.toMatchObject({ message: expect.stringMatching(/Close them in OPM Desktop on the computer first\.$/) as string })
    }, 15_000)

    it('several are all named, each in few words; one with nothing said in it as its row is', async () => {
      const { b } = await frozen()
      pis[1].slow = {}
      await ipc(Channels.renameSession, b, `Long ${'x'.repeat(80)}`)
      await windowOpens()
      await sleep(20)
      for (const p of pis.slice(1)) p.mute = true
      await expect(ipc(Channels.deleteSession, session('c.jsonl'))).rejects.toThrow(`Nothing was changed: “Long ${'x'.repeat(54)}…”, “New session” don't answer, and this session may be open there by now. Close them in OPM Desktop on the computer first.`)
    }, 15_000)

    it('one that left its file: a rename asks everyone before it writes there itself', async () => {
      const { a, r } = await frozen()
      const other = session('c.jsonl')
      pis[0].file = other
      pis[1].file = a
      pis[1].slow.get_state = 300
      await ipc(Channels.renameSession, a, 'Mine')
      expect([nameIn(a), pis.map((p) => p.sent)]).toEqual(['Mine', [[], [{ type: 'set_session_name', name: 'Mine' }]]])
      r.host.stop()
    })
  })

  it("the window's delete, archive and move look for it too: on that file, it is closed first, or refused", async () => {
    const { a, b, key, pi } = await setUp()
    pi.file = b
    await expect(ipc(Channels.moveSession, b, dir)).rejects.toThrow('This session is open.')
    expect(pi.closed).toBe(false)
    // The old one isn't open any more.
    await ipc(Channels.archiveSession, a, true)
    expect([await listed(), access.keys(), pi.closed]).toEqual([{ 'a.jsonl': true, 'b.jsonl': false }, [key], false])
    await ipc(Channels.deleteSession, a)
    expect([trashed(), access.keys()]).toEqual([['a.jsonl'], [key]])
    const another = session('c.jsonl')
    pi.file = another
    pi.emitPi({ type: 'agent_start' })
    await expect(ipc(Channels.deleteSession, another)).rejects.toThrow('This session is working')
    pi.emitPi({ type: 'agent_settled' })
    await ipc(Channels.deleteSession, another)
    expect([trashed().sort(), pi.closed, access.keys()]).toEqual([['a.jsonl', 'c.jsonl'], true, []])
  })

  it('a message brings back the session it went to, not the old one', async () => {
    const { a, b, key, pi } = await setUp()
    await ipc(Channels.close, key)
    await ipc(Channels.archiveSession, a, true)
    await ipc(Channels.archiveSession, b, true)
    const again = await windowOpens(a)
    const now = pis.at(-1)!
    expect(now).not.toBe(pi)
    now.file = b
    await windowSends(again, 'short')
    await vi.waitFor(async () => expect(await listed()).toEqual({ 'a.jsonl': true, 'b.jsonl': false }))
  })

  it.each(['before', 'after'] as const)('while it is being renamed, just %s the name: says so, and whoever shows the one that has the name hears it', async (when) => {
    for (const from of ['phone', 'window'] as const) {
      const [a, b] = [session(`${from}-a.jsonl`), session(`${from}-b.jsonl`)]
      const key = await windowOpens(a)
      const r = remote()
      const id = await r.id(a)
      await r.ask({ t: 'sessions' }, 1)
      const pi = pis.at(-1)!
      pi.naming = { [when]: () => (pi.file = b) }
      h.toWindow = []
      const asked = from === 'phone' ? r.ask({ t: 'rename', session: id, name: 'N' }) : ipc(Channels.renameSession, a, 'N')
      await expect(asked).rejects.toThrow('This session went on in another conversation just then, and the new name may be on that one. Look at both.')
      expect([names(a), names(b), access.get(key)?.sessionFile]).toEqual([when === 'after', when === 'before', b])
      // Without a key: the window still shows this file, but the session with that key is on the other one.
      // First that Pi went on there, then the name.
      expect(changes()).toEqual([{ file: b, key, what: 'renamed', cwd: expect.any(String) }, when === 'before' ? { file: b, key, what: 'renamed', name: 'N' } : { file: a, key: undefined, what: 'renamed', name: 'N' }])
      // Both phones: the open row is the other conversation now, under the name it has.
      await vi.waitFor(() => {
        for (const p of r.phones) expect(lastList(p)?.find((s) => s.open)?.title).toBe(when === 'before' ? 'N' : `About ${from}-b.jsonl`)
      }, { timeout: 1000 })
      r.host.stop()
      await ipc(Channels.close, key)
    }
  })

  it('a rename after which Pi does not say where it is, or is gone, is not called done', async () => {
    const { a, b, key, id, pi, message } = await setUp()
    const unsure = "The name was changed, but Pi didn't say which session it is on now. Look whether this one has it."
    pi.naming = { after: () => (pi.mute = true) }
    expect(await message({ t: 'rename', session: id, name: 'N' })).toBe(unsure)
    expect(changes()).toEqual([{ file: a, key, what: 'renamed', name: 'N' }])
    pi.mute = false
    pi.naming = { after: () => void ipc(Channels.close, key) }
    await expect(ipc(Channels.renameSession, a, 'M')).rejects.toThrow(unsure)
    expect([nameIn(a), nameIn(b), access.get(key)]).toEqual(['M', undefined, undefined])
    expect(changes().slice(1)).toEqual([{ file: a, key: undefined, what: 'renamed', name: 'M' }])
  })

  it.each([undefined, 'Old'])('away and back around a rename: not called done, and everyone keeps the name it has (%s)', async (old) => {
    const { a, b, r, id, pi, message } = await setUp()
    await r.ask({ t: 'sessions' }, 1)
    if (old) await r.ask({ t: 'rename', session: id, name: old })
    h.toWindow = []
    pi.naming = { before: () => (pi.file = b), after: () => (pi.file = a) }
    const lost = "This session doesn't have the new name: Pi was in another conversation just then, or gave it another one. Look at it again."
    expect(await message({ t: 'rename', session: id, name: 'N' })).toBe(lost)
    expect([nameIn(a), nameIn(b)]).toEqual([old, 'N'])
    expect(changes()).toEqual([{ file: a, what: 'renamed', name: old ?? '' }])
    await vi.waitFor(() => expect(r.phones.map((p) => lastList(p)?.find((s) => s.id === id)?.title)).toEqual(Array(2).fill(old ?? 'About a.jsonl')), { timeout: 1000 })
    await expect(ipc(Channels.renameSession, a, 'M')).rejects.toThrow(lost)
  })

  it('a name with spaces around it and line breaks is compared as Pi writes it', async () => {
    const { a, pi } = await setUp()
    pi.naming = { after: () => appendFileSync(a, JSON.stringify({ type: 'session_info', id: 'n2', name: 'Two lines' }) + '\n') }
    await ipc(Channels.renameSession, a, '  Two\r\nlines ')
    expect(nameIn(a)).toBe('Two lines')
  })

  it('to one that is open already: neither is closed under the other', async () => {
    const { b, r, id, pi } = await setUp()
    await windowOpens(b)
    pi.file = b
    await access.manage.learn(access.keys()[0])
    expect(await r.code({ t: 'delete', session: id })).toBe('failed')
    expect([existsSync(b), pis.map((p) => p.closed)]).toEqual([true, [false, false]])
  })

  it.each(['phone', 'window'] as const)('two on one archived file: asked by the %s it comes back, and everyone hears it', async (from) => {
    const [a, b, c] = [session('a.jsonl'), session('b.jsonl'), session('c.jsonl')]
    await ipc(Channels.archiveSession, a, true)
    const keys = [await windowOpens(b), await windowOpens(c)]
    const r = remote()
    await r.id(a)
    for (const [i, key] of keys.entries()) {
      pis[i].file = a
      await access.manage.learn(key)
    }
    h.toWindow = []
    // The second one's row: not the one main would find first.
    const id = r.host.remoteIdOf(keys[1])!
    const before = [await r.ask<{ sessions: RemoteSession[] }>({ t: 'sessions' }), await r.ask<{ sessions: RemoteSession[] }>({ t: 'sessions' }, 1)]
    expect(before.map(({ sessions }) => sessions.find((x) => x.id === id)?.archived)).toEqual([true, true])
    if (from === 'phone') expect(await r.ask({ t: 'unarchive', session: id })).toEqual({})
    else await ipc(Channels.archiveSession, a, false)
    expect((await listed())['a.jsonl']).toBe(false)
    expect(changes()).toEqual(from === 'phone' ? [{ file: a, key: keys[1], what: 'unarchived' }] : [])
    const row = (p: Phone): unknown[] => {
      const x = lastList(p)?.find((s) => s.id === id)
      return [x?.open, x?.archived]
    }
    await vi.waitFor(() => expect(r.phones.map(row)).toEqual([[true, undefined], [true, undefined]]), { timeout: 1000 })
    expect(pis.map((p) => p.closed)).toEqual([false, false])
  })

  it('takes its queue and its compaction along', async () => {
    const { b, key, r, id, pi } = await setUp()
    pi.emitPi({ type: 'queue_update', steering: ['x'], followUp: [] })
    pi.emitPi({ type: 'compaction_start' })
    pi.file = b
    pi.emitPi({ type: 'agent_settled' })
    await vi.waitFor(() => expect(access.get(key)?.sessionFile).toBe(b))
    expect(await r.code({ t: 'archive', session: id })).toBe('ok')
  })

  it('news of the new session right behind the answer does not leave the old compaction standing', async () => {
    const { b, r, id, pi } = await setUp()
    pi.emitPi({ type: 'compaction_start' })
    pi.file = b
    // Read in one go with the answer, so before anyone acts on it.
    pi.behind = { type: 'queue_update', steering: [], followUp: [] }
    pi.emitPi({ type: 'agent_settled' })
    await sleep(50)
    expect(await r.code({ t: 'archive', session: id })).toBe('ok')
  })
})

describe("a message in Pi's queue with no run to take it", () => {
  it.each(['steer', 'followUp'] as const)('%s: the session is busy until Stop gives it back', async (mode) => {
    const a = session('a.jsonl')
    await windowOpens(a)
    const r = remote()
    const id = await r.id(a)
    await r.ask({ t: 'watch', session: id })
    expect(await r.code({ t: 'send', session: id, text: 'too late', mode })).toBe('ok')
    for (const t of ['archive', 'delete'] as const) await expect(r.ask({ t, session: id })).rejects.toMatchObject({ code: 'busy', message: expect.stringContaining('still waiting') })
    expect([existsSync(a), pis[0].closed, await listed()]).toEqual([true, false, { 'a.jsonl': false }])
    expect(await r.ask({ t: 'stop', session: id })).toEqual({ queued: ['too late'], keys: [null] })
    expect(await r.code({ t: 'delete', session: id })).toBe('ok')
  })

  it.each(['archive', 'delete'] as const)('sent as a run ends, at the same moment as %s: never both', async (t) => {
    const r = remote()
    const seen = new Set<string>()
    for (let n = 0; n < 60; n++) {
      const a = session(`s${n}.jsonl`)
      const key = await windowOpens(a)
      const pi = pis.at(-1)!
      const id = await r.id(a)
      await r.ask({ t: 'watch', session: id }, 1)
      await windowSends(key, 'work')
      await sleep(3)
      pi.end()
      const mode = n % 2 ? ('steer' as const) : ('followUp' as const)
      const say = (): Promise<string> => (n % 4 < 2 ? r.code({ t: 'send', session: id, text: 'x', mode }, 1) : windowSends(key, 'x', 'steer').then((x) => (x.ok ? 'ok' : 'failed')))
      const gap = [0, 1, 4, 12][n % 4]
      const [said, went] = n % 3 === 0 ? await Promise.all([say(), sleep(gap).then(() => r.code({ t, session: id }))]) : await Promise.all([sleep(gap).then(say), r.code({ t, session: id })])
      expect({ n, said, went }).toEqual(went === 'ok' ? { n, said: expect.not.stringMatching(/^ok$/), went } : { n, said: 'ok', went: 'busy' })
      expect(pi.closed).toBe(went === 'ok')
      seen.add(went)
      if (access.get(key)) await ipc(Channels.close, key)
    }
    expect([...seen].sort()).toEqual(['busy', 'ok'])
  }, 30_000)
})

it('a listed session that became a link, or whose folder did, is left alone, and so is the one it leads to', async () => {
  const [a, b] = [session('a.jsonl'), session('b.jsonl')]
  const [c, other] = [session('c.jsonl', 'one'), join(root, 'two', 'c.jsonl')]
  renameSync(session('d.jsonl', 'two'), other)
  const r = remote()
  const ids = [await r.id(c)]
  // Windows lets only some accounts make links to files; links to folders it lets everyone.
  if (process.platform !== 'win32') {
    ids.push(await r.id(a))
    rmSync(a)
    symlinkSync(b, a)
  }
  rmSync(join(root, 'one'), { recursive: true })
  symlinkSync(join(root, 'two'), join(root, 'one'), 'junction')
  for (const session of ids) for (const t of ['delete', 'archive', 'rename'] as const) expect(await r.code({ t, session, name: 'N' } as Ask)).toBe('failed')
  expect([existsSync(b), existsSync(other), readdirSync(join(dir, 'trash')), readFileSync(b, 'utf8').includes('"N"'), existsSync(c)]).toEqual([true, true, [], false, true])
})

it('what went wrong is told without the path', async () => {
  const a = session('a.jsonl')
  const r = remote()
  const id = await r.id(a)
  const why = (req: Ask): Promise<string> => r.ask(req).then(() => 'ok', (e: Error) => e.message)
  for (const [error, told] of [
    [`EACCES: permission denied, rename '${a}' -> '/x/y.jsonl'`, 'permission denied (EACCES)'],
    ['“a.jsonl” couldn’t be moved to the trash because you don’t have permission to access it.', 'the file couldn’t be moved to the trash because you don’t have permission to access it.'],
    [`Failed to move ${a} to trash`, 'Failed to move the file to trash']
  ]) {
    trash = () => Promise.reject(new Error(error))
    expect((await why({ t: 'delete', session: id })).replace('Recycle Bin', 'Trash')).toBe(`The session couldn't be moved to the Trash: ${told}`)
  }
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    chmodSync(a, 0o444)
    expect(await why({ t: 'rename', session: id, name: 'N' })).toBe('permission denied (EACCES)')
    chmodSync(a, 0)
    expect(await why({ t: 'rename', session: id, name: 'N' })).toBe('permission denied (EACCES)')
    chmodSync(a, 0o644)
  }
})

it('a home folder with a space in its name goes whole, in what the Trash says and in what Pi says', async () => {
  const [a, b] = [session('a.jsonl'), session('b.jsonl')]
  const home = process.platform === 'win32' ? 'C:\\Users\\Jo Smith' : '/Users/Jo Smith'
  vi.stubEnv(process.platform === 'win32' ? 'USERPROFILE' : 'HOME', home)
  trash = () => Promise.reject(new Error(`No access to ${home}`))
  await expect(ipc(Channels.deleteSession, a)).rejects.toThrow(/: No access to ~$/)
  await windowOpens(b)
  const r = remote()
  pis[0].naming = {
    before: () => {
      throw new Error('No access to /home') // the home folder of the host here
    }
  }
  await expect(r.ask({ t: 'rename', session: await r.id(b), name: 'N' })).rejects.toMatchObject({ code: 'failed', message: 'No access to ~' })
})

describe('the Trash', () => {
  it('that fails leaves the file, tells the phone why, and tells the window its Pi stopped', async () => {
    const a = session('a.jsonl')
    const before = readFileSync(a, 'utf8')
    const r = remote()
    const id = await r.id(a)
    trash = () => Promise.reject(new Error('Failed to move item to trash'))
    for (const open of [false, true]) {
      const key = open ? await windowOpens(a) : undefined
      await expect(r.ask({ t: 'delete', session: id })).rejects.toMatchObject({ code: 'failed', message: expect.stringMatching(/couldn't be moved to the (Trash|Recycle Bin): Failed to move item to trash/) })
      expect(readFileSync(a, 'utf8')).toBe(before)
      expect(changes()).toEqual([])
      if (open) expect(h.toWindow.filter(([c]) => c === Channels.exit).map(([, k]) => k)).toEqual([key])
    }
    trash = async (p) => renameSync(p, join(dir, 'trash', basename(p)))
    expect(await r.code({ t: 'delete', session: id })).toBe('ok')
  })
})

describe('from the window', () => {
  it('works with remote control off, and tells nobody it needn’t', async () => {
    const a = session('a.jsonl')
    await ipc(Channels.archiveSession, a, true)
    await ipc(Channels.archiveSession, a, true)
    expect([await listed(), changes()]).toEqual([{ 'a.jsonl': true }, []])
    access = boot() // a restart
    expect(await listed()).toEqual({ 'a.jsonl': true })
    await ipc(Channels.archiveSession, a, false)
    expect(await listed()).toEqual({ 'a.jsonl': false })
    await expect(ipc(Channels.archiveSession, join(root, 'proj', 'none.jsonl'), true)).rejects.toThrow('Session file not found.')
    expect(() => h.handlers.get(Channels.archiveSession)!({}, a, 'yes')).toThrow('archived must be true or false.')
  })

  it.each([
    ['archive', (f: string) => ipc(Channels.archiveSession, f, true)],
    ['delete', (f: string) => ipc(Channels.deleteSession, f)],
    ['rename', (f: string) => ipc(Channels.renameSession, f, 'New name')],
    ['move', (f: string) => ipc(Channels.moveSession, f, cwd)]
  ])('%s reaches both phones at once, though the list was just read', async (what, act) => {
    const a = session('a.jsonl')
    const r = remote()
    const id = await r.id(a)
    await r.ask({ t: 'sessions' }, 1)
    await act(a)
    await vi.waitFor(() => {
      for (const p of r.phones) {
        const row = lastList(p)?.find((s) => s.id === id)
        expect(what === 'archive' ? row?.archived : what === 'rename' ? row?.title === 'New name' : row === undefined && lastList(p) !== undefined).toBe(true)
      }
    }, { timeout: 1000 })
  })

  // The window doesn't close it first: refused, it keeps the session and what is typed there.
  describe('archives a session it still has open', () => {
    const exits = (): unknown[] => h.toWindow.filter(([c]) => c === Channels.exit)

    it('closes it, and hears that it is archived, not that Pi stopped', async () => {
      const a = session('a.jsonl')
      const key = await windowOpens(a)
      await ipc(Channels.archiveSession, a, true)
      await sleep(10)
      expect([access.keys(), pis[0].closed, await listed(), exits(), changes()]).toEqual([[], true, { 'a.jsonl': true }, [], [{ file: a, key, what: 'archived' }]])
    })

    it.each<[string, (key: SessionKey) => unknown, string]>([
      ['it works', (key) => windowSends(key, 'work'), 'This session is working'],
      ['a message waits in it', (key) => windowSends(key, 'x', 'steer'), 'still waiting'],
      ['it begins to work while the mark is saved', () => (h.saving = () => ((h.saving = undefined), pis[0].emitPi({ type: 'agent_start' }))), 'This session is working'],
      ['the mark cannot be saved', () => (h.saving = () => { throw new Error('no space left') }), 'no space left']
    ])('refused, it stays open and is not archived: %s', async (_what, before, why) => {
      const a = session('a.jsonl')
      const key = await windowOpens(a)
      await before(key)
      await sleep(5)
      await expect(ipc(Channels.archiveSession, a, true)).rejects.toThrow(why)
      h.saving = undefined
      // A run that begins then takes the mark off as well, and may say so.
      expect([access.keys(), pis[0].closed, await listed(), exits(), changes().filter((c) => c.what !== 'unarchived')]).toEqual([[key], false, { 'a.jsonl': false }, [], []])
      expect(await windowSends(key, 'still here', 'follow_up')).toMatchObject({ ok: true })
    })
  })

  it('a session a phone has opened meanwhile is closed first, and the window hears its key', async () => {
    const a = session('a.jsonl')
    const { key } = await access.open({ cwd, sessionFile: a }, () => {})
    await ipc(Channels.deleteSession, a)
    expect([access.keys(), existsSync(a), changes()]).toEqual([[], false, [{ file: a, key, what: 'deleted' }]])
  })

  it('opening waits while the file is being archived or deleted, and never opens one that went', async () => {
    const [a, b] = [session('a.jsonl'), session('b.jsonl')]
    const slow = trash
    trash = async (p) => (await sleep(20), slow(p))
    const going = ipc(Channels.deleteSession, a)
    await expect(windowOpens(a)).rejects.toThrow('This session was moved or deleted.')
    await going
    const archiving = ipc(Channels.archiveSession, b, true)
    const key = await windowOpens(b)
    await archiving
    expect([access.keys(), h.startPi.mock.calls.length]).toEqual([[key], 1])
    expect(await listed()).toEqual({ 'b.jsonl': true })
  })
})

describe('the archive file', () => {
  it('follows a move to another folder, and a session deleted from there loses its mark', async () => {
    const a = session('a.jsonl')
    await ipc(Channels.archiveSession, a, true)
    const other = join(dir, 'other')
    mkdirSync(other)
    const moved = await ipc<{ file: string }>(Channels.moveSession, a, other)
    expect(moved.file).not.toBe(a)
    expect(JSON.parse(readFileSync(archiveFile, 'utf8'))).toEqual({ files: [moved.file] })
    expect(await listed()).toEqual({ 'a.jsonl': true })
    await ipc(Channels.deleteSession, moved.file)
    expect(JSON.parse(readFileSync(archiveFile, 'utf8'))).toEqual({ files: [] })
  })

  it('drops files that are gone, but none in a folder that could not be read', async () => {
    const [a, b, c, d] = [session('a.jsonl', 'one'), session('b.jsonl', 'two'), session('c.jsonl', 'three'), session('d.jsonl', 'one')]
    for (const f of [a, b, c, d]) await ipc(Channels.archiveSession, f, true)
    const files = (): string[] => (JSON.parse(readFileSync(archiveFile, 'utf8')) as { files: string[] }).files
    rmSync(a)
    rmSync(dirname(c), { recursive: true }) // its whole folder is gone, and the one above could be read
    if (process.platform !== 'win32') chmodSync(dirname(b), 0)
    try {
      await listed()
      expect(files()).toEqual([b, d])
    } finally {
      chmodSync(dirname(b), 0o755)
    }
    // The whole sessions folder is away, say on a drive that isn't connected.
    renameSync(root, `${root}-away`)
    expect(await listed()).toEqual({})
    expect(files()).toEqual([b, d])
    renameSync(`${root}-away`, root)
    expect(await listed()).toEqual({ 'b.jsonl': true, 'd.jsonl': true })
  })

  it('that is damaged: the list still shows, messages still go, and archiving says why without closing the session', async () => {
    writeFileSync(archiveFile, '{"files":[')
    const a = session('a.jsonl')
    const key = await windowOpens(a)
    const r = remote()
    const id = await r.id(a)
    await expect(r.ask({ t: 'archive', session: id })).rejects.toMatchObject({ code: 'failed', message: expect.stringContaining('is damaged') })
    await expect(ipc(Channels.archiveSession, a, true)).rejects.toThrow('is damaged')
    expect([access.keys(), pis[0].closed]).toEqual([[key], false])
    expect((await windowSends(key, 'short')).ok).toBe(true)
    await sleep(5)
    expect(await r.code({ t: 'delete', session: id })).toBe('ok')
    expect(readFileSync(archiveFile, 'utf8')).toBe('{"files":[')
  })
})

describe('Stop', () => {
  const opened = async (): Promise<{ r: Remote; id: string; pi: FakePi; key: SessionKey }> => {
    const a = session('a.jsonl')
    const key = await windowOpens(a)
    const r = remote()
    const id = await r.id(a)
    for (const p of [0, 1]) await r.ask({ t: 'watch', session: id }, p)
    return { r, id, pi: pis[0], key }
  }

  it('gives back what Pi still held, steering first', async () => {
    const { r, id, pi } = await opened()
    pi.queue = { steering: ['one', 'two'], followUp: ['three', '  ', 7] }
    expect(await r.ask({ t: 'stop', session: id })).toEqual({ queued: ['one', 'two', 'three', '  '], keys: [null, null, null, null] })
    pi.queue = { steering: [], followUp: [] }
    expect(await r.ask({ t: 'stop', session: id })).toEqual({})
    pi.queue = undefined
    expect(await r.ask({ t: 'stop', session: id })).toEqual({})
  })

  // '' is a message of photos only.
  it.each([
    ['one, steered', [''], []],
    ['one, queued', [], ['']],
    ['two', ['', ''], []],
    ['some among texts', ['', 'now'], ['later', '']]
  ])('gives back photos without text, %s: one entry for each message, as the state showed them waiting', async (_what, steering, followUp) => {
    const { r, id } = await opened()
    await (await r.ask<{ after(): void }>({ t: 'watch', session: id })).after()
    const photo = { mimeType: 'image/png' as const, data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]).toString('base64') }
    const send = (mode: 'steer' | 'followUp', text: string): Promise<unknown> => r.ask({ t: 'send', session: id, text, mode, ...(text ? {} : { images: [photo] }) })
    /** The queue in the state, as the phone was last told. */
    const shown = (): unknown => r.phones[0].pushes.flatMap((p) => (p.t === 'update' ? p.ops : [])).flatMap((o) => (o.op === 'state' ? [o.state.queue] : [])).at(-1)
    for (const text of followUp) await send('followUp', text)
    for (const text of steering) await send('steer', text)
    expect(shown()).toEqual({ steering, followUp })
    expect(await r.ask({ t: 'stop', session: id })).toEqual({ queued: [...steering, ...followUp], keys: [...steering, ...followUp].map(() => null) })
    expect(shown()).toEqual({ steering: [], followUp: [] })
    expect(await r.ask({ t: 'stop', session: id })).toEqual({})
  })

  it('gives them back also when Pi dies before it stops; with nothing to give back it says it failed', async () => {
    const { r, id, pi } = await opened()
    pi.dies = true
    pi.queue = { steering: ['one'], followUp: [] }
    expect(await r.ask({ t: 'stop', session: id })).toEqual({ queued: ['one'], keys: [null] })
    pi.queue = { steering: [''], followUp: [] } // photos only
    expect(await r.ask({ t: 'stop', session: id })).toEqual({ queued: [''], keys: [null] })
    pi.queue = { steering: [], followUp: [] }
    expect(await r.code({ t: 'stop', session: id })).toBe('failed')
  })

  it('a message still waiting here is answered failed and is not among them; the other phone gets none', async () => {
    const { r, id, pi } = await opened()
    pi.slow.level = 40
    const waiting = r.code({ t: 'send', session: id, text: 'late', mode: 'steer' }, 1)
    await sleep(5)
    pi.queue = { steering: ['one'], followUp: [] }
    const stop = r.ask({ t: 'stop', session: id })
    expect(await waiting).toBe('failed')
    expect(await stop).toEqual({ queued: ['one'], keys: [null] })
    expect(pi.sent.map((c) => c.message ?? c.type)).toEqual(['clear_queue', 'abort'])
    expect(JSON.stringify(r.phones.map((p) => p.pushes))).not.toContain('"queued"')
  })

  it('of the window gives its texts to the window only', async () => {
    const { r, key, pi } = await opened()
    pi.queue = { steering: ['one'], followUp: [] }
    expect(await ipc(Channels.send, key, { type: 'clear_queue' })).toEqual({ ok: true, data: { steering: ['one'], followUp: [] } })
    await ipc(Channels.send, key, { type: 'abort' })
    await sleep(20)
    expect(JSON.stringify(r.phones.map((p) => p.pushes))).not.toContain('one')
  })
})

describe('a key for each message', () => {
  const K = (n: number): string => `message-key-${String(n).padStart(8, '0')}`
  const photo = { mimeType: 'image/png' as const, data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]).toString('base64') }
  const setUp = async (): Promise<{
    r: Remote
    id: string
    pi: FakePi
    key: SessionKey
    send(n: number, text: string, more?: { mode?: 'prompt' | 'steer' | 'followUp'; images?: object[]; session?: string }, phone?: number): Promise<string>
    fates(ns: number[], phone?: number): Promise<string[]>
    /** What this phone was told, in order. */
    told(phone?: number): string[]
    /** Pi takes the first waiting message with this text into the conversation. */
    takes(text: string, images?: object[]): void
  }> => {
    const a = session('a.jsonl')
    const key = await windowOpens(a)
    const r = remote()
    const id = await r.id(a)
    const pi = pis[0]
    return {
      r,
      id,
      pi,
      key,
      send: (n, text, { mode = 'steer', session: to = id, ...more } = {}, phone) => r.code({ t: 'send', session: to, key: K(n), text, mode, ...more } as Ask, phone),
      fates: async (ns, phone) => {
        const { fates } = await r.ask<{ fates: Record<string, string> }>({ t: 'fates', keys: ns.map(K) }, phone)
        return ns.map((n) => fates[K(n)])
      },
      told: (phone = 0) => r.phones[phone].pushes.flatMap((p) => (p.t === 'fates' ? Object.entries(p.fates).map(([k, f]) => `${Number(k.slice(-8))} ${f}`) : [])),
      takes: (text, images = []) => {
        const q = pi.queue as Record<string, string[]>
        const list = [q.steering, q.followUp].find((l) => l.includes(text))
        list?.splice(list.indexOf(text), 1)
        pi.emitPi({ type: 'queue_update', ...q })
        pi.emitPi({ type: 'message_start', message: { role: 'user', content: [{ type: 'text', text }, ...images] } })
      }
    }
  }
  const messagesOf = (pi: FakePi): (string | undefined)[] => pi.sent.filter((c) => c.message !== undefined).map((c) => c.message)

  it('what became of it: waiting, then taken, pushed to its phone alone and answered to its phone alone', async () => {
    const { send, fates, told, takes, r } = await setUp()
    expect(await fates([1])).toEqual(['unknown'])
    expect(await send(1, 'one')).toBe('ok')
    expect(await send(2, 'one', {}, 1)).toBe('ok')
    expect([await fates([1, 2]), await fates([1, 2], 1)]).toEqual([['waiting', 'unknown'], ['unknown', 'waiting']])
    takes('one')
    await sleep(1)
    expect([await fates([1, 2]), await fates([1, 2], 1)]).toEqual([['taken', 'unknown'], ['unknown', 'waiting']])
    expect([told(0), told(1)]).toEqual([['1 taken'], []])
    // Nothing of a key reaches the other phone in any way.
    expect(JSON.stringify(r.phones[1].pushes)).not.toContain(K(1))
  })

  it('the same key again is answered as the first was and sent once: both at the same moment, later, after the last word, and when the session is closed', async () => {
    const { send, pi, key, takes, fates } = await setUp()
    pi.slow.steer = 20
    expect(await Promise.all([send(1, 'one'), send(1, 'one'), sleep(5).then(() => send(1, 'changed'))])).toEqual(['ok', 'ok', 'ok'])
    expect(await send(1, 'one')).toBe('ok')
    takes('one')
    expect(await send(1, 'one')).toBe('ok')
    await ipc(Channels.close, key)
    expect(await send(1, 'one')).toBe('ok')
    expect(messagesOf(pi)).toEqual(['one'])
    expect(await fates([1])).toEqual(['taken'])
    // Another phone's message with the same key is its own.
    expect(await send(1, 'mine', {}, 1)).toBe('not-found')
  })

  it('a refused message leaves its key free, and whoever asked with it meanwhile hears the same', async () => {
    const { send, pi, fates, told } = await setUp()
    const take = pi.take
    pi.take = async (cmd, mark) => (cmd.type === 'steer' ? (pi.sent.push(cmd), await sleep(10), { ok: false, error: 'no' }) : take(cmd, mark))
    expect(await Promise.all([send(1, 'one'), send(1, 'one')])).toEqual(['failed', 'failed'])
    expect([await fates([1]), told()]).toEqual([['unknown'], []])
    pi.take = take
    expect(await send(1, 'one')).toBe('ok')
    expect(messagesOf(pi)).toEqual(['one', 'one'])
    expect(await send(2, '/compact')).toBe('invalid')
    expect(await send(2, 'two')).toBe('ok')
  })

  it("a key belongs to one session, and is checked: its length, its characters, and how many are asked for", async () => {
    const { send, r, id } = await setUp()
    expect(await send(1, 'one')).toBe('ok')
    expect(await send(1, 'one', { session: 's-other' })).toBe('invalid')
    for (const key of ['short', 'x'.repeat(65), 'message key 0000001', '../../../../etc/passwd', 7, null, ''])
      expect(await r.code({ t: 'send', session: id, key, text: 'x', mode: 'steer' } as Ask), String(key)).toBe('invalid')
    for (const keys of [undefined, K(1), [7], [K(1), 'short'], Array.from({ length: 101 }, (_, n) => K(n))]) expect(await r.code({ t: 'fates', keys } as Ask)).toBe('invalid')
    expect(await r.ask({ t: 'fates', keys: [] })).toEqual({ fates: {} })
  })

  it("a phone's own stop names its keys beside the texts, before they are pushed; the other phone is told of its own", async () => {
    const { r, id, key, send, fates, told } = await setUp()
    await send(1, '', { images: [photo] })
    await windowSends(key, 'of the window', 'steer')
    await send(2, '', { images: [photo], mode: 'followUp' }, 1)
    await send(3, '', { images: [photo], mode: 'followUp' })
    expect(await r.ask({ t: 'stop', session: id })).toEqual({ queued: ['', 'of the window', '', ''], keys: [K(1), null, null, K(3)] })
    expect(told(0)).toEqual([])
    // Also pushed, for a phone that the answer didn't reach.
    await sleep(5)
    expect([told(0), told(1)]).toEqual([['1 returned', '3 returned'], ['2 returned']])
    expect(await fates([1, 3])).toEqual(['returned', 'returned'])
  })

  it('a message Pi was just taking up when the stop came: taken, and its text is not handed back', async () => {
    const { r, id, pi, send, told, fates } = await setUp()
    await send(1, 'one')
    await send(2, 'two')
    pi.emitPi({ type: 'agent_start' })
    const take = pi.take
    // It was out of the queue already, and shows before Pi has settled.
    pi.take = async (cmd, mark) => {
      if (cmd.type === 'abort') {
        expect(await fates([1, 2])).toEqual(['waiting', 'waiting'])
        pi.emitPi({ type: 'message_start', message: { role: 'user', content: [{ type: 'text', text: 'one' }] } })
        pi.emitPi({ type: 'agent_settled' })
      }
      return take(cmd, mark)
    }
    expect(await r.ask({ t: 'stop', session: id })).toEqual({ queued: ['two'], keys: [K(2)] })
    await sleep(5)
    expect(told()).toEqual(['1 taken', '2 returned'])
  })

  it("the window's Stop returns them; its removal of one message sends the others on, and only what doesn't come again is returned", async () => {
    const { pi, key, send, told, fates, takes } = await setUp()
    await send(1, 'one')
    await send(2, 'two')
    await send(3, 'three', { images: [photo] })
    // As the window's store does it, taking out 'one'.
    await ipc(Channels.send, key, { type: 'clear_queue' })
    await windowSends(key, 'two', 'steer')
    // A phone's message that comes now waits its turn.
    const late = send(4, 'late')
    await sleep(5)
    expect(messagesOf(pi)).toEqual(['one', 'two', 'three', 'two'])
    await windowSends(key, 'three', 'steer')
    expect(await late).toBe('ok')
    expect([told(), await fates([1, 2, 3, 4])]).toEqual([['1 returned', '3 returned'], ['returned', 'waiting', 'returned', 'waiting']])
    takes('two')
    await sleep(1)
    expect(await fates([2])).toEqual(['taken'])
    await ipc(Channels.send, key, { type: 'clear_queue' })
    await ipc(Channels.send, key, { type: 'abort' })
    await sleep(1)
    expect(told()).toEqual(['1 returned', '3 returned', '2 taken', '4 returned'])
  })

  it.each(['a dialog of an extension stays open', 'the other phone goes on asking for models'])("a phone's message waits only briefly for the window's removal of one, also while %s", async (what) => {
    const { pi, key, send, told, r } = await setUp()
    await send(1, 'one')
    const take = pi.take
    pi.take = (cmd, mark) => (cmd.message === '/ask' ? new Promise(() => {}) : take(cmd, mark))
    let asked = 0
    const other = what.startsWith('a dialog') ? void windowSends(key, '/ask') : setInterval(() => void r.ask({ t: 'models' }, 1).then(() => asked++), 100)
    await sleep(1)
    await ipc(Channels.send, key, { type: 'clear_queue' })
    const from = performance.now()
    expect(await send(2, 'two')).toBe('ok')
    clearInterval(other)
    expect(performance.now() - from).toBeLessThan(2000)
    expect([told(), messagesOf(pi).at(-1), asked > 3]).toEqual([['1 returned'], 'two', other !== undefined])
  })

  it.each(['closes the session', 'crashes'])("the window %s in the middle of a run: a phone's message comes out of Pi's queue first, the window's own stay in it, in order and with their photos", async (what) => {
    const { pi, key, send, told, fates } = await setUp()
    pi.emitPi({ type: 'agent_start' })
    pi.emitPi({ type: 'message_start', message: { role: 'assistant', content: [] } })
    await send(1, 'one')
    await ipc(Channels.send, key, { type: 'steer', message: 'mine', images: [photo] })
    await send(2, 'two', { mode: 'followUp' }, 1)
    await windowSends(key, 'mine too', 'follow_up')
    const before = pi.sent.length
    await (what === 'crashes' ? closeAll() : ipc(Channels.close, key))
    expect(pi.sent.slice(before)).toEqual([{ type: 'clear_queue' }, { type: 'steer', message: 'mine', images: [photo] }, { type: 'follow_up', message: 'mine too' }])
    await sleep(5)
    expect([told(0), told(1), await fates([1])]).toEqual([['1 returned'], ['2 returned'], ['returned']])
  })

  it("a Pi that doesn't answer in time: the window's own go behind the clear all the same, one that is still on its way too", async () => {
    const { pi, key, send, told } = await setUp()
    pi.emitPi({ type: 'agent_start' })
    await ipc(Channels.send, key, { type: 'steer', message: 'mine', images: [photo] })
    await send(1, 'one', { images: [photo] })
    pi.take = (cmd) => (pi.sent.push(cmd), new Promise(() => {}))
    void ipc(Channels.send, key, { type: 'follow_up', message: 'mine too' })
    await sleep(1)
    const before = pi.sent.length
    await ipc(Channels.close, key)
    expect(pi.sent.slice(before)).toEqual([{ type: 'clear_queue' }, { type: 'steer', message: 'mine', images: [photo] }, { type: 'follow_up', message: 'mine too' }])
    await sleep(5)
    expect(told()).toEqual(['1 unknown'])
  })

  it('a session with no message of a phone waiting is closed as ever', async () => {
    const { pi, key, send, takes } = await setUp()
    pi.emitPi({ type: 'agent_start' })
    await send(1, 'one')
    takes('one')
    await windowSends(key, 'mine', 'steer')
    const before = pi.sent.length
    await ipc(Channels.close, key)
    expect(pi.sent.length).toBe(before)
  })

  it('Pi dies in the middle of a run, or does not clear its queue: nobody can tell what it took up last', async () => {
    const { pi, key, send, told } = await setUp()
    pi.emitPi({ type: 'agent_start' })
    await send(1, 'one')
    const take = pi.take
    pi.take = async (cmd, mark) => (cmd.type === 'clear_queue' ? { ok: false, error: 'no' } : take(cmd, mark))
    await ipc(Channels.close, key)
    await sleep(5)
    expect(told()).toEqual(['1 unknown'])
  })

  it('Pi dies, the session goes on in another conversation, or it is closed: what waits is returned, and stays known when the session is closed', async () => {
    const { pi, key, send, told, fates, r } = await setUp()
    await send(1, 'one')
    pi.file = join(root, 'proj', 'fork.jsonl')
    await ipc(Channels.send, key, { type: 'fork', entryId: 'x' })
    await sleep(1)
    expect(told()).toEqual(['1 returned'])
    await vi.waitFor(async () => expect(await send(2, 'two')).toBe('ok'))
    await ipc(Channels.close, key)
    await sleep(5)
    expect([told(), await fates([1, 2])]).toEqual([['1 returned', '2 returned'], ['returned', 'returned']])
    // Removed, the phone is nobody any more.
    r.host.removed('p1')
    expect(await fates([1, 2])).toEqual(['unknown', 'unknown'])
  })

  it('a phone that was behind is told once it has caught up; the last 1000 last words are kept, and every message without one', async () => {
    const { r, pi, send, told, takes, fates } = await setUp()
    await send(0, 'waits', { mode: 'followUp' })
    await send(1, 'one')
    const phone = r.phones[0]
    const push = phone.push
    phone.push = () => false
    takes('one')
    await sleep(1)
    phone.push = push
    expect(told()).toEqual([])
    r.host.caughtUp(phone)
    expect(told()).toEqual(['1 taken'])
    r.host.caughtUp(phone)
    expect(told()).toEqual(['1 taken'])
    pi.quick = true
    for (let n = 2; n <= 1001; n++) {
      await send(n, 'x')
      takes('x')
    }
    expect(await fates([0, 1, 2, 1001])).toEqual(['waiting', 'unknown', 'taken', 'taken'])
  }, 20_000)
})

describe('the list', () => {
  const rows = async (r: Remote): Promise<RemoteSession[]> => (await r.ask<{ sessions: RemoteSession[] }>({ t: 'sessions' })).sessions

  it('says what a session waits for, and how its last run ended, open and after a restart', async () => {
    const a = session('a.jsonl')
    const key = await windowOpens(a)
    const r = remote()
    const id = await r.id(a)
    await r.ask({ t: 'watch', session: id })
    const pi = pis[0]
    const row = async (): Promise<RemoteSession> => (await rows(r))[0]
    pi.emitPi({ type: 'agent_start' })
    pi.emitPi({ type: 'extension_ui_request', id: 'q', method: 'select', title: 'Allow powershell: npm test', options: ['Allow once', 'Allow powershell for this session', 'Deny'] })
    expect(await row()).toMatchObject({ status: 'running', waiting: 1, waitingFor: 'approval', activity: 'wants to run npm test' })
    await ipc(Channels.respondExtensionUi, key, { id: 'q', value: 'Deny' })
    pi.emitPi({ type: 'extension_ui_request', id: 'q2', method: 'confirm', title: 'Move this session?', message: '' })
    expect(await row()).toMatchObject({ waiting: 1, waitingFor: 'question', activity: 'Move this session?' })
    const last = { role: 'assistant', content: [], stopReason: 'aborted', timestamp: 1 }
    pi.emitPi({ type: 'message_end', message: last })
    pi.emitPi({ type: 'agent_settled', aborted: true })
    const stopped = await row()
    expect(stopped).toMatchObject({ status: 'idle', waiting: 0, ended: 'stopped' })
    expect(stopped).not.toHaveProperty('waitingFor')

    const entry = (message: object): void => appendFileSync(a, JSON.stringify({ type: 'message', id: 'e', message }) + '\n')
    entry(last)
    await ipc(Channels.close, key)
    await vi.waitFor(async () => expect(await row()).toMatchObject({ open: false, ended: 'stopped' }))
    const ended = async (): Promise<string | undefined> => (await ipc<SessionList>(Channels.listSessions)).sessions[0].ended
    entry({ ...last, stopReason: 'error', errorMessage: 'no' })
    expect(await ended()).toBe('failed')
    entry({ role: 'user', content: 'say "stopReason":"aborted"' }) // nobody answered: how it ended isn't known
    expect(await ended()).toBeUndefined()
    entry({ ...last, content: [{ type: 'text', text: '"user" "aborted"' }], stopReason: 'stop' })
    expect(await ended()).toBeUndefined()
  })

  it('read before a change and finished after it is read again', async () => {
    const a = session('a.jsonl')
    const r = remote()
    const id = await r.id(a)
    let go = (): void => {}
    h.listed = () => {
      h.listed = undefined
      return new Promise((done) => (go = done))
    }
    await ipc(Channels.renameSession, a, 'x') // so the list is read afresh
    const slow = rows(r)
    await vi.waitFor(() => expect(h.listed).toBeUndefined())
    await sleep(20)
    await ipc(Channels.archiveSession, a, true)
    go()
    expect((await slow).find((s) => s.id === id)?.archived).toBe(true)
    expect((await rows(r)).find((s) => s.id === id)?.archived).toBe(true)
  })

  it('caps archived sessions and the others apart', async () => {
    const files = Array.from({ length: 1005 }, (_, i) => session(`n${i}.jsonl`))
    const away = Array.from({ length: 1003 }, (_, i) => session(`x${i}.jsonl`))
    writeFileSync(archiveFile, JSON.stringify({ files: away }))
    const all = await rows(remote())
    expect([all.filter((s) => !s.archived).length, all.filter((s) => s.archived).length]).toEqual([1000, 1000])
    expect(files).toHaveLength(1005)
    expect([...all].sort((x, y) => y.updatedAt - x.updatedAt)).toEqual(all)
  }, 20_000)

  it('a session whose Pi died and that has no file is not listed any more', async () => {
    const key = await windowOpens()
    const r = remote()
    await vi.waitFor(async () => expect(await rows(r)).toHaveLength(1))
    pis[0].exit = { code: 1, signal: null, stderrTail: '' }
    pis[0].emit('exit', pis[0].exit)
    expect([await rows(r), access.keys().includes(key)]).toEqual([[], false])
  })
})

it('a snapshot says what time it is on the computer, and a helper is asked for on its own', async () => {
  const a = session('a.jsonl')
  await windowOpens(a)
  const r = remote()
  const id = await r.id(a)
  const before = Date.now()
  await (await r.ask<{ after(): void }>({ t: 'watch', session: id })).after()
  const snap = r.phones[0].pushes.find((p) => p.t === 'snapshot')!
  expect(snap.now).toBeGreaterThanOrEqual(before)
  expect(snap.now).toBeLessThanOrEqual(Date.now())
  const helper = { agent: 'scout', task: 'look\nhard' }
  pis[0].emitPi({ type: 'tool_execution_start', toolCallId: 'c', toolName: 'subagent', args: { tasks: [helper, helper] } })
  const item = r.phones[0].pushes.flatMap((p) => (p.t === 'update' ? p.ops : [])).flatMap((o) => (o.op === 'put' ? [o.item.id] : [])).at(-1)!
  expect(await r.ask({ t: 'subagent', session: id, item, index: 1 })).toEqual({ kind: 'scout', task: 'look\nhard', state: 'running', steps: [] })
  expect(await Promise.all([2, -1, 1.5, '1'].map((index) => r.code({ t: 'subagent', session: id, item, index } as Ask)))).toEqual(['not-found', 'invalid', 'invalid', 'invalid'])
  expect([await r.code({ t: 'subagent', session: id, item: 'i-999', index: 0 }), await r.code({ t: 'subagent', session: 's-x', item, index: 0 })]).toEqual(['not-found', 'not-found'])
})

describe('coming back', () => {
  const cases: [string, (key: SessionKey, r: Remote, id: string) => unknown, boolean][] = [
    ['a prompt of the window', (key) => windowSends(key, 'short'), true],
    ['a steering message of the window', (key) => windowSends(key, 'x', 'steer'), true],
    ['a follow-up of the window', (key) => windowSends(key, 'x', 'follow_up'), true],
    ['a prompt of a phone', (_k, r, id) => r.ask({ t: 'send', session: id, text: 'short', mode: 'prompt' }), true],
    ['a run an extension or a skill starts', () => pis[0].emitPi({ type: 'agent_start' }), true],
    ['reading it, and the level the window sends', (key) => Promise.all([ipc(Channels.send, key, { type: 'get_messages' }), windowSends(key, '/opm-permissions ask')]), false],
    ['a phone watching it', (_k, r, id) => r.ask({ t: 'watch', session: id }), false],
    ['a command that starts no run', (key) => windowSends(key, '/quiet'), false]
  ]
  it.each(cases)('%s', async (_what, act, back) => {
    const a = session('a.jsonl')
    await ipc(Channels.archiveSession, a, true)
    const key = await windowOpens(a)
    const r = remote()
    const id = await r.id(a)
    expect((await r.ask<{ sessions: RemoteSession[] }>({ t: 'sessions' })).sessions[0]).toMatchObject({ archived: true, open: true })
    await act(key, r, id)
    await sleep(10)
    expect(await listed()).toEqual({ 'a.jsonl': !back })
    expect(changes()).toEqual(back ? [{ file: a, key, what: 'unarchived' }] : [])
    if (back) await vi.waitFor(() => expect(lastList(r.phones[0])?.[0].archived).toBeUndefined(), { timeout: 1000 })
  })
})
