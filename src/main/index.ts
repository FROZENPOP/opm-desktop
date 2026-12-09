import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, Menu, nativeImage, nativeTheme, session, shell, Tray } from 'electron'
import { closeAll, closeAllWhenRendererResets, openCount, registerIpc } from './ipc'
import { extensionsDir, setExtensionsDir } from './pi/pi-process'
import { createTheme, type Theme } from './theme/theme'
import { claimSingleInstance, closeAction, createAppTray, showWindow, trayIconPath } from './tray/tray'
import { allowPermission, isExternalUrl, isHeadless, windowOptions } from './web-preferences'

let win: BrowserWindow | null = null
// Kept here so the icon isn't garbage-collected out of the notification area.
let tray: Tray | null = null

// Windows shows a toast only when this matches the Start-menu shortcut's ID: electron-builder.yml's appId.
app.setAppUserModelId('com.opm-desktop.app')

const devUrl = !app.isPackaged ? process.env['ELECTRON_RENDERER_URL'] : undefined
const indexFile = join(__dirname, '../renderer/index.html')
/** The page the window loads; the only page that may use the microphone. */
const appPage = devUrl ?? pathToFileURL(indexFile).href

function createWindow(theme: Theme): void {
  win = new BrowserWindow(windowOptions(process.env, theme.background()))
  if (!isHeadless()) win.on('ready-to-show', () => win?.show())
  // × and Alt+F4 hide the window to the tray (its Pis keep running); headless runs and a quit close it.
  win.on('close', (e) => {
    if (closeAction(isHeadless(), quitting) !== 'hide') return
    e.preventDefault()
    win?.hide()
  })
  win.on('closed', () => {
    win = null
  })

  const contents = win.webContents
  closeAllWhenRendererResets(contents)
  contents.setWindowOpenHandler(({ url }) => {
    if (isExternalUrl(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  contents.on('will-navigate', (e, url) => {
    if (url === contents.getURL()) return
    e.preventDefault()
    if (isExternalUrl(url)) void shell.openExternal(url)
  })

  if (devUrl) void win.loadURL(devUrl)
  else void win.loadFile(indexFile)
}

let quitting = false

app.whenReady().then(async () => {
  // A second launch (Start menu, shortcut) shows the running window and exits before it opens anything.
  if (!claimSingleInstance(app, isHeadless(), () => showWindow(win))) {
    app.exit(0)
    return
  }
  // The stored theme applies before the window exists, so it never shows the other one first.
  const theme = createTheme({
    file: join(app.getPath('userData'), 'opm-settings.json'),
    nativeTheme,
    readFile: (p) => readFile(p, 'utf8'),
    writeFile: (p, data) => writeFile(p, data, 'utf8')
  })
  await theme.load()
  nativeTheme.on('updated', () => win?.setBackgroundColor(theme.background()))
  setExtensionsDir(extensionsDir(app.isPackaged, process.resourcesPath, app.getAppPath()))
  // No default menu: its Reload (Ctrl+R) would drop the renderer's sessions while their Pis keep running.
  Menu.setApplicationMenu(null)
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) => {
    const types = 'mediaTypes' in details ? (details.mediaTypes ?? []) : []
    callback(allowPermission(permission, details.requestingUrl, types, appPage))
  })
  session.defaultSession.setPermissionCheckHandler((_wc, permission, origin, details) =>
    allowPermission(permission, details.requestingUrl ?? origin, [details.mediaType ?? 'unknown'], appPage)
  )
  registerIpc(
    () => win,
    () => quitting,
    undefined,
    theme
  )
  createWindow(theme)
  if (!isHeadless())
    tray = createAppTray({
      createTray: (icon) => new Tray(nativeImage.createFromPath(icon)),
      buildMenu: (template) => Menu.buildFromTemplate(template),
      iconPath: trayIconPath(app.isPackaged, process.resourcesPath, app.getAppPath()),
      open: () => showWindow(win),
      quit: () => app.quit() // before-quit closes every Pi, then exits
    })
})

app.on('before-quit', (e) => {
  if (quitting) return
  quitting = true
  if (openCount() === 0) return
  e.preventDefault()
  void closeAll().finally(() => app.quit())
})

app.on('window-all-closed', () => {
  quitting = true
  void closeAll().finally(() => app.quit())
})

// Take the icon out of the notification area at once, not when Windows next notices the process is gone.
app.on('will-quit', () => tray?.destroy())
