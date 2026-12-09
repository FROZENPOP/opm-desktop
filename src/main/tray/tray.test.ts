import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { claimSingleInstance, closeAction, createAppTray, showWindow, trayIconPath } from './tray'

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

describe('trayIconPath', () => {
  it('reads resources/icon.ico when packaged and build/icon.ico from the app path in dev', () => {
    expect(trayIconPath(true, 'C:\\app\\resources', 'C:\\app\\resources\\app.asar')).toBe(join('C:\\app\\resources', 'icon.ico'))
    expect(trayIconPath(false, 'C:\\electron\\resources', 'C:\\repo')).toBe(join('C:\\repo', 'build', 'icon.ico'))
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
      quit: vi.fn()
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
