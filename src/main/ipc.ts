import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { app, BrowserWindow, clipboard, dialog, ipcMain, Notification, shell, type WebContents } from 'electron'
import {
  Channels,
  MAX_WAV_BYTES,
  type ExitInfo,
  type ExtensionUiResponse,
  type OpenOptions,
  type PiEvent,
  type RpcCommandInput,
  type RpcResult,
  type SessionKey
} from '../shared/ipc'
import { startPi, type PiProcess } from './pi/pi-process'
import { createNotifier, type Notifier, type ShowNotification } from './pi/notifications'
import { isHeadless } from './web-preferences'
import { deleteSession, listSessions, moveSession, renameSession } from './sessions'
import { readFile, readImage } from './files'
import { transcribe, voiceStatus } from './voice'
import { getEnvironment } from './env'
import { getInstructions, readInstructionsFile, setInstructions } from './instructions'
import type { Theme } from './theme/theme'

interface Open {
  pi: PiProcess
  cwd: string
}

const open = new Map<SessionKey, Open>()
// Set by registerIpc; closeAll clears it.
let activeNotifier: Notifier | undefined
// Children spawned whose `open` hasn't resolved yet; tracked so quitting shuts them down too.
const starting = new Set<PiProcess>()

function isDir(p: unknown): p is string {
  return typeof p === 'string' && isAbsolute(p) && existsSync(p) && statSync(p).isDirectory()
}

/**
 * `\\host\…`, `//host/…`, `\\?\UNC\…`, `\\?\GLOBALROOT\…`, `\\wsl$\…`, `\\wsl.localhost\…`: any path starting with
 * two slashes, except the local device forms on a drive letter or volume (`\\?\C:\…`, `\\.\Volume{…}\…`). Every other
 * device form (UNC, GLOBALROOT, a device name) counts, so it is refused before anything touches it. macOS has no
 * device forms, so there every such path counts.
 */
export function isNetworkPath(p: string, platform: NodeJS.Platform = process.platform): boolean {
  const device = platform !== 'darwin' && /^[\\/]{2}[?.][\\/](.*)$/s.exec(p)
  if (device) return !/^([a-z]:([\\/]|$)|volume\{[0-9a-f-]+\}([\\/]|$))/i.test(device[1])
  return /^[\\/]{2}/.test(p)
}

/**
 * A network or WSL folder can't host Pi: cmd.exe refuses to start in one and runs Pi in C:\Windows instead.
 * The literal path is checked before anything touches it; then its real path, for a mapped drive. On macOS a folder on
 * a mounted network volume (/Volumes/…) is an ordinary path and is allowed.
 */
export function refuseNetworkFolder(cwd: string, realpath: (p: string) => string = realpathSync.native): void {
  const refuse = (): never => {
    throw new Error(`OPM Desktop can't run Pi in a network or WSL folder yet: ${cwd}`)
  }
  if (isNetworkPath(cwd)) refuse()
  let real: string
  try {
    real = realpath(cwd)
  } catch {
    return // missing: the folder check reports it
  }
  if (isNetworkPath(real)) refuse()
}

/** A Windows-safe file name for `<title>.html`: no reserved characters, at most 100 characters, never empty. */
export function htmlFileName(title: unknown): string {
  const base = (typeof title === 'string' ? title : '')
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100)
    .replace(/[. ]+$/, '')
  return `${base || 'session'}.html`
}

function str(v: unknown, what: string): string {
  if (typeof v !== 'string') throw new Error(`${what} must be a string.`)
  return v
}

/** A string id plus exactly one of value (string), confirmed (boolean) or cancelled (true), nothing else. */
export function isExtensionUiResponse(r: unknown): r is ExtensionUiResponse {
  if (typeof r !== 'object' || r === null || Array.isArray(r)) return false
  const { id, ...rest } = r as Record<string, unknown>
  const keys = Object.keys(rest)
  if (typeof id !== 'string' || keys.length !== 1) return false
  const [k] = keys
  return (
    (k === 'value' && typeof rest.value === 'string') ||
    (k === 'confirmed' && typeof rest.confirmed === 'boolean') ||
    (k === 'cancelled' && rest.cancelled === true)
  )
}

const electronNotification: ShowNotification = ({ title, body, onClick }) => {
  const n = new Notification({ title, body })
  n.on('click', onClick)
  n.show()
  return n
}

export function registerIpc(
  getWindow: () => BrowserWindow | null,
  isQuitting: () => boolean = () => false,
  show: ShowNotification = electronNotification,
  theme?: Pick<Theme, 'get' | 'set'>
): void {
  const liveWindow = (): BrowserWindow | undefined => {
    const win = getWindow()
    return win && !win.isDestroyed() ? win : undefined
  }
  const toRenderer = (channel: string, ...args: unknown[]): void => liveWindow()?.webContents.send(channel, ...args)
  const notifier = createNotifier({
    show,
    isFocused: () => liveWindow()?.isFocused() ?? false,
    isHeadless: () => isHeadless(),
    activate: (key) => {
      const win = liveWindow()
      if (!win) return
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
      win.webContents.send(Channels.focusSession, key)
    }
  })
  activeNotifier = notifier

  ipcMain.handle(Channels.open, async (_e, opts: OpenOptions) => {
    if (isQuitting()) throw new Error('OPM Desktop is quitting.')
    if (typeof opts?.cwd === 'string') refuseNetworkFolder(opts.cwd)
    if (!isDir(opts?.cwd)) throw new Error('Folder does not exist.')
    const sessionFile = opts.sessionFile === undefined ? undefined : str(opts.sessionFile, 'sessionFile')
    const key = randomUUID()
    // Events Pi sends before `open` resolves (a dialog or notify during switch_session) wait here, in order, and go
    // out right after the renderer has the key. Exits are already held by the store for keys it hasn't seen.
    let early: (() => void)[] | undefined = []
    const deliver = (send: () => void): void => {
      if (early) early.push(send)
      else send()
    }
    const onEvent = (event: PiEvent): void => {
      notifier.event(key, event)
      deliver(() => toRenderer(Channels.event, key, event))
    }
    notifier.add(key, opts.cwd)
    // Resolves only once Pi answers; a Pi that fails to start rejects here with the spawn error or stderr tail.
    let child: PiProcess | undefined
    let pi: PiProcess
    try {
      pi = await startPi(opts.cwd, sessionFile, {
        onSpawn: (p) => {
          starting.add((child = p))
          p.on('event', onEvent)
        }
      })
    } catch (e) {
      notifier.remove(key)
      throw e
    } finally {
      if (child) starting.delete(child)
    }
    open.set(key, { pi, cwd: opts.cwd })
    // The name for notifications; later renames arrive as session_info_changed.
    // A Pi that dies before answering rejects this; its exit is reported through onExit.
    void pi.send<{ sessionName?: string }>({ type: 'get_state' }).then(
      (r) => r.ok && notifier.setName(key, r.data?.sessionName),
      () => {}
    )
    setImmediate(() => {
      const held = early ?? []
      early = undefined
      for (const send of held) send()
    })
    // A Pi the app closed (close, closeAll) is already out of `open`; only one that died on its own notifies.
    const onExit = (info: ExitInfo): void => {
      if (open.delete(key)) notifier.exited(key)
      deliver(() => toRenderer(Channels.exit, key, info))
    }
    pi.on('exit', onExit)
    // Died between answering and now: report it like any other exit, after the events it sent first.
    if (pi.exit) onExit(pi.exit)
    return { key }
  })

  ipcMain.handle(Channels.close, async (_e, key: SessionKey) => {
    const s = open.get(key)
    open.delete(key)
    notifier.remove(key)
    await s?.pi.close()
  })

  ipcMain.handle(Channels.send, async (_e, key: SessionKey, command: RpcCommandInput): Promise<RpcResult<unknown>> => {
    const s = open.get(key)
    if (!s) return { ok: false, error: 'This session is not running.' }
    if (typeof command?.type !== 'string') return { ok: false, error: 'Command needs a type.' }
    try {
      return await s.pi.send(command)
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  })

  ipcMain.handle(Channels.listSessions, () => listSessions())
  ipcMain.handle(Channels.renameSession, (_e, file: unknown, name: unknown) =>
    renameSession(str(file, 'file'), str(name, 'name'))
  )
  ipcMain.handle(Channels.deleteSession, (_e, file: unknown) => deleteSession(str(file, 'file')))
  ipcMain.handle(Channels.moveSession, async (_e, file: unknown, cwd: unknown) => {
    const f = str(file, 'file')
    const dir = str(cwd, 'cwd')
    refuseNetworkFolder(dir)
    if (!isDir(dir)) throw new Error('Folder does not exist.')
    return moveSession(f, dir) // the renderer closes the session's Pi first
  })

  ipcMain.handle(Channels.pickFolder, async () => {
    const win = getWindow()
    const opts = { properties: ['openDirectory' as const, 'createDirectory' as const] }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return r.canceled ? null : (r.filePaths[0] ?? null)
  })

  ipcMain.handle(Channels.readFile, (_e, key: SessionKey, path: unknown) => {
    const s = open.get(key)
    if (!s) return { error: 'This session is not running.' }
    return readFile(s.cwd, str(path, 'path'))
  })

  ipcMain.handle(Channels.readImage, (_e, key: SessionKey, path: unknown) => {
    const s = open.get(key)
    if (!s) return { error: 'This session is not running.' }
    return readImage(s.cwd, str(path, 'path'))
  })

  ipcMain.handle(Channels.respondExtensionUi, (_e, key: SessionKey, response: unknown) => {
    if (!isExtensionUiResponse(response)) {
      throw new Error('An extension UI response needs a string id and exactly one of value, confirmed or cancelled.')
    }
    const s = open.get(key)
    if (!s) throw new Error('This session is not running.')
    s.pi.respondExtensionUi(response)
  })

  ipcMain.handle(Channels.voiceStatus, () => voiceStatus())
  ipcMain.handle(Channels.transcribe, (_e, wav: unknown) => {
    if (!(wav instanceof ArrayBuffer)) return { error: 'Expected the recording as an ArrayBuffer.' }
    if (wav.byteLength > MAX_WAV_BYTES) return { error: 'The recording is over 10 MB.' }
    return transcribe(wav)
  })

  ipcMain.handle(Channels.getEnvironment, (_e, key: SessionKey) => {
    const s = open.get(key)
    if (!s) return { error: 'This session is not running.' }
    return getEnvironment(s.cwd)
  })

  ipcMain.handle(Channels.getInstructions, () => getInstructions())
  ipcMain.handle(Channels.setInstructions, (_e, text: unknown) => setInstructions(text))
  ipcMain.handle(Channels.loadInstructionsFile, async () => {
    const win = getWindow()
    const opts = {
      title: 'Load instructions',
      properties: ['openFile' as const],
      filters: [{ name: 'Instructions (.md, .txt)', extensions: ['md', 'txt'] }]
    }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    const file = r.canceled ? undefined : r.filePaths[0]
    return file ? readInstructionsFile(file) : null
  })

  // Show in folder takes only a file this run's save dialog returned, so the renderer can't reveal any other path.
  const exported = new Set<string>()
  ipcMain.handle(Channels.saveHtmlDialog, async (_e, name: unknown) => {
    const win = getWindow()
    const opts = {
      title: 'Export session',
      defaultPath: join(app.getPath('downloads'), htmlFileName(name)),
      filters: [{ name: 'HTML', extensions: ['html'] }]
    }
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (r.canceled || !r.filePath) return null
    exported.add(r.filePath)
    return r.filePath
  })
  ipcMain.handle(Channels.showInFolder, (_e, path: unknown) => {
    const file = str(path, 'path')
    if (!exported.has(file) || isNetworkPath(file)) throw new Error('Only a file exported here can be shown in its folder.')
    shell.showItemInFolder(file)
  })
  ipcMain.handle(Channels.copyText, (_e, text: unknown) => clipboard.writeText(str(text, 'text')))
  // The tray's Quit: before-quit (src/main/index.ts) closes every Pi, then the app exits.
  ipcMain.handle(Channels.quit, () => app.quit())

  if (theme) {
    ipcMain.handle(Channels.getTheme, () => theme.get())
    ipcMain.handle(Channels.setTheme, (_e, mode: unknown) => theme.set(mode))
  }
}

/** Close every Pi child (stdin EOF, then kill after 5 s). */
export async function closeAll(): Promise<void> {
  const all = [...[...open.values()].map((s) => s.pi), ...starting]
  open.clear()
  activeNotifier?.clear() // the renderer that could focus these sessions is gone (quit or reset)
  starting.clear()
  await Promise.all(all.map((pi) => pi.close()))
}

/**
 * A renderer that crashes, reloads or navigates loses every session it had open, so their Pis are closed, exactly as
 * on quit. Only a navigation that committed counts (did-navigate: main frame, not same-document, reloads included);
 * one that will-navigate blocked, such as a file dropped outside the composer, leaves the sessions running.
 * The first committed navigation is the initial load. `afterGone` runs once a crashed page's Pis have all closed
 * (index.ts reloads the page there), so no Pi outlives its page.
 */
export function closeAllWhenRendererResets(contents: WebContents, afterGone?: () => void): void {
  let loads = 0
  contents.on('render-process-gone', () => void closeAll().finally(() => afterGone?.()))
  contents.on('did-navigate', () => {
    if (loads++ > 0) void closeAll()
  })
}

export function openCount(): number {
  return open.size + starting.size
}
