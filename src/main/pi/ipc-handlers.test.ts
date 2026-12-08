// The v2 IPC handlers in src/main/ipc.ts, with Electron, Pi, voice and env mocked.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Channels, MAX_WAV_BYTES } from '../../shared/ipc'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  transcribe: vi.fn(async () => ({ text: 'hello' })),
  getEnvironment: vi.fn(async (cwd: string) => ({ cwd, providers: [] })),
  respond: vi.fn()
}))

vi.mock('electron', () => ({
  BrowserWindow: class {},
  dialog: {},
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => h.handlers.set(channel, fn) }
}))
vi.mock('../voice', () => ({ voiceStatus: async () => ({ ready: true }), transcribe: h.transcribe }))
vi.mock('../env', () => ({ getEnvironment: h.getEnvironment }))
vi.mock('./pi-process', () => ({
  startPi: async () => ({ on: () => {}, exit: undefined, close: async () => {}, respondExtensionUi: h.respond })
}))

const { registerIpc, isExtensionUiResponse } = await import('../ipc')
registerIpc(() => null)
const call = (channel: string, ...args: unknown[]): unknown => h.handlers.get(channel)!({}, ...args)

beforeEach(() => vi.clearAllMocks())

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
