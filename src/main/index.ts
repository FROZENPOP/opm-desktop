import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, session, shell } from 'electron'
import { closeAll, openCount, registerIpc } from './ipc'
import { setAppPath } from './pi/pi-process'
import { allowPermission, isExternalUrl, isHeadless, windowOptions } from './web-preferences'

let win: BrowserWindow | null = null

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

app.whenReady().then(() => {
  setAppPath(app.getAppPath())
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) => {
    const types = 'mediaTypes' in details ? (details.mediaTypes ?? []) : []
    callback(allowPermission(permission, details.requestingUrl, types, appPage))
  })
  session.defaultSession.setPermissionCheckHandler((_wc, permission, origin, details) =>
    allowPermission(permission, details.requestingUrl ?? origin, [details.mediaType ?? 'unknown'], appPage)
  )
  registerIpc(() => win)
  createWindow()
})

let quitting = false
app.on('before-quit', (e) => {
  if (quitting || openCount() === 0) return
  e.preventDefault()
  quitting = true
  void closeAll().finally(() => app.quit())
})

app.on('window-all-closed', () => {
  void closeAll().finally(() => app.quit())
})
