import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { claimSingleInstance, closeAction, createAppTray, hideWindow, showWindow, trayIconPath } from './tray'

const fakeWindow = (minimized = false, destroyed = false): Parameters<typeof showWindow>[0] & Record<string, unknown> => ({
  isDestroyed: () => destroyed,
  isMinimized: () => minimized,
  restore: vi.fn(),
  show: vi.fn(),
  focus: vi.fn()
})

describe('closeAction', () => {
  it('hides to the tray unless headless or already quitting', () => {
    expect(closeAction(false, false)).toBe('hide')
    expect(closeAction(true, false)).toBe('close')
    expect(closeAction(false, true)).toBe('close')
  })
})

describe('showWindow', () => {
  it('restores a minimized window, then shows and focuses it', () => {
    const w = fakeWindow(true)
    showWindow(w)
    expect(w.restore).toHaveBeenCalledTimes(1)
    expect(w.show).toHaveBeenCalledTimes(1)
    expect(w.focus).toHaveBeenCalledTimes(1)
  })

  it('shows a hidden window without restoring it, and ignores a missing or destroyed one', () => {
    const w = fakeWindow()
    showWindow(w)
    expect(w.restore).not.toHaveBeenCalled()
    expect(w.show).toHaveBeenCalledTimes(1)
    const gone = fakeWindow(true, true)
    showWindow(gone)
    showWindow(null)
    expect(gone.show).not.toHaveBeenCalled()
  })
})

describe('hideWindow', () => {
  const fake = (fullScreen: boolean): { win: Parameters<typeof hideWindow>[0] & { left?: () => void; destroyed: boolean }; calls: string[] } => {
    const calls: string[] = []
    const win = {
      left: undefined as (() => void) | undefined,
      destroyed: false,
      isDestroyed: () => win.destroyed,
      isFullScreen: () => fullScreen,
      setFullScreen: (on: boolean) => void calls.push(`fullScreen ${on}`),
      once: (_: 'leave-full-screen', fn: () => void) => (win.left = fn),
      hide: () => void calls.push('hide')
    }
    return { win, calls }
  }

  it('on macOS leaves full screen, and hides only once it has', () => {
    const { win, calls } = fake(true)
    hideWindow(win, 'darwin')
    expect(calls).toEqual(['fullScreen false'])
    win.left!()
    expect(calls).toEqual(['fullScreen false', 'hide'])
  })
  it('leaves alone a window destroyed on the way (a quit)', () => {
    const { win, calls } = fake(true)
    hideWindow(win, 'darwin')
    win.destroyed = true
    win.left!()
    expect(calls).toEqual(['fullScreen false'])
  })
  it('otherwise hides at once', () => {
    for (const [full, platform] of [[false, 'darwin'], [false, 'win32'], [true, 'win32']] as const) {
      const { win, calls } = fake(full)
      hideWindow(win, platform)
      expect(calls).toEqual(['hide'])
    }
  })
})

describe('trayIconPath', () => {
  it('reads resources/icon.ico when packaged and build/icon.ico from the app path in dev', () => {
    expect(trayIconPath(true, 'C:\\app\\resources', 'C:\\app\\resources\\app.asar', 'win32')).toBe(join('C:\\app\\resources', 'icon.ico'))
    expect(trayIconPath(false, 'C:\\electron\\resources', 'C:\\repo', 'win32')).toBe(join('C:\\repo', 'build', 'icon.ico'))
  })
  it('on macOS reads trayTemplate.png from the same places', () => {
    expect(trayIconPath(true, '/A.app/Contents/Resources', '/A.app/Contents/Resources/app.asar', 'darwin')).toBe(
      join('/A.app/Contents/Resources', 'trayTemplate.png')
    )
    expect(trayIconPath(false, '/electron', '/repo', 'darwin')).toBe(join('/repo', 'build', 'trayTemplate.png'))
  })
})

describe('createAppTray', () => {
  it('sets the tooltip, opens on left click and has the Open / separator / Quit menu', () => {
    const tray = { setToolTip: vi.fn(), setContextMenu: vi.fn(), on: vi.fn() }
    const host = {
      createTray: vi.fn(() => tray),
      buildMenu: vi.fn((t: unknown) => ({ built: t })),
      iconPath: 'icon.ico',
      open: vi.fn(),
      quit: vi.fn(),
      platform: 'win32' as const
    }
    createAppTray(host)
    expect(host.createTray).toHaveBeenCalledWith('icon.ico')
    expect(tray.setToolTip).toHaveBeenCalledWith('OPM Desktop')
    expect(tray.on).toHaveBeenCalledWith('click', host.open)
    const template = host.buildMenu.mock.calls[0][0] as { label?: string; type?: string; click?: () => void }[]
    expect(template.map((i) => i.label ?? i.type)).toEqual(['Open OPM Desktop', 'separator', 'Quit OPM Desktop'])
    expect(tray.setContextMenu).toHaveBeenCalledWith({ built: template })
    template[0].click!()
    expect(host.open).toHaveBeenCalledTimes(1)
    template[2].click!()
    expect(host.quit).toHaveBeenCalledTimes(1)
  })
  it('on macOS a click only opens the menu', () => {
    const tray = { setToolTip: vi.fn(), setContextMenu: vi.fn(), on: vi.fn() }
    createAppTray({ createTray: () => tray, buildMenu: (t) => t, iconPath: 'x', open: vi.fn(), quit: vi.fn(), platform: 'darwin' })
    expect(tray.setContextMenu).toHaveBeenCalledOnce()
    expect(tray.on).not.toHaveBeenCalled()
  })
})

describe('claimSingleInstance', () => {
  const fakeApp = (locked: boolean): Parameters<typeof claimSingleInstance>[0] & Record<string, ReturnType<typeof vi.fn>> => ({
    requestSingleInstanceLock: vi.fn((): boolean => locked),
    on: vi.fn((): unknown => undefined)
  })

  it('the first instance keeps the lock and shows its window on a second launch', () => {
    const app = fakeApp(true)
    const show = vi.fn()
    expect(claimSingleInstance(app, false, show)).toBe(true)
    expect(app.on).toHaveBeenCalledWith('second-instance', show)
  })

  it('a second launch gets false (it must exit); headless takes no lock', () => {
    expect(claimSingleInstance(fakeApp(false), false, vi.fn())).toBe(false)
    const headless = fakeApp(false)
    expect(claimSingleInstance(headless, true, vi.fn())).toBe(true)
    expect(headless.requestSingleInstanceLock).not.toHaveBeenCalled()
  })
})
