import { join } from 'node:path'
import { app, BrowserWindow, shell } from 'electron'
import { closeAll, openCount, registerIpc } from './ipc'
import { isExternalUrl, webPreferences } from './web-preferences'

let win: BrowserWindow | null = null

function createWindow(): void {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 720,
    minHeight: 480,
    show: false,
    autoHideMenuBar: true,
    title: 'OPM Desktop',
    webPreferences
  })
  win.on('ready-to-show', () => win?.show())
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

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (!app.isPackaged && devUrl) void win.loadURL(devUrl)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

app.whenReady().then(() => {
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
