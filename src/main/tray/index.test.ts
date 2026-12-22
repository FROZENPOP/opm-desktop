// src/main/index.ts's close-to-tray wiring, with Electron, IPC and the theme mocked. Each boot imports index.ts afresh.
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

type Handler = (...args: unknown[]) => unknown

const h = vi.hoisted(() => {
  const state = {
    appHandlers: new Map<string, Handler>(),
    windows: [] as FakeWindow[],
    trays: [] as FakeTray[],
    locked: true,
    openCount: 0,
    shellRunning: false,
    stopLoginShell: vi.fn(async () => {}),
    requestSingleInstanceLock: vi.fn(() => state.locked),
    exit: vi.fn(),
    quit: vi.fn(),
    focus: vi.fn(),
    setActivationPolicy: vi.fn(),
    setApplicationMenu: vi.fn((_menu: unknown) => {}),
    closeAll: vi.fn(async () => {}),
    createFromPath: vi.fn((p: string) => ({ image: p })),
    /** What closeAllWhenRendererResets got to run after a crash's Pis closed. */
    afterGone: undefined as (() => void) | undefined,
    showMessageBox: vi.fn(async () => ({ response: 0 })),
    /** opm-window.json's text, or null for a missing file. */
    windowFile: null as string | null,
    writeFileSync: vi.fn()
  }
  class FakeWindow {
    handlers = new Map<string, Handler>()
    minimized = false
    maximized = false
    fullScreen = false
    isFullScreen = (): boolean => this.fullScreen
    setFullScreen = vi.fn()
    hide = vi.fn()
    show = vi.fn()
    focus = vi.fn()
    restore = vi.fn()
    webContents = {
      on: vi.fn(),
      setWindowOpenHandler: vi.fn(),
      getURL: () => '',
      reload: vi.fn(),
      isDestroyed: () => false,
      setZoomFactor: vi.fn()
    }
    constructor() {
      state.windows.push(this)
    }
    on(event: string, fn: Handler): void {
      this.handlers.set(event, fn)
    }
    once(event: string, fn: Handler): void {
      this.handlers.set(event, fn)
    }
    getNormalBounds = (): { x: number; y: number; width: number; height: number } => ({ x: 0, y: 0, width: 1280, height: 820 })
    getBounds = this.getNormalBounds
    setBounds = vi.fn()
    isMaximized = (): boolean => this.maximized
    maximize = vi.fn()
    isDestroyed = (): boolean => false
    isMinimized = (): boolean => this.minimized
    loadFile = vi.fn(async () => {})
    loadURL = vi.fn(async () => {})
    setBackgroundColor = vi.fn()
    /** Fires 'close' the way × or Alt+F4 would; true when a handler prevented it. */
    close(): boolean {
      let prevented = false
      this.handlers.get('close')?.({ preventDefault: () => (prevented = true) })
      return prevented
    }
  }
  class FakeTray {
    tooltip = ''
    menu: { label?: string; type?: string; click?: () => void }[] = []
    handlers = new Map<string, Handler>()
    destroy = vi.fn()
    constructor(public image: unknown) {
      state.trays.push(this)
    }
    setToolTip(t: string): void {
      this.tooltip = t
    }
    setContextMenu(m: typeof this.menu): void {
      this.menu = m
    }
    on(event: string, fn: Handler): void {
      this.handlers.set(event, fn)
    }
  }
  return { state, FakeWindow, FakeTray }
})
const s = h.state

vi.mock('electron', () => ({
  app: {
    setAppUserModelId: vi.fn(),
    whenReady: () => Promise.resolve(),
    on: (event: string, fn: Handler) => s.appHandlers.set(event, fn),
    isPackaged: false,
    getAppPath: () => 'C:\\repo',
    getPath: () => 'C:\\profile',
    requestSingleInstanceLock: s.requestSingleInstanceLock,
    exit: s.exit,
    quit: s.quit,
    focus: s.focus,
    setActivationPolicy: s.setActivationPolicy
  },
  BrowserWindow: h.FakeWindow,
  Tray: h.FakeTray,
  Menu: { setApplicationMenu: s.setApplicationMenu, buildFromTemplate: (t: unknown) => t },
  nativeImage: { createFromPath: s.createFromPath },
  nativeTheme: { on: vi.fn() },
  session: {
    defaultSession: { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(), setSpellCheckerDictionaryDownloadURL: vi.fn() }
  },
  screen: {
    getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }],
    getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } })
  },
  clipboard: { writeText: vi.fn() },
  dialog: { showMessageBox: s.showMessageBox },
  shell: { openExternal: vi.fn() }
}))
vi.mock('../ipc', () => ({
  closeAll: s.closeAll,
  closeAllWhenRendererResets: (_contents: unknown, afterGone: () => void) => (s.afterGone = afterGone),
  openCount: () => s.openCount,
  registerIpc: vi.fn()
}))
vi.mock('../env/login-path', () => ({
  applyLoginPath: async () => {},
  loginShellRunning: () => s.shellRunning,
  stopLoginShell: s.stopLoginShell
}))
vi.mock('../theme/theme', () => ({ createTheme: () => ({ load: async () => {}, background: () => '#1f1e1d' }) }))
vi.mock('node:fs/promises', async (actual) => ({
  ...(await actual<typeof import('node:fs/promises')>()),
  readFile: async () => {
    if (s.windowFile === null) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
    return s.windowFile
  }
}))
vi.mock('node:fs', async (actual) => ({ ...(await actual<typeof import('node:fs')>()), writeFileSync: s.writeFileSync }))
vi.mock('../pi/pi-process', () => ({ extensionsDir: () => 'ext', setExtensionsDir: vi.fn() }))

/** Windows unless the test says otherwise, whatever this runs on. */
async function boot(headless: boolean, locked = true, platform: NodeJS.Platform = 'win32'): Promise<void> {
  Object.defineProperty(process, 'platform', { value: platform })
  s.appHandlers.clear()
  s.windows.length = 0
  s.trays.length = 0
  s.locked = locked
  s.openCount = 0
  s.shellRunning = false
  for (const f of [s.requestSingleInstanceLock, s.exit, s.quit, s.focus, s.setActivationPolicy, s.setApplicationMenu, s.closeAll, s.stopLoginShell, s.createFromPath, s.showMessageBox, s.writeFileSync])
    f.mockClear()
  s.afterGone = undefined
  if (headless) process.env.OPM_HEADLESS = '1'
  else delete process.env.OPM_HEADLESS
  vi.resetModules()
  await import('../index')
  await vi.waitFor(() => expect(s.windows.length + s.exit.mock.calls.length).toBeGreaterThan(0))
  await new Promise((r) => setImmediate(r))
}
const flush = (): Promise<void> => new Promise((r) => setImmediate(r))

const saved = process.env.OPM_HEADLESS
const realPlatform = process.platform
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: realPlatform })
  s.windowFile = null
  if (saved === undefined) delete process.env.OPM_HEADLESS
  else process.env.OPM_HEADLESS = saved
})

describe('closing the window', () => {
  it('hides it to the tray when not headless: no quit, no Pi closed', async () => {
    await boot(false)
    const win = s.windows[0]
    expect(win.close()).toBe(true)
    expect(win.hide).toHaveBeenCalledTimes(1)
    expect(s.quit).not.toHaveBeenCalled()
    expect(s.closeAll).not.toHaveBeenCalled()
  })

  it('quits as before when headless', async () => {
    await boot(true)
    const win = s.windows[0]
    expect(win.close()).toBe(false)
    expect(win.hide).not.toHaveBeenCalled()
    s.appHandlers.get('window-all-closed')!()
    await flush()
    expect(s.closeAll).toHaveBeenCalledTimes(1)
    expect(s.quit).toHaveBeenCalledTimes(1)
  })
})

describe('the tray icon', () => {
  it('uses build/icon.ico in dev, with the tooltip "OPM Desktop"', async () => {
    await boot(false)
    expect(s.trays).toHaveLength(1)
    expect(s.createFromPath).toHaveBeenCalledWith(join('C:\\repo', 'build', 'icon.ico'))
    expect(s.trays[0].image).toEqual({ image: join('C:\\repo', 'build', 'icon.ico') })
    expect(s.trays[0].tooltip).toBe('OPM Desktop')
  })

  it('left click and "Open OPM Desktop" restore, show and focus the hidden window', async () => {
    await boot(false)
    const [win, tray] = [s.windows[0], s.trays[0]]
    win.close()
    win.minimized = true
    tray.handlers.get('click')!()
    expect([win.restore.mock.calls.length, win.show.mock.calls.length, win.focus.mock.calls.length]).toEqual([1, 1, 1])
    expect(tray.menu.map((i) => i.label ?? i.type)).toEqual(['Open OPM Desktop', 'separator', 'Quit OPM Desktop'])
    tray.menu[0].click!()
    expect(win.show).toHaveBeenCalledTimes(2)
    expect(win.focus).toHaveBeenCalledTimes(2)
  })

  it('"Quit OPM Desktop" closes every Pi, then exits, and the window then closes instead of hiding', async () => {
    await boot(false)
    const [win, tray] = [s.windows[0], s.trays[0]]
    tray.menu[2].click!()
    expect(s.quit).toHaveBeenCalledTimes(1)
    // app.quit() emits before-quit: with Pis open it closes them all first, then quits again.
    s.openCount = 2
    let prevented = false
    s.appHandlers.get('before-quit')!({ preventDefault: () => (prevented = true) })
    expect(prevented).toBe(true)
    expect(s.closeAll).toHaveBeenCalledTimes(1)
    await flush()
    expect(s.quit).toHaveBeenCalledTimes(2)
    expect(win.close()).toBe(false)
    expect(win.hide).not.toHaveBeenCalled()
    s.appHandlers.get('will-quit')!()
    expect(tray.destroy).toHaveBeenCalledTimes(1)
  })

  it('is not created when headless', async () => {
    await boot(true)
    expect(s.trays).toHaveLength(0)
  })
})

describe('on macOS', () => {
  it('closing leaves full screen, then hides; the Dock icon shows the window again and brings the app forward', async () => {
    await boot(false, true, 'darwin')
    const win = s.windows[0]
    win.fullScreen = true
    expect(win.close()).toBe(true)
    expect(win.setFullScreen).toHaveBeenCalledWith(false)
    expect(win.hide).not.toHaveBeenCalled()
    win.handlers.get('leave-full-screen')!()
    expect(win.hide).toHaveBeenCalledOnce()
    expect(s.quit).not.toHaveBeenCalled()

    s.appHandlers.get('activate')!()
    expect(win.show).toHaveBeenCalledOnce()
    expect(s.focus).toHaveBeenCalledWith({ steal: true })
  })

  it('the menu bar icon is the template image, and a click only opens its menu', async () => {
    await boot(false, true, 'darwin')
    expect(s.createFromPath).toHaveBeenCalledWith(join('C:\\repo', 'build', 'trayTemplate.png'))
    expect(s.trays[0].handlers.has('click')).toBe(false)
    s.trays[0].menu[0].click!()
    expect(s.windows[0].show).toHaveBeenCalledOnce()
  })

  it('Cmd+Q (before-quit) closes every Pi, then the window closes instead of hiding', async () => {
    await boot(false, true, 'darwin')
    s.openCount = 1
    const preventDefault = vi.fn()
    s.appHandlers.get('before-quit')!({ preventDefault })
    expect(preventDefault).toHaveBeenCalledOnce()
    await flush()
    expect(s.closeAll).toHaveBeenCalledOnce()
    expect(s.quit).toHaveBeenCalledOnce()
    expect(s.windows[0].close()).toBe(false)
  })

  it('a login shell still running holds the quit until it has been killed', async () => {
    await boot(false, true, 'darwin')
    s.shellRunning = true
    const preventDefault = vi.fn()
    s.appHandlers.get('before-quit')!({ preventDefault })
    expect(preventDefault).toHaveBeenCalledOnce()
    expect(s.stopLoginShell).toHaveBeenCalledOnce()
    await flush()
    expect(s.quit).toHaveBeenCalledOnce()
    s.shellRunning = false
    s.appHandlers.get('before-quit')!({ preventDefault }) // from app.quit()
    expect(preventDefault).toHaveBeenCalledOnce()
  })

  it('sets the application menu; Windows sets none', async () => {
    await boot(false, true, 'darwin')
    expect(s.setApplicationMenu.mock.calls[0][0]).toMatchObject([{ label: 'OPM Desktop' }, {}, {}, {}])
    await boot(false)
    expect(s.setApplicationMenu.mock.calls).toEqual([[null]])
  })

  it('headless stays out of the Dock, and activate shows nothing', async () => {
    await boot(true, true, 'darwin')
    expect(s.setActivationPolicy).toHaveBeenCalledWith('accessory')
    s.appHandlers.get('activate')!()
    expect(s.windows[0].show).not.toHaveBeenCalled()
    expect(s.focus).not.toHaveBeenCalled()
    await boot(false, true, 'darwin')
    expect(s.setActivationPolicy).not.toHaveBeenCalled()
  })
})

describe('quitting twice', () => {
  it('a second quit while Pis are still closing waits too', async () => {
    await boot(false)
    s.openCount = 1
    const preventDefault = vi.fn()
    s.appHandlers.get('before-quit')!({ preventDefault })
    s.appHandlers.get('before-quit')!({ preventDefault })
    expect(preventDefault).toHaveBeenCalledTimes(2)
    s.openCount = 0
    s.appHandlers.get('before-quit')!({ preventDefault })
    expect(preventDefault).toHaveBeenCalledTimes(2)
  })
})

describe('one instance', () => {
  it('a second launch shows, restores and focuses the running window', async () => {
    await boot(false)
    const win = s.windows[0]
    win.close()
    win.minimized = true
    s.appHandlers.get('second-instance')!()
    expect([win.restore.mock.calls.length, win.show.mock.calls.length, win.focus.mock.calls.length]).toEqual([1, 1, 1])
  })

  it('the second process exits without opening a window or a tray', async () => {
    await boot(false, false)
    expect(s.exit).toHaveBeenCalledWith(0)
    expect(s.windows).toHaveLength(0)
    expect(s.trays).toHaveLength(0)
  })

  it('headless takes no lock', async () => {
    await boot(true, false)
    expect(s.requestSingleInstanceLock).not.toHaveBeenCalled()
    expect(s.exit).not.toHaveBeenCalled()
    expect(s.windows).toHaveLength(1)
  })
})

describe('the window: crash recovery and remembered state (index.ts wiring)', () => {
  const quit = (): void => void s.appHandlers.get('before-quit')!({ preventDefault: vi.fn() })
  const written = (): { bounds: unknown; maximized: boolean; zoom: number } =>
    JSON.parse(s.writeFileSync.mock.lastCall![1] as string)

  it('a crashed page reloads once its Pis have closed; not once quitting has begun', async () => {
    await boot(false)
    const { reload } = s.windows[0].webContents
    s.afterGone!()
    expect(reload).toHaveBeenCalledTimes(1)
    quit()
    s.afterGone!()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('the third crash within a minute shows the dialog instead; Try again reloads', async () => {
    await boot(false)
    const { reload } = s.windows[0].webContents
    for (let i = 0; i < 3; i++) s.afterGone!()
    expect(reload).toHaveBeenCalledTimes(2)
    expect(s.showMessageBox).toHaveBeenCalledOnce()
    expect(s.showMessageBox.mock.calls[0]).toEqual([s.windows[0], expect.objectContaining({ buttons: ['Try again', 'Quit'] })])
    await flush()
    expect(reload).toHaveBeenCalledTimes(3)
    expect(s.quit).not.toHaveBeenCalled()
  })

  it("the dialog's Quit quits without reloading", async () => {
    s.showMessageBox.mockResolvedValueOnce({ response: 1 })
    await boot(false)
    for (let i = 0; i < 3; i++) s.afterGone!()
    await flush()
    expect(s.quit).toHaveBeenCalledOnce()
    expect(s.windows[0].webContents.reload).toHaveBeenCalledTimes(2)
  })

  it('Try again after quitting has begun does not reload', async () => {
    let answer!: (r: { response: number }) => void
    s.showMessageBox.mockReturnValueOnce(new Promise((r) => (answer = r)))
    await boot(false)
    for (let i = 0; i < 3; i++) s.afterGone!()
    quit()
    answer({ response: 0 })
    await flush()
    expect(s.windows[0].webContents.reload).toHaveBeenCalledTimes(2)
  })

  it('headless: the third crash shows no dialog', async () => {
    await boot(true)
    for (let i = 0; i < 3; i++) s.afterGone!()
    expect(s.showMessageBox).not.toHaveBeenCalled()
  })

  it('a file saying maximised maximises the window before it is first shown', async () => {
    s.windowFile = JSON.stringify({ bounds: { x: 10, y: 10, width: 900, height: 600 }, maximized: true, zoom: 1 })
    await boot(false)
    const win = s.windows[0]
    expect(win.show).not.toHaveBeenCalled()
    win.handlers.get('ready-to-show')!()
    expect(win.maximize).toHaveBeenCalledOnce()
    expect(win.maximize.mock.invocationCallOrder[0]).toBeLessThan(win.show.mock.invocationCallOrder[0])
  })

  it('a file saying not maximised just shows it', async () => {
    s.windowFile = JSON.stringify({ bounds: { x: 10, y: 10, width: 900, height: 600 }, maximized: false, zoom: 1 })
    await boot(false)
    s.windows[0].handlers.get('ready-to-show')!()
    expect(s.windows[0].maximize).not.toHaveBeenCalled()
    expect(s.windows[0].show).toHaveBeenCalledOnce()
  })

  it('a change is written when the window hides, to <userData>/opm-window.json', async () => {
    await boot(false)
    const win = s.windows[0]
    win.handlers.get('resize')!()
    expect(s.writeFileSync).not.toHaveBeenCalled()
    win.handlers.get('hide')!()
    expect(s.writeFileSync).toHaveBeenCalledOnce()
    expect(s.writeFileSync.mock.calls[0][0]).toBe(join('C:\\profile', 'opm-window.json'))
    expect(written()).toEqual({ bounds: { x: 0, y: 0, width: 1280, height: 820 }, maximized: false, zoom: 1 })
  })

  it('a change is written on quit; maximised then minimised still saves maximised', async () => {
    await boot(false)
    const win = s.windows[0]
    win.maximized = true
    win.handlers.get('maximize')!()
    win.maximized = false // what Electron reports while minimised
    win.minimized = true
    win.handlers.get('move')!()
    quit()
    expect(s.writeFileSync).toHaveBeenCalledOnce()
    expect(written().maximized).toBe(true)
  })
})
