// The open path the window and the phone share (src/main/ipc.ts), with Electron and Pi faked: one Pi per session file
// whichever side asks first (review 17), whatever file it has got to, and what remote control hears of the window's commands.
import { EventEmitter } from 'node:events'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Channels, type SessionKey, type SessionSummary } from '../../shared/ipc'
import { RemoteHost } from './host'
import type { Connection } from './server'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  startPi: vi.fn(),
  release: [] as (() => void)[],
  /** Every path node:fs was called with, synchronously. */
  touched: [] as string[],
  /** Each Pi: where it writes, what a command does to it, and how long each kind of reply takes. */
  pis: [] as { file: string; run?: (cmd: { type: string }) => Promise<unknown>; slow: Record<string, number>; level: string; ran: string[]; texts: string[]; levels: string[]; refuse?: boolean; log: string[]; die: () => void }[],
  /** How the next Pis start out. */
  next: {} as { slow?: Record<string, number>; refuse?: boolean; run?: (cmd: { type: string }) => Promise<unknown> },
  order: [] as string[]
}))
vi.mock('electron', () => ({
  app: { getPath: () => '', quit: vi.fn() },
  BrowserWindow: class {},
  Notification: class {
    on = vi.fn()
    show = vi.fn()
    close = vi.fn()
  },
  clipboard: {},
  shell: {},
  dialog: {},
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => h.handlers.set(channel, fn) }
}))
vi.mock('node:fs', async (orig) => {
  const fs = await orig<typeof import('node:fs')>()
  const watched = <F extends (...a: never[]) => unknown>(f: F): F => Object.assign((...a: Parameters<F>) => (h.touched.push(String(a[0])), f(...a)), f) as F
  const realpathSync = Object.assign(watched(fs.realpathSync), { native: watched(fs.realpathSync.native) })
  const over = { realpathSync, statSync: watched(fs.statSync), lstatSync: watched(fs.lstatSync), existsSync: watched(fs.existsSync), readdirSync: watched(fs.readdirSync), readlinkSync: watched(fs.readlinkSync) }
  return { ...fs, ...over, default: { ...fs, ...over } }
})
vi.mock('../voice', () => ({ voiceStatus: vi.fn(), transcribe: vi.fn() }))
vi.mock('../env', () => ({ getEnvironment: vi.fn() }))
vi.mock('../pi/pi-process', () => ({ startPi: h.startPi }))

const { registerIpc, closeAll } = await import('../ipc')
const access = registerIpc(() => null)
access.hub.setMaxListeners(0) // the app has one host, these tests one each
const cwd = process.cwd()
/** Absolute as this platform writes it. */
const at = (name: string): string => resolve('/sessions', name)
const FILE = at('a.jsonl')
const windowOpens = (sessionFile?: string): Promise<{ key: SessionKey }> => h.handlers.get(Channels.open)!({}, { cwd, sessionFile }) as Promise<{ key: SessionKey }>
const windowSends = (key: SessionKey, cmd: { type: string; [k: string]: unknown }): Promise<unknown> => h.handlers.get(Channels.send)!({}, key, cmd) as Promise<unknown>
const letPiStart = (): void => h.release.splice(0).forEach((f) => f())

/** Remote control on, with one phone and FILE in the sessions folder. */
function remote(file = FILE, levelMs?: number, resendMs?: number): { host: RemoteHost; c: Connection; opened: string[] } {
  const summary: SessionSummary = { file, id: 'a', cwd, name: 'a', updatedAt: 1 }
  const c: Connection = { id: 1, phone: { id: 'p', name: 'p', tokenHash: '', pairedAt: 0 }, wantsSessions: false, lagging: false, push: () => true }
  const opened: string[] = []
  const host = new RemoteHost({
    ...access,
    listSessions: async () => ({ sessions: [summary], unreadable: 0 }),
    isFolder: () => true,
    fallbackModels: async () => [],
    home: '/home',
    levelMs,
    resendMs,
    connections: () => [c],
    window: { opened: (i) => opened.push(i.key), dialogSettled: () => {}, model: () => {} }
  })
  host.start()
  return { host, c, opened }
}

beforeEach(async () => {
  await closeAll()
  h.release = []
  h.order = []
  h.pis = []
  h.next = {}
  h.startPi.mockReset().mockImplementation(async (_cwd: string, file: string | undefined) => {
    await new Promise<void>((r) => h.release.push(r))
    const state: (typeof h.pis)[number] = { file: file ?? at(`new-${h.pis.length}.jsonl`), slow: {}, level: 'ask', ran: [], texts: [], levels: [], log: [], die: () => {}, ...h.next }
    h.pis.push(state)
    const pi = Object.assign(new EventEmitter(), {
      exit: undefined as object | undefined,
      close: vi.fn(async () => {}),
      respondExtensionUi: vi.fn(),
      send: vi.fn(async (cmd: { type: string; message?: string }) => {
        h.order.push(cmd.type)
        // Like Pi: commands take effect in the order they arrive, whenever their replies come.
        const level = /^\/opm-permissions (.*)$/.exec(cmd.message ?? '')?.[1]
        if (level) state.levels.push((state.level = level))
        else if (cmd.type === 'prompt') state.texts.push(cmd.message ?? '') && state.ran.push(state.level)
        if (!level && !cmd.type.startsWith('get_')) state.log.push(cmd.message ?? cmd.type)
        const wait = state.slow[level ? 'level' : cmd.type]
        if (wait) await new Promise((r) => setTimeout(r, wait))
        if (level) return { ok: true, data: { disposition: state.refuse ? 'started' : 'handled' } }
        if (cmd.type === 'get_messages') return { ok: true, data: { messages: [] } }
        if (cmd.type === 'get_state') return { ok: true, data: { sessionFile: state.file } }
        return Promise.resolve(state.run?.(cmd)).then(
          (data) => ({ ok: true, data }),
          (e: Error) => ({ ok: false, error: e.message })
        )
      })
    })
    state.die = () => pi.emit('exit', (pi.exit = { code: 1, signal: null, stderrTail: '' }))
    return pi
  })
})

describe('one Pi per session file', () => {
  it('a phone that taps a session the window is still opening gets that one', async () => {
    const { host, c, opened } = remote()
    const { sessions } = (await host.handle(c, { t: 'sessions', id: '1' })) as { sessions: { id: string }[] }
    const byWindow = windowOpens(FILE)
    const byPhone = host.handle(c, { t: 'watch', id: '2', session: sessions[0].id })
    await vi.waitFor(() => expect(h.release).toHaveLength(1))
    await new Promise((r) => setTimeout(r, 20))
    letPiStart()
    const { key } = await byWindow
    await byPhone
    expect(h.startPi).toHaveBeenCalledTimes(1)
    expect(access.keys()).toEqual([key])
    expect(host.remoteIdOf(key)).toBe(sessions[0].id)
    expect(opened).toEqual([]) // the window has it already
    host.stop()
  })

  it('the window asking for one the phone is opening, or has open, gets that one, and then keeps it', async () => {
    const onOpened = vi.fn()
    const byPhone = access.open({ cwd, sessionFile: FILE }, onOpened)
    const byWindow = windowOpens(FILE)
    letPiStart()
    const { key } = await byPhone
    expect(await byWindow).toEqual({ key })
    expect(await windowOpens(FILE)).toEqual({ key })
    expect(h.startPi).toHaveBeenCalledTimes(1)
    await access.abandon(key) // remote control was turned off while the phone opened it
    expect(access.keys()).toEqual([key])
  })

  it('a session only the phone asked for closes when it gives up; one that failed to start can be tried again', async () => {
    const run = access.open({ cwd, sessionFile: FILE }, () => {})
    letPiStart()
    await access.abandon((await run).key)
    expect(access.keys()).toEqual([])
    h.startPi.mockRejectedValueOnce(new Error('no'))
    await expect(windowOpens(FILE)).rejects.toThrow('no')
    const again = windowOpens(FILE)
    letPiStart()
    const { key } = await again
    expect(access.keys()).toEqual([key])
  })

  it('a fork leaves the file it was opened on, so that one can be opened again; remote control hears of it before Pi', async () => {
    const run = windowOpens(FILE)
    letPiStart()
    const { key } = await run
    const heard = (_k: SessionKey, cmd: { type: string }): void => void h.order.push(`sending ${cmd.type}`)
    access.hub.on('sending', heard)
    h.order = []
    h.pis[0].run = async () => ((h.pis[0].file = at('clone.jsonl')), { cancelled: false })
    await windowSends(key, { type: 'clone' })
    access.hub.off('sending', heard)
    expect(h.order).toEqual(['sending clone', 'clone', 'get_state'])
    const second = windowOpens(FILE)
    letPiStart()
    expect((await second).key).not.toBe(key)
    expect(await windowOpens(at('clone.jsonl'))).toEqual({ key })
    expect(h.startPi).toHaveBeenCalledTimes(2)
  })

  it('a new session is known by the file Pi gave it', async () => {
    const run = windowOpens()
    letPiStart()
    const { key } = await run
    await vi.waitFor(() => expect(access.get(key)?.sessionFile).toBe(at('new-0.jsonl')))
    expect(await access.open({ cwd, sessionFile: at('new-0.jsonl') }, () => {})).toEqual({ key })
    expect(h.startPi).toHaveBeenCalledTimes(1)
  })

  it('a cancelled or failed fork stays on its file; one still being decided is waited for', async () => {
    const run = windowOpens(FILE)
    letPiStart()
    const { key } = await run
    for (const end of [{ cancelled: true }, new Error('no entry')]) {
      let decide: () => void = () => {}
      h.pis[0].run = () => new Promise((res, rej) => (decide = () => (end instanceof Error ? rej(end) : res(end))))
      const fork = windowSends(key, { type: 'fork', entryId: 'e' })
      const during = access.open({ cwd, sessionFile: FILE }, () => {})
      await new Promise((r) => setTimeout(r, 5))
      expect(h.startPi).toHaveBeenCalledTimes(1)
      decide()
      await fork
      expect(await during).toEqual({ key })
      expect(await windowOpens(FILE)).toEqual({ key })
    }
    expect(h.startPi).toHaveBeenCalledTimes(1)
  })

  it("a fork by an extension's command is noticed when the command ends", async () => {
    const run = windowOpens(FILE)
    letPiStart()
    const { key } = await run
    h.pis[0].run = async () => ((h.pis[0].file = at('ext.jsonl')), { disposition: 'handled' })
    await windowSends(key, { type: 'prompt', message: '/their-fork' })
    expect(await windowOpens(at('ext.jsonl'))).toEqual({ key })
    const second = windowOpens(FILE)
    letPiStart()
    expect((await second).key).not.toBe(key)
  })
})

describe('the same file, however its path is written', () => {
  const MIXED = at('Some-Session.jsonl')
  const others = process.platform === 'win32' ? [MIXED.replaceAll('\\', '/'), MIXED.toLowerCase(), MIXED.toUpperCase()] : process.platform === 'darwin' ? [MIXED.toUpperCase()] : [at('x/../Some-Session.jsonl')]

  it("the window's path, the list's and Pi's all lead to the one Pi, which the phone sees once", async () => {
    for (const other of others) {
      await closeAll()
      h.startPi.mockClear()
      h.pis = []
      const { host, c } = remote(other) // the list
      const run = windowOpens(MIXED) // the window
      letPiStart()
      const { key } = await run
      h.pis[0].file = other // Pi, asked again when a command ends
      h.pis[0].run = async () => ({ disposition: 'handled' })
      await windowSends(key, { type: 'prompt', message: '/some-command' })
      expect(await windowOpens(MIXED)).toEqual({ key })
      expect(await windowOpens(other)).toEqual({ key })
      const { sessions } = (await host.handle(c, { t: 'sessions', id: '1' })) as { sessions: { id: string; open: boolean }[] }
      expect(sessions).toEqual([expect.objectContaining({ id: host.remoteIdOf(key), open: true })])
      expect(h.startPi).toHaveBeenCalledTimes(1)
      host.stop()
    }
  })
})

describe("the owner's level and a phone's message at the same time", () => {
  const LOOSE = ['read-only', 'ask', 'auto-edit', 'full']
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

  // Two choices of the owner, each told to main and sent to the session, in either order; a message from the phone at
  // every point between; replies quick or slow; the steps in one go or with time between them.
  for (const [start, ...choices] of [
    ['full', 'read-only', 'auto-edit'],
    ['read-only', 'full', 'ask'],
    ['full', 'ask', 'read-only']
  ])
    it(`${[start, ...choices].join(', then ')}: Pi ends at the last, and no message runs at a looser one`, { timeout: 30_000 }, async () => {
      const { host, c } = remote()
      for (const toldFirst of [true, false])
        for (const slow of [{}, { get_state: 4 }, { level: 4 }, { get_state: 3, level: 6 }] as Record<string, number>[])
          for (const gap of [0, 2])
            for (let place = 0; place <= 4; place++) {
              const run = windowOpens()
              letPiStart()
              const { key } = await run
              const pi = h.pis.at(-1)!
              host.setLevel(start)
              await windowSends(key, { type: 'prompt', message: `/opm-permissions ${start}` })
              const session = host.remoteIdOf(key)!
              pi.slow = slow
              let owner = start
              const all: Promise<unknown>[] = []
              const looser: string[] = []
              const ran = pi.ran
              const push = ran.push.bind(ran)
              ran.push = (level) => (LOOSE.indexOf(level) > LOOSE.indexOf(owner) && looser.push(`${level} while at ${owner}`), push(level))
              const steps = choices.flatMap((level) => {
                const tell = (): void => ((owner = level), host.setLevel(level))
                const send = (): void => ((owner = level), void all.push(windowSends(key, { type: 'prompt', message: `/opm-permissions ${level}` })))
                return toldFirst ? [tell, send] : [send, tell]
              })
              steps.splice(place, 0, () => void all.push(host.handle(c, { t: 'send', id: '1', session, text: 'go', mode: 'prompt' })))
              for (const step of steps) {
                step()
                if (gap) await wait(gap)
              }
              await Promise.all(all)
              const where = JSON.stringify({ toldFirst, slow, gap, place, levels: pi.levels })
              expect(looser, where).toEqual([])
              expect(pi.ran, where).toHaveLength(1)
              expect(pi.level, where).toBe(choices.at(-1))
              await h.handlers.get(Channels.close)!({}, key)
            }
      host.stop()
    })
})

describe('nothing the phone does closes a session the window uses', () => {
  const ids = async (host: RemoteHost, c: Connection): Promise<string> => ((await host.handle(c, { t: 'sessions', id: 'l' })) as { sessions: { id: string }[] }).sessions[0].id

  for (const how of ['refuses', 'never answers'] as const)
    for (const inWindow of [true, false])
      it(`Pi ${how} the level while the phone opens a session${inWindow ? ' the window opens too: it stays, without the phone' : ': it is closed'}`, async () => {
        const { host, c } = remote(FILE, 40)
        const id = await ids(host, c)
        const watch = host.handle(c, { t: 'watch', id: '1', session: id })
        const failed = expect(watch).rejects.toThrow(/couldn't take the computer's permission level/)
        await vi.waitFor(() => expect(h.release).toHaveLength(1))
        const byWindow = inWindow ? windowOpens(FILE) : undefined
        h.next = how === 'refuses' ? { refuse: true } : { slow: { level: 100 } }
        letPiStart()
        await failed
        expect(access.keys()).toEqual(byWindow ? [(await byWindow).key] : [])
        if (byWindow) {
          await expect(host.handle(c, { t: 'send', id: '2', session: id, text: 'go', mode: 'prompt' })).rejects.toThrow(/couldn't take the computer's permission level/)
          expect(h.pis[0].texts).toEqual([])
          // The window's own level goes through: the phone may use it again.
          Object.assign(h.pis[0], { refuse: false, slow: {} })
          await windowSends((await byWindow).key, { type: 'prompt', message: '/opm-permissions ask' })
          await host.handle(c, { t: 'send', id: '3', session: id, text: 'go', mode: 'prompt' })
          expect(h.pis[0].texts).toEqual(['go'])
        }
        host.stop()
      })

  for (const [what, cmd, stays] of [
    ['the owner writes in it', { type: 'prompt', message: 'hello' }, true],
    ['the window only shows it', { type: 'get_messages' }, false],
    ['the window only sends its level', { type: 'prompt', message: '/opm-permissions ask' }, false]
  ] as const)
    it(`a session the phone starts whose model can't be chosen ${stays ? 'stays' : 'closes'} when ${what}`, async () => {
      const { host, c } = remote()
      await host.handle(c, { t: 'sessions', id: '0' })
      const { folders } = (await host.handle(c, { t: 'folders', id: '1' })) as { folders: { id: string }[] }
      const model = host.models.remote({ provider: 'p', id: 'm' }).id
      const start = host.handle(c, { t: 'start', id: '2', folder: folders[0].id, model })
      const failed = expect(start).rejects.toThrow(/model couldn't be chosen/)
      await vi.waitFor(() => expect(h.release).toHaveLength(1))
      let refuse: () => void = () => {}
      h.next.run = (x) => (x.type === 'set_model' ? new Promise((_, no) => (refuse = () => no(new Error('no key')))) : Promise.resolve({}))
      letPiStart()
      await vi.waitFor(() => expect(h.order).toContain('set_model'))
      const [key] = access.keys()
      await windowSends(key, cmd)
      refuse()
      await failed
      expect(access.keys()).toEqual(stays ? [key] : [])
      host.stop()
    })
})

describe('a session file on a share', () => {
  const shares = process.platform === 'win32' ? ['\\\\host\\share\\a.jsonl', '//host/share/a.jsonl'] : ['//host/share/a.jsonl']

  it('is not touched before the folder is refused, nor by comparing it with the open ones', async () => {
    const run = windowOpens(FILE)
    letPiStart()
    await run
    h.touched = []
    for (const file of shares) {
      for (const folder of ['//host/share', undefined]) await expect(h.handlers.get(Channels.open)!({}, { cwd: folder, sessionFile: file })).rejects.toThrow()
      // With a local folder Pi gets the path, as before; the app itself still doesn't look.
      const open = windowOpens(file)
      letPiStart()
      await open
      await windowOpens(FILE)
    }
    expect(h.touched).toContain(cwd) // the watch works
    expect(h.touched.filter((p) => /^[\\/]{2}/.test(p))).toEqual([])
  })
})

describe("a phone's messages keep their order", () => {
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

  it('while the owner changes the level, however the answers fall', { timeout: 30_000 }, async () => {
    const { host, c } = remote()
    for (const slow of [{ level: 4 }, { level: 2, get_state: 5 }, {}] as Record<string, number>[])
      for (const gap of [0, 1, 3])
        for (let change = 0; change <= 4; change++) {
          const run = windowOpens()
          letPiStart()
          const { key } = await run
          const pi = h.pis.at(-1)!
          await windowSends(key, { type: 'prompt', message: '/opm-permissions full' })
          const session = host.remoteIdOf(key)!
          pi.slow = slow
          const all: Promise<unknown>[] = []
          for (let i = 0; i <= 4; i++) {
            if (i === change) all.push(windowSends(key, { type: 'prompt', message: '/opm-permissions read-only' }))
            if (i < 4) all.push(host.handle(c, { t: 'send', id: `${i}`, session, text: `m${i}`, mode: 'prompt' }))
            if (gap) await wait(gap)
          }
          await Promise.all(all)
          expect(pi.texts, JSON.stringify({ slow, gap, change })).toEqual(['m0', 'm1', 'm2', 'm3'])
          await h.handlers.get(Channels.close)!({}, key)
        }
    host.stop()
  })
})

describe('what ends the run or the session: a waiting message goes to Pi before it, or never', () => {
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  type Ends = { host: RemoteHost; c: Connection; other: Connection; key: SessionKey; session: string; pi: (typeof h.pis)[number] }
  const move = (type: string) => (x: Ends): Promise<unknown> => {
    x.pi.run = async (cmd) => (cmd.type === type ? ((x.pi.file = at(`moved-${x.key}.jsonl`)), { cancelled: false }) : {})
    return windowSends(x.key, { type })
  }
  /** `mark`: how it shows in what Pi got, where it does. `goesOn`: the session takes a message sent after it. */
  const enders: [string, { end(x: Ends): unknown; mark?: string; goesOn?: boolean; why: RegExp }][] = [
    ["the phone's Stop", { end: (x) => x.host.handle(x.c, { t: 'stop', id: 's', session: x.session }), mark: 'abort', goesOn: true, why: /was stopped/ }],
    ["another phone's Stop", { end: (x) => x.host.handle(x.other, { t: 'stop', id: 's', session: x.session }), mark: 'abort', goesOn: true, why: /was stopped/ }],
    ["the window's Stop", { end: (x) => windowSends(x.key, { type: 'abort' }), mark: 'abort', goesOn: true, why: /was stopped/ }],
    ['a clone', { end: move('clone'), mark: 'clone', goesOn: true, why: /another conversation/ }],
    ['a new session', { end: move('new_session'), mark: 'new_session', goesOn: true, why: /another conversation/ }],
    ['compacting', { end: (x) => windowSends(x.key, { type: 'compact' }), mark: 'compact', goesOn: true, why: /compacted/ }],
    ['closing it', { end: (x) => h.handlers.get(Channels.close)!({}, x.key), why: /has ended/ }],
    ['Pi stopping', { end: (x) => x.pi.die(), why: /has ended/ }],
    ['remote control off', { end: (x) => x.host.stop(), why: /turned off/ }],
    ['Remove', { end: (x) => x.host.removed('p'), why: /removed/ }]
  ]

  for (const [name, { end, mark, goesOn, why }] of enders)
    it(name, { timeout: 30_000 }, async () => {
      let cancelled = 0
      for (const slow of [{}, { level: 4 }, { level: 9, get_state: 3 }, { level: 3, clear_queue: 9 }] as Record<string, number>[])
        for (const gap of [0, 2, 6]) {
          const { host, c } = remote()
          const other: Connection = { ...c, id: 2, phone: { ...c.phone, id: 'q' } }
          const run = windowOpens(FILE)
          letPiStart()
          const { key } = await run
          await windowSends(key, { type: 'prompt', message: '/opm-permissions ask' })
          const pi = h.pis.at(-1)!
          const session = host.remoteIdOf(key)!
          pi.slow = slow
          const send = (by: Connection, text: string, mode: 'prompt' | 'steer' | 'followUp'): Promise<unknown> =>
            host.handle(by, { t: 'send', id: text, session, text, mode } as Parameters<RemoteHost['handle']>[1]).then(
              () => 'sent',
              (e: unknown) => e
            )
          // From this phone, and from another, which Remove leaves alone.
          const texts = name === 'Remove' ? ['one', 'two'] : ['one', 'two', 'three']
          const replies = [send(c, 'one', 'prompt'), send(c, 'two', 'steer'), ...(texts[2] ? [send(other, 'three', 'followUp')] : [])]
          if (gap) await wait(gap)
          const before = pi.log.length
          const ended = end({ host, c, other, key, session, pi })
          const later = goesOn ? send(c, 'later', 'prompt') : undefined
          await ended
          const got = await Promise.all(replies)
          expect(await later).toBe(goesOn ? 'sent' : undefined)
          await wait(12) // time for a late answer to let one through
          const where = JSON.stringify({ slow, gap, log: pi.log })
          const cut = mark ? pi.log.indexOf(mark) : before
          expect(cut, where).toBeGreaterThanOrEqual(0)
          texts.forEach((text, i) => {
            const at = pi.log.indexOf(text)
            if (at >= 0) {
              expect(at, `${text} ${where}`).toBeLessThan(cut)
              expect(got[i]).toBe('sent')
            } else {
              cancelled++
              expect(got[i], where).toMatchObject({ code: 'failed', message: expect.stringMatching(why) })
              expect((got[i] as Error).message).toMatch(/wasn't sent/)
            }
          })
          if (goesOn) expect(pi.log.indexOf('later'), where).toBeGreaterThan(cut)
          host.stop()
          // Opened again, on the same file: nothing comes after all.
          await h.handlers.get(Channels.close)!({}, key)
          const again = windowOpens(FILE)
          letPiStart()
          const next = (await again).key
          await wait(2)
          expect(h.pis.at(-1)!.log).toEqual([])
          await h.handlers.get(Channels.close)!({}, next)
        }
      expect(cancelled).toBeGreaterThan(0)
    })

  it("the window's Stop is two commands: a message that comes between them waits, and isn't sent", async () => {
    const { host, c } = remote()
    const run = windowOpens(FILE)
    letPiStart()
    const { key } = await run
    const steer = (text: string): Promise<unknown> => host.handle(c, { t: 'send', id: text, session: host.remoteIdOf(key)!, text, mode: 'steer' })
    await windowSends(key, { type: 'prompt', message: '/opm-permissions ask' })
    await windowSends(key, { type: 'clear_queue' })
    const between = steer('between').catch((e: unknown) => e)
    await new Promise((r) => setTimeout(r, 20))
    await windowSends(key, { type: 'abort' })
    expect(await between).toMatchObject({ code: 'failed', message: expect.stringMatching(/stopped.*wasn't sent/) })
    expect(h.pis[0].log).toEqual(['clear_queue', 'abort'])
    await steer('after')
    expect(h.pis[0].log).toEqual(['clear_queue', 'abort', 'after'])
    host.stop()
  })

  it("a message whose time runs out while the window changes what waits is told so", async () => {
    const { host, c } = remote(FILE, 40)
    const run = windowOpens(FILE)
    letPiStart()
    const { key } = await run
    await windowSends(key, { type: 'prompt', message: '/opm-permissions ask' })
    await windowSends(key, { type: 'clear_queue' })
    await expect(host.handle(c, { t: 'send', id: '1', session: host.remoteIdOf(key)!, text: 'x', mode: 'steer' })).rejects.toMatchObject({ code: 'failed', message: expect.stringMatching(/being changed on the computer.*wasn't sent/) })
    expect(h.pis[0].log).toEqual(['clear_queue'])
    host.stop()
  })

  it("a message goes on after a clear_queue of the window's that no Stop follows; when one does after all, it is cleared from Pi's queue too", async () => {
    const { host, c } = remote(FILE, undefined, 10)
    const run = windowOpens(FILE)
    letPiStart()
    const { key } = await run
    const steer = (text: string): Promise<unknown> => host.handle(c, { t: 'send', id: text, session: host.remoteIdOf(key)!, text, mode: 'steer' })
    await windowSends(key, { type: 'prompt', message: '/opm-permissions ask' })
    await windowSends(key, { type: 'clear_queue' })
    await steer('between')
    await windowSends(key, { type: 'abort' })
    expect(h.pis[0].log).toEqual(['clear_queue', 'between', 'clear_queue', 'abort'])
    await steer('before')
    await windowSends(key, { type: 'clear_queue' })
    await windowSends(key, { type: 'abort' })
    expect(h.pis[0].log.slice(4)).toEqual(['before', 'clear_queue', 'abort'])
    host.stop()
  })
})
