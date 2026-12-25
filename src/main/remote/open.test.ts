// The open path the window and the phone share (src/main/ipc.ts), with Electron and Pi faked: one Pi per session file
// whichever side asks first (review 17), whatever file it has got to, and what remote control hears of the window's commands.
import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Channels, type SessionKey, type SessionSummary } from '../../shared/ipc'
import { RemoteHost } from './host'
import type { Connection } from './server'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  startPi: vi.fn(),
  release: [] as (() => void)[],
  /** Each Pi: where it writes, and what a command does to it. */
  pis: [] as { file: string; run?: (cmd: { type: string }) => Promise<unknown> }[],
  order: [] as string[]
}))
vi.mock('electron', () => ({
  app: { getPath: () => '', quit: vi.fn() },
  BrowserWindow: class {},
  Notification: class {},
  clipboard: {},
  shell: {},
  dialog: {},
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => h.handlers.set(channel, fn) }
}))
vi.mock('../voice', () => ({ voiceStatus: vi.fn(), transcribe: vi.fn() }))
vi.mock('../env', () => ({ getEnvironment: vi.fn() }))
vi.mock('../pi/pi-process', () => ({ startPi: h.startPi }))

const { registerIpc, closeAll } = await import('../ipc')
const access = registerIpc(() => null)
const cwd = process.cwd()
const FILE = '/sessions/a.jsonl'
const windowOpens = (sessionFile?: string): Promise<{ key: SessionKey }> => h.handlers.get(Channels.open)!({}, { cwd, sessionFile }) as Promise<{ key: SessionKey }>
const windowSends = (key: SessionKey, cmd: { type: string; [k: string]: unknown }): Promise<unknown> => h.handlers.get(Channels.send)!({}, key, cmd) as Promise<unknown>
const letPiStart = (): void => h.release.splice(0).forEach((f) => f())

beforeEach(async () => {
  await closeAll()
  h.release = []
  h.order = []
  h.pis = []
  h.startPi.mockReset().mockImplementation(async (_cwd: string, file: string | undefined) => {
    await new Promise<void>((r) => h.release.push(r))
    const state: (typeof h.pis)[number] = { file: file ?? `/sessions/new-${h.pis.length}.jsonl` }
    h.pis.push(state)
    return Object.assign(new EventEmitter(), {
      exit: undefined,
      close: vi.fn(async () => {}),
      respondExtensionUi: vi.fn(),
      send: vi.fn(async (cmd: { type: string }) => {
        h.order.push(cmd.type)
        if (cmd.type === 'get_messages') return { ok: true, data: { messages: [] } }
        if (cmd.type === 'get_state') return { ok: true, data: { sessionFile: state.file } }
        return { ok: true, data: await state.run?.(cmd) }
      })
    })
  })
})

describe('one Pi per session file', () => {
  it('a phone that taps a session the window is still opening gets that one', async () => {
    const summary: SessionSummary = { file: FILE, id: 'a', cwd, name: 'a', updatedAt: 1 }
    const conns: Connection[] = []
    const opened: string[] = []
    const host = new RemoteHost({
      ...access,
      listSessions: async () => ({ sessions: [summary], unreadable: 0 }),
      isFolder: () => true,
      fallbackModels: async () => [],
      home: '/home',
      connections: () => conns,
      window: { opened: (i) => opened.push(i.key), dialogSettled: () => {}, model: () => {} }
    })
    host.start()
    const pushes: string[] = []
    const c: Connection = { id: 1, phone: { id: 'p', name: 'p', tokenHash: '', pairedAt: 0 }, wantsSessions: false, lagging: false, push: (j) => pushes.push(j) > 0 }
    conns.push(c)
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
    h.pis[0].run = async () => ((h.pis[0].file = '/sessions/clone.jsonl'), { cancelled: false })
    await windowSends(key, { type: 'clone' })
    access.hub.off('sending', heard)
    expect(h.order).toEqual(['sending clone', 'clone', 'get_state'])
    const second = windowOpens(FILE)
    letPiStart()
    expect((await second).key).not.toBe(key)
    expect(await windowOpens('/sessions/clone.jsonl')).toEqual({ key })
    expect(h.startPi).toHaveBeenCalledTimes(2)
  })

  it('a new session is known by the file Pi gave it', async () => {
    const run = windowOpens()
    letPiStart()
    const { key } = await run
    await vi.waitFor(() => expect(access.get(key)?.sessionFile).toBe('/sessions/new-0.jsonl'))
    expect(await access.open({ cwd, sessionFile: '/sessions/new-0.jsonl' }, () => {})).toEqual({ key })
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
    h.pis[0].run = async () => ((h.pis[0].file = '/sessions/ext.jsonl'), { disposition: 'handled' })
    await windowSends(key, { type: 'prompt', message: '/their-fork' })
    expect(await windowOpens('/sessions/ext.jsonl')).toEqual({ key })
    const second = windowOpens(FILE)
    letPiStart()
    expect((await second).key).not.toBe(key)
  })
})
