// The v2 IPC handlers in src/main/ipc.ts, with Electron, Pi, voice and env mocked.
import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WebContents } from 'electron'
import { Channels, MAX_WAV_BYTES } from '../shared/ipc'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  transcribe: vi.fn(async () => ({ text: 'hello' })),
  getEnvironment: vi.fn(async (cwd: string) => ({ cwd, providers: [] })),
  respond: vi.fn(),
  send: vi.fn(),
  startPi: vi.fn(),
  quitting: false
}))

vi.mock('electron', () => ({
  BrowserWindow: class {},
  dialog: {},
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => h.handlers.set(channel, fn) }
}))
vi.mock('./voice', () => ({ voiceStatus: async () => ({ ready: true }), transcribe: h.transcribe }))
vi.mock('./env', () => ({ getEnvironment: h.getEnvironment }))
vi.mock('./pi/pi-process', () => ({ startPi: h.startPi }))

/** A fake PiProcess: an emitter with the methods ipc.ts calls. */
function fakePi(): EventEmitter & { exit: undefined; close: ReturnType<typeof vi.fn>; respondExtensionUi: typeof h.respond } {
  return Object.assign(new EventEmitter(), { exit: undefined, close: vi.fn(async () => {}), respondExtensionUi: h.respond })
}
type Start = (cwd: string, file: string | undefined, opts: { onSpawn?: (p: unknown) => void }) => Promise<unknown>
const startWith = (fn: (pi: ReturnType<typeof fakePi>) => Promise<void> | void): void =>
  void h.startPi.mockImplementation((async (_cwd, _file, opts) => {
    const pi = fakePi()
    opts.onSpawn?.(pi)
    await fn(pi)
    return pi
  }) as Start)

const { registerIpc, isExtensionUiResponse, isNetworkPath, refuseNetworkFolder, closeAllWhenRendererResets } = await import('./ipc')
const win = { isDestroyed: () => false, webContents: { send: h.send } }
registerIpc(
  () => win as never,
  () => h.quitting
)
const call = (channel: string, ...args: unknown[]): unknown => h.handlers.get(channel)!({}, ...args)

beforeEach(() => {
  vi.clearAllMocks()
  h.quitting = false
  startWith(() => {})
})

describe('transcribe', () => {
  it('passes an ArrayBuffer of at most 10 MB to the voice module', async () => {
    const wav = new ArrayBuffer(MAX_WAV_BYTES)
    expect(await call(Channels.transcribe, wav)).toEqual({ text: 'hello' })
    expect(h.transcribe).toHaveBeenCalledWith(wav)
  })

  it.each([
    ['a string', 'RIFF....'],
    ['a typed array', new Uint8Array(4)],
    ['nothing', undefined],
    ['an object', { byteLength: 4 }]
  ])('rejects %s without calling the voice module', async (_, input) => {
    expect(await call(Channels.transcribe, input)).toEqual({ error: expect.stringMatching(/ArrayBuffer/) })
    expect(h.transcribe).not.toHaveBeenCalled()
  })

  it('rejects a recording over 10 MB without calling the voice module', async () => {
    expect(await call(Channels.transcribe, new ArrayBuffer(MAX_WAV_BYTES + 1))).toEqual({ error: 'The recording is over 10 MB.' })
    expect(h.transcribe).not.toHaveBeenCalled()
  })
})

describe('getEnvironment', () => {
  it('returns { error } for an unknown key without calling env', async () => {
    expect(await call(Channels.getEnvironment, 'nope')).toEqual({ error: 'This session is not running.' })
    expect(h.getEnvironment).not.toHaveBeenCalled()
  })

  it("looks up the session's cwd", async () => {
    const { key } = (await call(Channels.open, { cwd: process.cwd() })) as { key: string }
    expect(await call(Channels.getEnvironment, key)).toEqual({ cwd: process.cwd(), providers: [] })
  })
})

describe('respondExtensionUi', () => {
  it('accepts a string id plus exactly one of value, confirmed or cancelled', () => {
    for (const r of [{ id: 'a', value: '' }, { id: 'a', confirmed: false }, { id: 'a', cancelled: true }]) {
      expect(isExtensionUiResponse(r)).toBe(true)
    }
  })

  it.each([
    ['no answer', { id: 'a' }],
    ['two answers', { id: 'a', value: 'x', cancelled: true }],
    ['a numeric id', { id: 1, value: 'x' }],
    ['cancelled: false', { id: 'a', cancelled: false }],
    ['a non-string value', { id: 'a', value: 3 }],
    ['a string confirmed', { id: 'a', confirmed: 'yes' }],
    ['an extra field', { id: 'a', value: 'x', type: 'prompt' }],
    ['null', null],
    ['an array', ['a']]
  ])('rejects %s without writing', async (_, r) => {
    const { key } = (await call(Channels.open, { cwd: process.cwd() })) as { key: string }
    expect(() => call(Channels.respondExtensionUi, key, r)).toThrow(/exactly one of value, confirmed or cancelled/)
    expect(h.respond).not.toHaveBeenCalled()
  })

  it("writes a valid response to that session's Pi, once", async () => {
    const { key } = (await call(Channels.open, { cwd: process.cwd() })) as { key: string }
    call(Channels.respondExtensionUi, key, { id: 'u1', value: 'A' })
    expect(h.respond).toHaveBeenCalledTimes(1)
    expect(h.respond).toHaveBeenCalledWith({ id: 'u1', value: 'A' })
    expect(() => call(Channels.respondExtensionUi, 'nope', { id: 'u1', value: 'A' })).toThrow('This session is not running.')
  })
})

describe('open', () => {
  it('delivers events Pi sent before open resolved, in order, after the key, then live events after them', async () => {
    const request = { type: 'extension_ui_request', id: 'u1', method: 'select', title: 'Resume?', options: ['Yes', 'No'] }
    let live: ReturnType<typeof fakePi> | undefined
    startWith(async (pi) => {
      live = pi
      pi.emit('event', { type: 'extension_ui_request', id: 'n1', method: 'notify', message: 'starting' })
      await new Promise((r) => setImmediate(r))
      pi.emit('event', request)
    })
    const { key } = (await call(Channels.open, { cwd: process.cwd(), sessionFile: 'C:\\s.jsonl' })) as { key: string }
    expect(h.send).not.toHaveBeenCalled() // the renderer has no key yet
    live!.emit('event', { type: 'agent_start' })
    await vi.waitFor(() => expect(h.send).toHaveBeenCalledTimes(3))
    expect(h.send.mock.calls).toEqual([
      [Channels.event, key, expect.objectContaining({ id: 'n1', method: 'notify' })],
      [Channels.event, key, request],
      [Channels.event, key, { type: 'agent_start' }]
    ])
  })

  it.each(['\\\\host\\share', '\\\\?\\UNC\\host\\share', '\\\\wsl$\\Ubuntu\\home', '\\\\wsl.localhost\\Ubuntu', '//host/share'])(
    'refuses the network or WSL folder %s without starting Pi',
    async (cwd) => {
      await expect(call(Channels.open, { cwd })).rejects.toThrow(`OPM Desktop can't run Pi in a network or WSL folder yet: ${cwd}`)
      expect(h.startPi).not.toHaveBeenCalled()
    }
  )

  it('still opens a local folder', async () => {
    await expect(call(Channels.open, { cwd: process.cwd() })).resolves.toEqual({ key: expect.any(String) })
    expect(h.startPi).toHaveBeenCalledTimes(1)
  })

  it('refuses a mapped drive whose real path is a share; local device paths are not network paths', () => {
    expect(() => refuseNetworkFolder('Z:\\proj', () => '\\\\server\\share\\proj')).toThrow(/network or WSL folder yet: Z:\\proj/)
    expect(() => refuseNetworkFolder('Z:\\proj', () => '\\\\?\\UNC\\server\\share\\proj')).toThrow(/network/)
    expect(() => refuseNetworkFolder('C:\\proj', () => 'C:\\proj')).not.toThrow()
    expect(isNetworkPath('\\\\?\\C:\\proj')).toBe(false)
    expect(isNetworkPath('\\\\.\\C:\\proj')).toBe(false)
    expect(isNetworkPath('\\\\?\\unc\\host\\share')).toBe(true)
    expect(isNetworkPath('\\\\?\\Volume{0a1b2c3d-0000-0000-0000-100000000000}\\proj')).toBe(false)
  })

  it.each([
    '\\\\?\\GLOBALROOT\\Device\\Mup\\host\\share',
    '\\\\.\\GLOBALROOT\\Device\\Mup\\host\\share',
    '\\\\?\\globalroot',
    '//?/GLOBALROOT/Device/Mup/host/share',
    '\\\\.\\pipe\\x',
    '\\\\?\\Device\\Mup\\host\\share'
  ])('refuses %s from its text alone, before any filesystem call', (cwd) => {
    const realpath = vi.fn((p: string) => p)
    expect(() => refuseNetworkFolder(cwd, realpath)).toThrow(`OPM Desktop can't run Pi in a network or WSL folder yet: ${cwd}`)
    expect(realpath).not.toHaveBeenCalled()
  })

  it('an exit Pi reported before open resolved goes out after the events it sent first', async () => {
    startWith((pi) => {
      pi.emit('event', { type: 'extension_ui_request', id: 'n1', method: 'notify', message: 'bye' })
      Object.assign(pi, { exit: { code: 1, stderrTail: 'boom' } })
    })
    const { key } = (await call(Channels.open, { cwd: process.cwd() })) as { key: string }
    expect(h.send).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(h.send).toHaveBeenCalledTimes(2))
    expect(h.send.mock.calls).toEqual([
      [Channels.event, key, expect.objectContaining({ id: 'n1' })],
      [Channels.exit, key, { code: 1, stderrTail: 'boom' }]
    ])
  })

  it('refuses while the app is quitting', async () => {
    h.quitting = true
    await expect(call(Channels.open, { cwd: process.cwd() })).rejects.toThrow('OPM Desktop is quitting.')
    expect(h.startPi).not.toHaveBeenCalled()
  })
})

describe('renderer resets', () => {
  const contents = (): EventEmitter => new EventEmitter()

  async function openTwo(): Promise<ReturnType<typeof fakePi>[]> {
    const pis: ReturnType<typeof fakePi>[] = []
    startWith((pi) => void pis.push(pi))
    await call(Channels.open, { cwd: process.cwd() })
    await call(Channels.open, { cwd: process.cwd() })
    return pis
  }

  it('a committed main-frame navigation after the first load closes every Pi; a started one does not', async () => {
    const wc = contents()
    closeAllWhenRendererResets(wc as unknown as WebContents)
    wc.emit('did-navigate') // the first load
    const pis = await openTwo()
    wc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false }) // then blocked by will-navigate
    wc.emit('did-navigate-in-page')
    for (const pi of pis) expect(pi.close).not.toHaveBeenCalled()
    wc.emit('did-navigate')
    for (const pi of pis) expect(pi.close).toHaveBeenCalledTimes(1)
  })

  it('render-process-gone closes every Pi', async () => {
    const wc = contents()
    closeAllWhenRendererResets(wc as unknown as WebContents)
    const pis = await openTwo()
    wc.emit('render-process-gone', {}, { reason: 'crashed' })
    for (const pi of pis) expect(pi.close).toHaveBeenCalledTimes(1)
  })
})
