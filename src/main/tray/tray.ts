import { join } from 'node:path'
import type { MenuItemConstructorOptions } from 'electron'

/** The window calls the tray and second-instance code make. */
export interface ShowableWindow {
  isDestroyed(): boolean
  isMinimized(): boolean
  restore(): void
  show(): void
  focus(): void
}

/** Brings the window back from the tray, the taskbar or behind other windows: restored, shown and focused. */
export function showWindow(win: ShowableWindow | null | undefined): void {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

/**
 * What closing the window (×, Alt+F4) does: hide it to the tray, so its Pis keep running, or let it close. Headless
 * runs and a quit already under way (tray Quit, closeAll) close as before.
 */
export function closeAction(headless: boolean, quitting: boolean): 'hide' | 'close' {
  return headless || quitting ? 'close' : 'hide'
}

/** The tray icon: resources/icon.ico in the installed app, build/icon.ico in dev. */
export function trayIconPath(isPackaged: boolean, resourcesPath: string, appPath: string): string {
  return isPackaged ? join(resourcesPath, 'icon.ico') : join(appPath, 'build', 'icon.ico')
}

export function trayMenu(open: () => void, quit: () => void): MenuItemConstructorOptions[] {
  return [
    { label: 'Open OPM Desktop', click: open },
    { type: 'separator' },
    { label: 'Quit OPM Desktop', click: quit }
  ]
}

/** The parts of Electron's Tray the app uses. */
export interface TrayLike<M> {
  setToolTip(tip: string): void
  setContextMenu(menu: M): void
  on(event: 'click', fn: () => void): unknown
}

export interface TrayHost<M, T extends TrayLike<M>> {
  createTray(iconPath: string): T
  buildMenu(template: MenuItemConstructorOptions[]): M
  iconPath: string
  open(): void
  quit(): void
}

/** The notification-area icon: tooltip "OPM Desktop", left click opens the window, right click shows Open / Quit. */
export function createAppTray<M, T extends TrayLike<M>>(host: TrayHost<M, T>): T {
  const tray = host.createTray(host.iconPath)
  tray.setToolTip('OPM Desktop')
  tray.setContextMenu(host.buildMenu(trayMenu(host.open, host.quit)))
  tray.on('click', host.open)
  return tray
}

/**
 * One instance outside headless runs: the first keeps the lock and a later launch shows its window; false means this
 * process is the later launch and must exit. Headless (tests) takes no lock, so test runs can overlap.
 */
export function claimSingleInstance(
  app: { requestSingleInstanceLock(): boolean; on(event: 'second-instance', fn: () => void): unknown },
  headless: boolean,
  show: () => void
): boolean {
  if (headless) return true
  if (!app.requestSingleInstanceLock()) return false
  app.on('second-instance', show)
  return true
}
