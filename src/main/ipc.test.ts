// The v2 IPC handlers in src/main/ipc.ts, with Electron, Pi, voice and env mocked.
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WebContents } from 'electron'
import { Channels, MAX_WAV_BYTES } from '../shared/ipc'
import { isNetworkPath } from './files'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  transcribe: vi.fn(async () => ({ text: 'hello' })),
  getEnvironment: vi.fn(async (cwd: string) => ({ cwd, providers: [] })),
  respond: vi.fn(),
  send: vi.fn(),
  startPi: vi.fn(),
  setAppUserModelId: vi.fn(),
  setTheme: vi.fn(async (mode: unknown) => {
    if (mode !== 'light') throw new Error('The theme must be system, light or dark, not blue.')
  }),
  showSaveDialog: vi.fn(async (..._args: unknown[]): Promise<{ canceled: boolean; filePath?: string }> => ({ canceled: true })),
  showItemInFolder: vi.fn(),
  writeText: vi.fn(),
  quit: vi.fn(),
  showOpenDialog: vi.fn(async (..._args: unknown[]): Promise<{ canceled: boolean; filePaths: string[] }> => ({ canceled: true, filePaths: [] })),
  quitting: false,
  focused: true,
  shown: [] as { title: string; body: string; onClick: () => void; close: ReturnType<typeof vi.fn> }[],
  win: { show: vi.fn(), focus: vi.fn(), restore: vi.fn(), minimized: false }
}))

vi.mock('electron', () => ({
  app: {
    setAppUserModelId: h.setAppUserModelId,
    whenReady: () => new Promise(() => {}),
    on: vi.fn(),
    isPackaged: true,
    getPath: (name: string) => (name === 'downloads' ? 'C:/Users/me/Downloads' : ''),
    quit: h.quit
  },
  BrowserWindow: class {},
  clipboard: { writeText: h.writeText },
  shell: { showItemInFolder: h.showItemInFolder },
  dialog: { showOpenDialog: h.showOpenDialog, showSaveDialog: h.showSaveDialog },
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => h.handlers.set(channel, fn) }
}))
vi.mock('./voice', () => ({ voiceStatus: async () => ({ ready: true }), transcribe: h.transcribe }))
vi.mock('./env', async (orig) => ({ ...(await orig<typeof import('./env')>()), getEnvironment: h.getEnvironment }))
vi.mock('./pi/pi-process', () => ({ startPi: h.startPi }))

/** A fake PiProcess: an emitter with the methods ipc.ts calls. Its get_state answers with `sessionName`. */
function fakePi(sessionName?: string): EventEmitter & {
  exit: undefined
  close: ReturnType<typeof vi.fn>
  respondExtensionUi: typeof h.respond
  send: ReturnType<typeof vi.fn>
} {
  return Object.assign(new EventEmitter(), {
    exit: undefined,
    close: vi.fn(async () => {}),
    respondExtensionUi: h.respond,
    send: vi.fn(async () => ({ ok: true, data: { sessionName } }))
  })
}
type Start = (cwd: string, file: string | undefined, opts: { onSpawn?: (p: unknown) => void }) => Promise<unknown>
const startWith = (fn: (pi: ReturnType<typeof fakePi>) => Promise<void> | void): void =>
  void h.startPi.mockImplementation((async (_cwd, _file, opts) => {
    const pi = fakePi()
    opts.onSpawn?.(pi)
    await fn(pi)
    return pi
  }) as Start)

const { registerIpc, htmlFileName, isExtensionUiResponse, refuseNetworkFolder, closeAll, closeAllWhenRendererResets } = await import('./ipc')
const win = {
  isDestroyed: () => false,
  isFocused: () => h.focused,
  isMinimized: () => h.win.minimized,
  show: h.win.show,
  focus: h.win.focus,
  restore: h.win.restore,
  webContents: { send: h.send }
}
registerIpc(
  () => win as never,
  () => h.quitting,
  (n) => {
    const shown = { ...n, close: vi.fn() }
    h.shown.push(shown)
    return shown
  },
  { get: () => 'dark', set: h.setTheme }
)
const call = (channel: string, ...args: unknown[]): unknown => h.handlers.get(channel)!({}, ...args)

beforeEach(() => {
  vi.clearAllMocks()
  vi.unstubAllEnvs()
  vi.stubEnv('OPM_HEADLESS', '') // the gate runs with OPM_HEADLESS=1; tests set it themselves
  h.quitting = false
  h.focused = true
  h.shown = []
  h.win.minimized = false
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

describe('readImage', () => {
  const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')

  it('returns { error } for an unknown key', async () => {
    expect(await call(Channels.readImage, 'nope', 'a.png')).toEqual({ error: 'This session is not running.' })
  })

  it("reads an image inside the session's cwd and refuses one outside it", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opm-ipc-img-'))
    try {
      writeFileSync(join(dir, 'chart.png'), PNG)
      const { key } = (await call(Channels.open, { cwd: dir })) as { key: string }
      expect(await call(Channels.readImage, key, 'chart.png')).toEqual({ data: PNG.toString('base64'), mimeType: 'image/png' })
      expect(await call(Channels.readImage, key, '../x.png')).toEqual({ error: 'That path is outside the session folder.' })
      await expect(async () => call(Channels.readImage, key, 42)).rejects.toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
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
    expect(isNetworkPath('\\\\?\\C:\\proj', 'win32')).toBe(false)
    expect(isNetworkPath('\\\\.\\C:\\proj', 'win32')).toBe(false)
    expect(isNetworkPath('\\\\?\\unc\\host\\share', 'win32')).toBe(true)
    expect(isNetworkPath('\\\\?\\Volume{0a1b2c3d-0000-0000-0000-100000000000}\\proj', 'win32')).toBe(false)
  })

  it('on macOS every path starting with two slashes is refused, and a mounted volume is not', () => {
    for (const p of ['//host/share', '\\\\host\\share', '/\\host', '//?/C:/proj', '\\\\?\\C:\\proj']) expect(isNetworkPath(p, 'darwin'), p).toBe(true)
    for (const p of ['/Volumes/share/proj', '/Users/me/proj']) expect(isNetworkPath(p, 'darwin'), p).toBe(false)
    expect(() => refuseNetworkFolder('/Volumes/share/proj', (p) => p)).not.toThrow()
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

describe('moveSession', () => {
  it.each(['\\\\host\\share', '//host/share'])('refuses the network folder %s', async (cwd) => {
    await expect(call(Channels.moveSession, 'C:\\s\\a.jsonl', cwd)).rejects.toThrow('network or WSL folder')
  })
  it('refuses a missing folder and non-string arguments', async () => {
    await expect(call(Channels.moveSession, 'C:\\s\\a.jsonl', join(process.cwd(), 'no-such-folder'))).rejects.toThrow('Folder does not exist.')
    await expect(call(Channels.moveSession, 1, process.cwd())).rejects.toThrow()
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

  it('render-process-gone runs afterGone only once every Pi has closed', async () => {
    const wc = contents()
    const afterGone = vi.fn()
    closeAllWhenRendererResets(wc as unknown as WebContents, afterGone)
    const pis = await openTwo()
    let finish!: () => void
    pis[0].close.mockReturnValue(new Promise<void>((r) => (finish = r)))
    wc.emit('render-process-gone', {}, { reason: 'crashed' })
    await new Promise((r) => setTimeout(r, 10))
    expect(afterGone).not.toHaveBeenCalled()
    finish()
    await vi.waitFor(() => expect(afterGone).toHaveBeenCalledOnce())
  })
})

describe('done notifications', () => {
  const folder = basename(process.cwd())
  const bodies = (): string[] => h.shown.map((n) => n.body)
  const assistant = (stopReason: string, text = 'done'): unknown => ({
    type: 'message_end',
    message: { role: 'assistant', content: [{ type: 'text', text }], stopReason }
  })
  const gateSelect = (command: string): unknown => ({
    type: 'extension_ui_request',
    id: 'g1',
    method: 'select',
    title: `Allow bash: ${command}`,
    options: ['Allow once', 'Allow bash for this session', 'Deny']
  })

  async function openOne(sessionName?: string): Promise<{ key: string; pi: ReturnType<typeof fakePi> }> {
    let live: ReturnType<typeof fakePi> | undefined
    startWith((pi) => {
      live = pi
      pi.send.mockResolvedValue({ ok: true, data: { sessionName } })
    })
    const { key } = (await call(Channels.open, { cwd: process.cwd() })) as { key: string }
    await vi.waitFor(() => expect(live!.send).toHaveBeenCalledWith({ type: 'get_state' }, expect.any(Function)))
    await new Promise((r) => setImmediate(r))
    return { key, pi: live! }
  }

  it('a settle while unfocused shows one notification named after the session; focused or headless shows none', async () => {
    const { pi } = await openOne('Refactor parser')
    pi.emit('event', { type: 'agent_settled' })
    expect(h.shown).toHaveLength(0) // focused

    h.focused = false
    pi.emit('event', { type: 'agent_start' })
    pi.emit('event', assistant('stop'))
    pi.emit('event', { type: 'agent_settled' })
    expect(h.shown.map(({ title, body }) => ({ title, body }))).toEqual([{ title: 'OPM Desktop', body: 'Refactor parser: finished' }])

    vi.stubEnv('OPM_HEADLESS', '1')
    pi.emit('event', { type: 'agent_settled' })
    expect(h.shown).toHaveLength(1)
  })

  it('uses the folder name without a session name, follows renames, and says when the run ended in an error', async () => {
    h.focused = false
    const { pi } = await openOne()
    pi.emit('event', { type: 'agent_start' })
    pi.emit('event', assistant('error'))
    pi.emit('event', { type: 'agent_settled' })
    pi.emit('event', { type: 'session_info_changed', name: 'Renamed' })
    pi.emit('event', { type: 'agent_start' })
    pi.emit('event', assistant('stop'))
    pi.emit('event', { type: 'agent_settled' })
    expect(bodies()).toEqual([`${folder}: stopped with an error`, 'Renamed: finished'])
  })

  it("a dialog asks for approval (gate select) or an answer (others); a newer one replaces the session's last", async () => {
    h.focused = false
    const a = await openOne('A')
    const b = await openOne('B')
    a.pi.emit('event', gateSelect('ls'))
    b.pi.emit('event', { type: 'extension_ui_request', id: 'c1', method: 'confirm', title: 'Undo?', message: 'x' })
    a.pi.emit('event', { type: 'extension_ui_request', id: 'i1', method: 'input', title: 'Name?' })
    a.pi.emit('event', { type: 'extension_ui_request', id: 'n1', method: 'notify', message: 'hi' }) // not a dialog
    expect(bodies()).toEqual(['A: needs your approval', 'B: needs an answer', 'A: needs an answer'])
    expect(h.shown[0].close).toHaveBeenCalledTimes(1) // A's first, replaced
    expect(h.shown[1].close).not.toHaveBeenCalled()
    expect(h.shown[2].close).not.toHaveBeenCalled()
  })

  it('Pi exiting on its own while unfocused says it stopped with an error; a session the app closed says nothing', async () => {
    h.focused = false
    const a = await openOne('A')
    a.pi.emit('exit', { code: 1, stderrTail: 'boom' })
    expect(bodies()).toEqual(['A: stopped with an error'])

    const b = await openOne('B')
    b.pi.emit('event', gateSelect('ls'))
    await call(Channels.close, b.key)
    b.pi.emit('exit', { code: 0, stderrTail: '' })
    expect(bodies()).toEqual(['A: stopped with an error', 'B: needs your approval'])
    expect(h.shown[1].close).toHaveBeenCalledTimes(1) // closing the session takes its notification away
  })

  it('clicking restores, shows and focuses the window and sends focusSession(key)', async () => {
    h.focused = false
    h.win.minimized = true
    const { key, pi } = await openOne('A')
    pi.emit('event', { type: 'agent_settled' })
    h.send.mockClear()
    h.shown[0].onClick()
    expect(h.win.restore).toHaveBeenCalledTimes(1)
    expect(h.win.show).toHaveBeenCalledTimes(1)
    expect(h.win.focus).toHaveBeenCalledTimes(1)
    expect(h.send).toHaveBeenCalledWith(Channels.focusSession, key)
  })

  it("main sets the app user model ID to electron-builder's appId, so the installed app's toasts show", async () => {
    await import('./index')
    expect(h.setAppUserModelId).toHaveBeenCalledWith('com.opm-desktop.app')
    expect(readFileSync('electron-builder.yml', 'utf8')).toMatch(/^appId: com\.opm-desktop\.app$/m)
  })

  it('a Pi that dies before answering the name lookup leaves no unhandled rejection', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      let live: ReturnType<typeof fakePi> | undefined
      startWith((pi) => {
        live = pi
        pi.send.mockRejectedValue(new Error('Pi exited (code 1).'))
      })
      await call(Channels.open, { cwd: process.cwd() })
      await vi.waitFor(() => expect(live!.send).toHaveBeenCalledWith({ type: 'get_state' }, expect.any(Function)))
      await new Promise((r) => setTimeout(r, 20))
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })

  it('closeAll (quit or renderer reset) closes every notification and forgets the sessions', async () => {
    h.focused = false
    const a = await openOne('A')
    const b = await openOne('B')
    a.pi.emit('event', { type: 'agent_settled' })
    b.pi.emit('event', gateSelect('ls'))
    await closeAll()
    expect(h.shown.map((n) => n.close.mock.calls.length)).toEqual([1, 1])
    a.pi.emit('event', { type: 'agent_settled' }) // a late event from a closing Pi
    a.pi.emit('exit', { code: 0, stderrTail: '' })
    expect(h.shown).toHaveLength(2)
  })

  it('never carries prompt, output or command text', async () => {
    h.focused = false
    const marker = 'MARKER-7f3a'
    const { pi } = await openOne()
    pi.emit('event', { type: 'agent_start' })
    pi.emit('event', { type: 'message_end', message: { role: 'user', content: `do ${marker}`, timestamp: 1 } })
    pi.emit('event', { type: 'tool_execution_start', toolCallId: 't', toolName: 'bash', args: { command: `echo ${marker}` } })
    pi.emit('event', gateSelect(`echo ${marker}`))
    pi.emit('event', { type: 'extension_ui_request', id: 'e1', method: 'editor', title: marker, prefill: marker })
    pi.emit('event', assistant('error', marker))
    pi.emit('event', { type: 'agent_settled' })
    pi.emit('exit', { code: 1, stderrTail: marker })
    expect(h.shown).toHaveLength(4)
    for (const n of h.shown) expect(`${n.title} ${n.body}`).not.toContain(marker)
  })
})

describe('theme', () => {
  it("getTheme returns the theme module's mode", async () => {
    expect(await call(Channels.getTheme)).toBe('dark')
  })

  it('setTheme passes the mode through and its rejection back', async () => {
    await call(Channels.setTheme, 'light')
    expect(h.setTheme).toHaveBeenCalledWith('light')
    await expect(call(Channels.setTheme, 'blue')).rejects.toThrow('The theme must be system, light or dark')
  })
})

describe('instructions', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'opm-ipc-instructions-'))
    vi.stubEnv('PI_CODING_AGENT_DIR', dir) // never the owner's ~/.pi/agent
    return () => {
      vi.unstubAllEnvs()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("getInstructions and setInstructions use Pi's agent folder from PI_CODING_AGENT_DIR", async () => {
    expect(await call(Channels.getInstructions)).toEqual({ path: join(dir, 'AGENTS.md'), text: '' })
    await call(Channels.setInstructions, 'Be brief.')
    expect(readFileSync(join(dir, 'AGENTS.md'), 'utf8')).toBe('Be brief.')
    expect(await call(Channels.getInstructions)).toEqual({ path: join(dir, 'AGENTS.md'), text: 'Be brief.' })
  })

  it('setInstructions rejects a non-string and more than 256 KB', async () => {
    await expect(call(Channels.setInstructions, { text: 'x' })).rejects.toThrow('The instructions must be text.')
    await expect(call(Channels.setInstructions, 'x'.repeat(256 * 1024 + 1))).rejects.toThrow('over 256 KB')
  })

  it('loadInstructionsFile asks for a .md/.txt file and returns its text, or null when cancelled', async () => {
    expect(await call(Channels.loadInstructionsFile)).toBeNull()
    const opts = h.showOpenDialog.mock.calls[0][1] as { properties: string[]; filters: { extensions: string[] }[] }
    expect(opts.properties).toEqual(['openFile'])
    expect(opts.filters).toEqual([expect.objectContaining({ extensions: ['md', 'txt'] })])
    const f = join(dir, 'mine.txt')
    writeFileSync(f, 'from a file')
    h.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [f] })
    expect(await call(Channels.loadInstructionsFile)).toBe('from a file')
    writeFileSync(f, 'x'.repeat(256 * 1024 + 1))
    h.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [f] })
    await expect(call(Channels.loadInstructionsFile)).rejects.toThrow('mine.txt is over 256 KB')
  })
})

describe('builtins', () => {
  it('htmlFileName drops reserved characters and trailing dots, caps the length and never comes back empty', () => {
    expect(htmlFileName('Fix: a/b\\c "x" <y>?*|\u0007')).toBe('Fix a b c x y.html')
    expect(htmlFileName('ends with dots...')).toBe('ends with dots.html')
    expect(htmlFileName('a'.repeat(300))).toBe(`${'a'.repeat(100)}.html`)
    expect(htmlFileName('  ')).toBe('session.html')
    expect(htmlFileName(undefined)).toBe('session.html')
  })

  it('saveHtmlDialog starts at <name>.html in Downloads with an HTML filter; cancel is null', async () => {
    expect(await call(Channels.saveHtmlDialog, 'My work')).toBeNull()
    const opts = h.showSaveDialog.mock.calls[0][1] as { defaultPath: string; filters: { extensions: string[] }[] }
    expect(opts.defaultPath).toBe(join('C:/Users/me/Downloads', 'My work.html'))
    expect(opts.filters).toEqual([{ name: 'HTML', extensions: ['html'] }])
    h.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: 'C:/out/x.html' })
    expect(await call(Channels.saveHtmlDialog, 'My work')).toBe('C:/out/x.html')
  })

  it('showInFolder shows only a path the save dialog returned, never a network path', async () => {
    const refused = 'Only a file exported here can be shown in its folder.'
    expect(() => call(Channels.showInFolder, 'C:/out/y.html')).toThrow(refused) // a .html main never returned
    h.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: 'C:/out/y.html' })
    await call(Channels.saveHtmlDialog, 'y')
    await call(Channels.showInFolder, 'C:/out/y.html')
    expect(h.showItemInFolder).toHaveBeenCalledWith('C:/out/y.html')
    expect(() => call(Channels.showInFolder, 'C:/Windows/notepad.exe')).toThrow(refused)
    h.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: '//host/share/z.html' })
    await call(Channels.saveHtmlDialog, 'z')
    expect(() => call(Channels.showInFolder, '//host/share/z.html')).toThrow(refused)
    expect(h.showItemInFolder).toHaveBeenCalledTimes(1)
  })

  it('copyText writes a string to the clipboard; quit calls app.quit', async () => {
    await call(Channels.copyText, 'hello')
    expect(h.writeText).toHaveBeenCalledWith('hello')
    expect(() => call(Channels.copyText, 3)).toThrow('text must be a string')
    await call(Channels.quit)
    expect(h.quit).toHaveBeenCalledTimes(1)
  })
})
