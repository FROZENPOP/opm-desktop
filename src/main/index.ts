import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, Menu, session, shell } from 'electron'
import { closeAll, closeAllWhenRendererResets, openCount, registerIpc } from './ipc'
import { extensionsDir, setExtensionsDir } from './pi/pi-process'
import { allowPermission, isExternalUrl, isHeadless, windowOptions } from './web-preferences'

let win: BrowserWindow | null = null

// Windows shows a toast only when this matches the Start-menu shortcut's ID: electron-builder.yml's appId.
app.setAppUserModelId('com.opm-desktop.app')

const devUrl = !app.isPackaged ? process.env['ELECTRON_RENDERER_URL'] : undefined
const indexFile = join(__dirname, '../renderer/index.html')
/** The page the window loads; the only page that may use the microphone. */
const appPage = devUrl ?? pathToFileURL(indexFile).href

function createWindow(): void {
  win = new BrowserWindow(windowOptions())
  if (!isHeadless()) win.on('ready-to-show', () => win?.show())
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

app.whenReady().then(() => {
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
    () => quitting
  )
  createWindow()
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
