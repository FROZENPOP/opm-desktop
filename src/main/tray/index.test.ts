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
    requestSingleInstanceLock: vi.fn(() => state.locked),
    exit: vi.fn(),
    quit: vi.fn(),
    closeAll: vi.fn(async () => {}),
    createFromPath: vi.fn((p: string) => ({ image: p }))
  }
  class FakeWindow {
    handlers = new Map<string, Handler>()
    minimized = false
    hide = vi.fn()
    show = vi.fn()
    focus = vi.fn()
    restore = vi.fn()
    webContents = { on: vi.fn(), setWindowOpenHandler: vi.fn(), getURL: () => '' }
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
    isMaximized = (): boolean => false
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
    quit: s.quit
  },
  BrowserWindow: h.FakeWindow,
  Tray: h.FakeTray,
  Menu: { setApplicationMenu: vi.fn(), buildFromTemplate: (t: unknown) => t },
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
  dialog: { showMessageBox: vi.fn() },
  shell: { openExternal: vi.fn() }
}))
vi.mock('../ipc', () => ({
  closeAll: s.closeAll,
  closeAllWhenRendererResets: vi.fn(),
  openCount: () => s.openCount,
  registerIpc: vi.fn()
}))
vi.mock('../theme/theme', () => ({ createTheme: () => ({ load: async () => {}, background: () => '#1f1e1d' }) }))
vi.mock('../pi/pi-process', () => ({ extensionsDir: () => 'ext', setExtensionsDir: vi.fn() }))

async function boot(headless: boolean, locked = true): Promise<void> {
  s.appHandlers.clear()
  s.windows.length = 0
  s.trays.length = 0
  s.locked = locked
  s.openCount = 0
  for (const f of [s.requestSingleInstanceLock, s.exit, s.quit, s.closeAll, s.createFromPath]) f.mockClear()
  if (headless) process.env.OPM_HEADLESS = '1'
  else delete process.env.OPM_HEADLESS
  vi.resetModules()
  await import('../index')
  await vi.waitFor(() => expect(s.windows.length + s.exit.mock.calls.length).toBeGreaterThan(0))
  await new Promise((r) => setImmediate(r))
}
const flush = (): Promise<void> => new Promise((r) => setImmediate(r))

const saved = process.env.OPM_HEADLESS
afterEach(() => {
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
