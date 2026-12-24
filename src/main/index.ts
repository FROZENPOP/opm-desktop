import { writeFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, clipboard, dialog, Menu, nativeImage, nativeTheme, screen, session, shell, Tray } from 'electron'
import { closeAll, closeAllWhenRendererResets, openCount, registerIpc } from './ipc'
import { applyLoginPath, loginShellRunning, stopLoginShell } from './env/login-path'
import { appMenu } from './menu/menu'
import type { RemoteControl } from './remote/control'
import { startRemoteControl } from './remote/electron'
import { extensionsDir, setExtensionsDir } from './pi/pi-process'
import { createTheme, type Theme } from './theme/theme'
import { claimSingleInstance, closeAction, createAppTray, hideWindow, showWindow, trayIconPath } from './tray/tray'
import { allowPermission, isExternalUrl, isHeadless, NO_DICTIONARY_DOWNLOADS, windowOptions } from './web-preferences'
import { contextMenuTemplate } from './window/context-menu'
import { createCrashPolicy } from './window/crash'
import { chooseBounds, createWindowStateStore, DEFAULT_SIZE, settleSize, stateOf, type WindowStateStore } from './window/window-state'
import { handleZoom } from './window/zoom'

const isMac = process.platform === 'darwin'

let win: BrowserWindow | null = null
// Kept here so the icon isn't garbage-collected out of the notification area.
let tray: Tray | null = null
let remote: RemoteControl | undefined

// Windows shows a toast only when this matches the Start-menu shortcut's ID: electron-builder.yml's appId.
app.setAppUserModelId('com.opm-desktop.app')

// A headless run on macOS stays out of the Dock and never becomes the active app.
if (isMac && isHeadless()) app.setActivationPolicy('accessory')

const devUrl = !app.isPackaged ? process.env['ELECTRON_RENDERER_URL'] : undefined
const indexFile = join(__dirname, '../renderer/index.html')
/** The page the window loads; the only page that may use the microphone. */
const appPage = devUrl ?? pathToFileURL(indexFile).href

/**
 * <userData>/opm-window.json. Headless runs neither read nor write it, unless a test names its own file in
 * OPM_WINDOW_FILE.
 */
function windowStateFile(): string | undefined {
  if (isHeadless()) return process.env['OPM_WINDOW_FILE'] || undefined
  return join(app.getPath('userData'), 'opm-window.json')
}

let windowState: WindowStateStore | undefined

async function createWindow(theme: Theme): Promise<void> {
  const file = windowStateFile()
  windowState = file
    ? createWindowStateStore({
        file,
        readFile: (p) => readFile(p, 'utf8'),
        // Synchronous, so a write on quit finishes before the process exits.
        writeFile: async (p, data) => writeFileSync(p, data, 'utf8')
      })
    : undefined
  const saved = (await windowState?.load()) ?? null
  const bounds = windowState
    ? chooseBounds(
        saved?.bounds,
        screen.getAllDisplays().map((d) => d.workArea),
        screen.getPrimaryDisplay().workArea
      )
    : {}
  let zoom = saved?.zoom ?? 1
  const options = windowOptions(process.env, theme.background(), bounds, zoom)
  const w = new BrowserWindow(options)
  settleSize(w, options.width ?? DEFAULT_SIZE.width, options.height ?? DEFAULT_SIZE.height)
  win = w
  // The last state seen while not minimised; a minimised window saves this instead of its own.
  let last = saved
  const save = (): void => {
    last = stateOf(w, zoom, last)
    windowState?.schedule(() => (last = stateOf(w, zoom, last)))
  }
  // A maximised window is maximised before it is first shown (maximize() shows it), so the small one never flashes.
  if (!isHeadless())
    w.once('ready-to-show', () => {
      if (saved?.maximized) w.maximize()
      w.show()
    })
  w.on('resize', save)
  w.on('move', save)
  w.on('maximize', save)
  w.on('unmaximize', save)
  w.on('hide', () => void windowState?.flush())
  // ×, Alt+F4 and Cmd+W hide the window to the tray (its Pis keep running); headless runs and a quit close it.
  w.on('close', (e) => {
    void windowState?.flush()
    if (closeAction(isHeadless(), quitting) !== 'hide') return
    e.preventDefault()
    hideWindow(w)
  })
  w.on('closed', () => {
    win = null
  })

  const contents = w.webContents
  handleZoom(contents, zoom, (z) => {
    zoom = z
    save()
  })
  contents.on('context-menu', (_e, params) => {
    const template = contextMenuTemplate(params, {
      copyText: (text) => clipboard.writeText(text),
      replaceMisspelling: (word) => contents.replaceMisspelling(word)
    })
    // Headless: a native menu would open on the owner's screen.
    if (template.length > 0 && !isHeadless()) Menu.buildFromTemplate(template).popup({ window: w })
  })
  // A crashed page's Pis close, then the page reloads; the third crash in a minute asks instead. Never while quitting.
  const crashes = createCrashPolicy()
  const reload = (): void => {
    if (!quitting && !contents.isDestroyed()) contents.reload()
  }
  closeAllWhenRendererResets(contents, () => {
    if (quitting || contents.isDestroyed()) return
    if (crashes.onCrash() === 'reload') return reload()
    if (isHeadless()) return
    void dialog
      .showMessageBox(w, {
        type: 'error',
        title: 'OPM Desktop',
        message: 'OPM Desktop keeps stopping.',
        detail: 'The window crashed three times in a minute. Your sessions are in the sidebar.',
        buttons: ['Try again', 'Quit'],
        defaultId: 0,
        cancelId: 1,
        noLink: true
      })
      .then(({ response }) => (response === 0 ? reload() : app.quit()))
  })
  contents.setWindowOpenHandler(({ url }) => {
    if (isExternalUrl(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  contents.on('will-navigate', (e, url) => {
    if (url === contents.getURL()) return
    e.preventDefault()
    if (isExternalUrl(url)) void shell.openExternal(url)
  })

  if (devUrl) void w.loadURL(devUrl)
  else void w.loadFile(indexFile)
}

let quitting = false

/** Shows the window because the user asked for it: macOS brings a window forward only with its app. */
function reveal(): void {
  showWindow(win)
  if (isMac) app.focus({ steal: true })
}

app.whenReady().then(async () => {
  // A second launch (Start menu, shortcut) shows the running window and exits before it opens anything.
  if (!claimSingleInstance(app, isHeadless(), reveal)) {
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
  // Never the default menu: its Reload (Ctrl+R) would drop the renderer's sessions while their Pis keep running.
  const menu = appMenu()
  Menu.setApplicationMenu(menu && Menu.buildFromTemplate(menu))
  // Before the window loads, so the spellchecker never fetches a dictionary from the web.
  session.defaultSession.setSpellCheckerDictionaryDownloadURL(NO_DICTIONARY_DOWNLOADS)
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) => {
    const types = 'mediaTypes' in details ? (details.mediaTypes ?? []) : []
    callback(allowPermission(permission, details.requestingUrl, types, appPage))
  })
  session.defaultSession.setPermissionCheckHandler((_wc, permission, origin, details) =>
    allowPermission(permission, details.requestingUrl ?? origin, [details.mediaType ?? 'unknown'], appPage)
  )
  await applyLoginPath(app) // before anything is spawned, which only the window's page asks for
  if (quitting) return
  const sessions = registerIpc(
    () => win,
    () => quitting,
    undefined,
    theme
  )
  // Off unless the owner turned it on; while off nothing listens. (Tests that stub registerIpc get no sessions, so no
  // remote control.)
  if (sessions) {
    remote = startRemoteControl(() => win, sessions)
    await remote.init()
  }
  await createWindow(theme)
  if (!isHeadless())
    tray = createAppTray({
      createTray: (icon) => new Tray(nativeImage.createFromPath(icon)),
      buildMenu: (template) => Menu.buildFromTemplate(template),
      iconPath: trayIconPath(app.isPackaged, process.resourcesPath, app.getAppPath()),
      open: reveal,
      quit: () => app.quit() // before-quit closes every Pi, then exits
    })
})

// A click on the Dock icon.
app.on('activate', () => {
  if (!isHeadless()) reveal()
})

/** Ends every child process, then quits. Each has its own time limit, so this always finishes. */
function shutDown(): void {
  void Promise.all([remote?.shutdown(), closeAll(), stopLoginShell()]).finally(() => app.quit())
}

// Also for a second Cmd+Q while the first still waits: the app goes only once nothing it started is left.
app.on('before-quit', (e) => {
  quitting = true
  void windowState?.flush()
  if (openCount() === 0 && !loginShellRunning() && !remote?.busy()) return
  e.preventDefault()
  shutDown()
})

app.on('window-all-closed', () => {
  quitting = true
  shutDown()
})

// Take the icon out of the notification area at once, not when Windows next notices the process is gone.
app.on('will-quit', () => tray?.destroy())
