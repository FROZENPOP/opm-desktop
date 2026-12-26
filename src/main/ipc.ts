import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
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
  type SessionChange,
  type SessionKey
} from '../shared/ipc'
import { MOVES } from './pi/moves'
import { startPi, type BeforeEndRun, type PiProcess, type Told } from './pi/pi-process'
import { createNotifier, type Notifier, type ShowNotification } from './pi/notifications'
import { isHeadless } from './web-preferences'
import { folderIn, sameFolder } from './sessions'
import { createArchive } from './sessions/archive'
import { fileKey } from './sessions/file-key'
import { createSessionManager, isLooking, MESSAGES, type SessionManager } from './sessions/manage'
import { isNetworkPath, readFile, readImage } from './files'
import { transcribe, voiceStatus } from './voice'
import { firstChars } from './text'
import { getEnvironment } from './env'
import { getInstructions, readInstructionsFile, setInstructions } from './instructions'
import type { Theme } from './theme/theme'

export interface Open {
  pi: PiProcess
  /** The folder Pi runs in; undefined when it isn't known (manage.place). */
  cwd?: string
  folderOf?: string
  told?: Told
  startedIn?: string
  first?: string
  /** The file Pi writes to, as far as known: the one it was opened on, then what get_state says (manage.learn). */
  sessionFile?: string
  /** A Fork or Clone under way: when it ends, `sessionFile` is right again. */
  moving?: Promise<void>
  /** The window asked for it, or the owner has used it there: then only the window closes it. */
  window?: boolean
}

const open = new Map<SessionKey, Open>()

/** What happens to open sessions, for remote control (src/main/remote), whichever side opened them. */
const sessionHub = new EventEmitter<{
  opened: [SessionKey]
  event: [SessionKey, PiEvent]
  exit: [SessionKey, ExitInfo]
  closed: [SessionKey, ('archived' | 'deleted')?]
  /** A command the window is about to send. */
  sending: [SessionKey, RpcCommandInput]
  /** A command the window sent and Pi's answer. */
  sent: [SessionKey, RpcCommandInput, RpcResult<unknown>]
  /** A command went to Pi, whoever sent it, and Pi's answer, in order with the events; `ahead`: before some that came earlier. */
  wrote: [SessionKey, RpcCommandInput]
  replied: [SessionKey, RpcCommandInput, RpcResult<unknown>, ahead: boolean]
  /** The window answered a dialog. */
  answered: [SessionKey, string]
  /** Pi said which file it writes to, the same as before or another, and that session's name. */
  file: [SessionKey, file: string | undefined, name?: string]
  /** Pi runs in another folder now, or in one that isn't known. Comes before `file`. */
  folder: [SessionKey, string | undefined]
}>()

/** Dialog ids answered per session: the first answer, from the window or the phone, settles a dialog. */
const answered = new Map<SessionKey, Set<string>>()

/** True for the first answer to this dialog; false once it was answered, on either side. */
function claimAnswer(key: SessionKey, id: string): boolean {
  let ids = answered.get(key)
  if (!ids) answered.set(key, (ids = new Set()))
  if (ids.has(id)) return false
  ids.add(id)
  return true
}

/**
 * What remote control (src/main/remote) uses of the window's sessions: what happens to them, the open sessions, the
 * window's own open path (so the phone opens sessions the same way), the first-answer rule for dialogs, and renaming,
 * archiving and deleting. There is no plain close: only archiving and deleting a quiet session closes one the window
 * uses. registerIpc hands it out.
 */
export interface SessionAccess {
  hub: typeof sessionHub
  get(key: SessionKey): Open | undefined
  keys(): SessionKey[]
  open(opts: OpenOptions, onOpened?: (key: SessionKey) => void): Promise<{ key: SessionKey }>
  /** Closes a session the phone was opening, unless the window uses it too. */
  abandon(key: SessionKey): Promise<void>
  claimAnswer(key: SessionKey, id: string): boolean
  /** `run` is asked right before a session's Pi is told to end, and may still send to it; undefined when it needn't. */
  beforeEnd(run: BeforeEnd): void
  manage: SessionManager
}
export type BeforeEnd = (key: SessionKey, send: PiProcess['send']) => BeforeEndRun | undefined
let beforeEnd: BeforeEnd | undefined
// Set by registerIpc; closeAll clears it.
let activeNotifier: Notifier | undefined
// Children spawned whose `open` hasn't resolved yet; tracked so quitting shuts them down too.
const starting = new Set<PiProcess>()
// Children told to close that haven't exited yet; tracked so quitting waits until they are gone.
const closing = new Map<PiProcess, Promise<void>>()

function closePi(pi: PiProcess, key?: SessionKey): Promise<void> {
  let done = closing.get(pi)
  const first = done || key === undefined ? undefined : beforeEnd?.(key, (cmd, mark) => pi.send(cmd, mark))
  if (!done) closing.set(pi, (done = pi.close(undefined, first).finally(() => closing.delete(pi))))
  return done
}

function isDir(p: unknown): p is string {
  return typeof p === 'string' && isAbsolute(p) && existsSync(p) && statSync(p).isDirectory()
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
  const plain = (typeof title === 'string' ? title : '')
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const base = firstChars(plain, 100).replace(/[. ]+$/, '')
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
  theme?: Pick<Theme, 'get' | 'set'>,
  /** Tests give their own, so nothing reaches the real Trash. */
  trash: (path: string) => Promise<void> = (path) => shell.trashItem(path)
): SessionAccess {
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

  /** Sessions being archived or deleted, and how their Pi ended: the window drops them, and needn't show that. */
  const leaving = new Map<SessionKey, ExitInfo | undefined>()

  const openPath = async (opts: OpenOptions, onOpened?: (key: SessionKey) => void): Promise<{ key: SessionKey }> => {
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
      sessionHub.emit('event', key, event)
      deliver(() => toRenderer(Channels.event, key, event))
    }
    // Pi runs in the folder the session's file names, whatever the caller had it down for.
    const read = sessionFile === undefined ? undefined : folderIn(sessionFile)
    let cwd = read === null ? undefined : (read ?? opts.cwd)
    let told: Told | undefined
    notifier.add(key, opts.cwd)
    notifier.setFolder(key, cwd)
    // Resolves only once Pi answers; a Pi that fails to start rejects here with the spawn error or stderr tail.
    let child: PiProcess | undefined
    let pi: PiProcess
    try {
      pi = await startPi(opts.cwd, sessionFile, {
        onSpawn: (p) => {
          starting.add((child = p))
          p.on('event', onEvent)
          p.on('sent', (cmd) => sessionHub.emit('wrote', key, cmd))
          p.on('answer', (cmd, r, ahead) => sessionHub.emit('replied', key, cmd, r, ahead))
          p.asking = async (ask, now) => {
            if (open.has(key)) return manage.place(key, ask, now)
            // Still opening. What Pi itself says holds, and is where it is until it says more.
            if (now) notifier.setFolder(key, (cwd = (told = now).cwd))
            return cwd
          }
        }
      })
    } catch (e) {
      notifier.remove(key)
      sessionHub.emit('closed', key) // its dialogs, if it asked any, are gone
      throw e
    } finally {
      if (child) starting.delete(child)
    }
    const s: Open = { pi, cwd, told, startedIn: cwd, sessionFile, window: !onOpened }
    if (cwd === undefined || !sameFolder(cwd, opts.cwd))
      early.unshift(() => toRenderer(Channels.sessionChanged, { file: sessionFile ?? '', key, what: 'renamed', cwd: cwd ?? null } satisfies SessionChange))
    open.set(key, s)
    sessionHub.emit('opened', key)
    void manage.learn(key) // a new session's file, and the name for notifications
    setImmediate(() => {
      const held = early ?? []
      early = undefined
      for (const send of held) send()
    })
    // A Pi the app closed (close, closeAll) is already out of `open`; only one that died on its own notifies.
    const onExit = (info: ExitInfo): void => {
      if (open.delete(key)) notifier.exited(key)
      answered.delete(key)
      sessionHub.emit('exit', key, info)
      if (leaving.has(key)) leaving.set(key, info)
      else deliver(() => toRenderer(Channels.exit, key, info))
    }
    pi.on('exit', onExit)
    // Died between answering and now: report it like any other exit, after the events it sent first.
    if (pi.exit) onExit(pi.exit)
    onOpened?.(key)
    return { key }
  }

  // One Pi per session file, whichever side asks first: the other gets the same key, also while it is still starting.
  // `onOpened` is the phone's; without it the window asks, and then the session is the window's to close.
  const onFile = (file: string): [SessionKey, Open] | undefined => [...open].find(([, s]) => s.sessionFile !== undefined && fileKey(s.sessionFile) === file)
  const starts = new Map<string, { run: Promise<{ key: SessionKey }>; window: boolean }>()
  const openOnce = async (opts: OpenOptions, onOpened?: (key: SessionKey) => void): Promise<{ key: SessionKey }> => {
    if (typeof opts?.sessionFile !== 'string') return openPath(opts, onOpened)
    const file = fileKey(opts.sessionFile)
    for (;;) {
      // Whether a Fork under way leaves this file shows when it ends: an extension can cancel it.
      const moving = onFile(file)?.[1].moving
      const working = manage.working(file)
      if (!moving && !working) break
      await (working ?? moving)
      if (working && !existsSync(opts.sessionFile)) throw new Error('This session was moved or deleted.')
    }
    const running = onFile(file)?.[0]
    if (running && !onOpened) open.get(running)!.window = true
    const start = starts.get(file) ?? { run: running ? Promise.resolve({ key: running }) : openPath(opts, onOpened), window: false }
    if (!onOpened) start.window = true
    if (!running) starts.set(file, start)
    try {
      const r = await start.run
      const s = open.get(r.key)
      if (s && start.window) s.window = true
      return r
    } finally {
      if (starts.get(file) === start) starts.delete(file)
    }
  }
  ipcMain.handle(Channels.open, (_e, opts: OpenOptions) => openOnce(opts))

  /** Pi ran a prompt as a command instead of giving it to the model. */
  const ranCommand = (r: RpcResult<unknown>): boolean => r.ok && (r.data as { disposition?: unknown } | undefined)?.disposition === 'handled'

  const closePath = async (key: SessionKey, why?: 'archived' | 'deleted'): Promise<void> => {
    const s = open.get(key)
    open.delete(key)
    answered.delete(key)
    notifier.remove(key)
    if (s) sessionHub.emit('closed', key, why)
    if (s) await closePi(s.pi, key)
  }
  const abandon = async (key: SessionKey): Promise<void> => {
    if (!open.get(key)?.window) await closePath(key)
  }
  ipcMain.handle(Channels.close, (_e, key: SessionKey) => closePath(key))

  const manage = createSessionManager({
    hub: sessionHub,
    get: (key) => open.get(key),
    keys: () => [...open.keys()],
    starting: (file) => starts.get(file)?.run,
    closing: () => (closing.size ? Promise.all(closing.values()) : undefined),
    close: (key, why) => {
      leaving.set(key, undefined)
      return closePath(key, why)
    },
    leaving: (key, gone) => {
      const info = leaving.get(key)
      leaving.delete(key)
      if (!gone && info) toRenderer(Channels.exit, key, info)
    },
    withdraw: (key, id) => {
      if (!claim(key, id)) return
      open.get(key)?.pi.respondExtensionUi({ id, cancelled: true })
      sessionHub.emit('answered', key, id)
      toRenderer(Channels.dialogSettled, key, id)
    },
    archive: createArchive({ file: () => join(app.getPath('userData'), 'opm-archive.json') }),
    trash,
    toWindow: (change) => toRenderer(Channels.sessionChanged, change)
  })
  sessionHub.on('file', (key, _file, name) => notifier.setName(key, name))
  sessionHub.on('folder', (key, cwd) => notifier.setFolder(key, cwd))
  const claim = (key: SessionKey, id: string): boolean => {
    if (!claimAnswer(key, id)) return false
    manage.answered(key, id)
    return true
  }

  ipcMain.handle(Channels.send, async (_e, key: SessionKey, command: RpcCommandInput, on?: unknown): Promise<RpcResult<unknown>> => {
    const s = open.get(key)
    if (!s) return { ok: false, error: 'This session is not running.' }
    if (typeof command?.type !== 'string') return { ok: false, error: 'Command needs a type.' }
    // The window has been told already, or is about to be, and gives the message back where it was written.
    if (typeof on === 'string' && MESSAGES.has(command.type) && s.sessionFile !== undefined && fileKey(on) !== fileKey(s.sessionFile))
      return { ok: false, error: "Pi went on in another conversation, so the message wasn't sent." }
    // Reads and the level the window sends by itself, to show a session the phone started.
    if (!isLooking(command)) s.window = true
    sessionHub.emit('sending', key, command)
    const run = async (): Promise<RpcResult<unknown>> => {
      let r: RpcResult<unknown>
      try {
        r = await s.pi.send(command)
      } catch (e) {
        r = { ok: false, error: e instanceof Error ? e.message : String(e) }
      }
      // An extension's command can fork too, and Pi says nothing of it.
      if (MOVES.has(command.type) || ranCommand(r)) await manage.learn(key)
      return r
    }
    const running = manage.sending(key, command, run)
    if (MOVES.has(command.type)) {
      const moving = running.then(() => {
        if (s.moving === moving) s.moving = undefined
      })
      s.moving = moving
    }
    const r = await running
    sessionHub.emit('sent', key, command, r)
    return r
  })

  ipcMain.handle(Channels.listSessions, () => manage.list())
  ipcMain.handle(Channels.renameSession, (_e, file: unknown, name: unknown) => manage.rename({ file: str(file, 'file') }, str(name, 'name')))
  ipcMain.handle(Channels.deleteSession, (_e, file: unknown) => manage.remove({ file: str(file, 'file') }))
  ipcMain.handle(Channels.archiveSession, (_e, file: unknown, archived: unknown) => {
    if (typeof archived !== 'boolean') throw new Error('archived must be true or false.')
    const t = { file: str(file, 'file') }
    return archived ? manage.archive(t) : manage.unarchive(t)
  })
  ipcMain.handle(Channels.moveSession, async (_e, file: unknown, cwd: unknown) => {
    const f = str(file, 'file')
    const dir = str(cwd, 'cwd')
    refuseNetworkFolder(dir)
    if (!isDir(dir)) throw new Error('Folder does not exist.')
    return manage.move(f, dir) // the renderer closes the session's Pi first
  })

  ipcMain.handle(Channels.pickFolder, async () => {
    const win = getWindow()
    const opts = { properties: ['openDirectory' as const, 'createDirectory' as const] }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return r.canceled ? null : (r.filePaths[0] ?? null)
  })

  /** Reads in the folder Pi runs in now, and nowhere when that isn't known. */
  const inFolder = async <T>(key: SessionKey, read: (cwd: string) => Promise<T>): Promise<T | { error: string }> => {
    const cwd = await manage.place(key)
    if (cwd === undefined) return { error: "The folder this session runs in isn't known right now. Try again." }
    try {
      refuseNetworkFolder(cwd)
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) }
    }
    return read(cwd)
  }

  ipcMain.handle(Channels.readFile, (_e, key: SessionKey, path: unknown) => {
    const s = open.get(key)
    if (!s) return { error: 'This session is not running.' }
    const file = str(path, 'path')
    return inFolder(key, (cwd) => readFile(cwd, file))
  })

  ipcMain.handle(Channels.readImage, (_e, key: SessionKey, path: unknown) => {
    const s = open.get(key)
    if (!s) return { error: 'This session is not running.' }
    const file = str(path, 'path')
    return inFolder(key, (cwd) => readImage(cwd, file))
  })

  ipcMain.handle(Channels.respondExtensionUi, (_e, key: SessionKey, response: unknown) => {
    if (!isExtensionUiResponse(response)) {
      throw new Error('An extension UI response needs a string id and exactly one of value, confirmed or cancelled.')
    }
    const s = open.get(key)
    if (!s) throw new Error('This session is not running.')
    // Settled by the first answer: one from the phone came first.
    if (!claim(key, response.id)) throw new Error('Already answered')
    s.window = true
    s.pi.respondExtensionUi(response)
    sessionHub.emit('answered', key, response.id)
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
    return inFolder(key, getEnvironment)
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
  return { hub: sessionHub, get: (key) => open.get(key), keys: () => [...open.keys()], open: openOnce, abandon, claimAnswer: claim, beforeEnd: (run) => (beforeEnd = run), manage }
}

/** Close every Pi child (stdin EOF, then kill after 5 s) and wait until all are gone, those already closing included. */
export async function closeAll(): Promise<void> {
  const all = [...[...open].map(([key, s]) => [s.pi, key] as const), ...[...starting].map((pi) => [pi, undefined] as const)]
  const keys = [...open.keys()]
  open.clear()
  answered.clear()
  for (const key of keys) sessionHub.emit('closed', key)
  activeNotifier?.clear() // the renderer that could focus these sessions is gone (quit or reset)
  starting.clear()
  for (const [pi, key] of all) void closePi(pi, key)
  await Promise.all(closing.values())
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

/** Pis that may still be running: open, starting or closing. */
export function openCount(): number {
  return open.size + starting.size + closing.size
}
