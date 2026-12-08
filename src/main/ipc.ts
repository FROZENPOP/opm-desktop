import { randomUUID } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { BrowserWindow, dialog, ipcMain } from 'electron'
import {
  Channels,
  MAX_WAV_BYTES,
  type ExtensionUiResponse,
  type OpenOptions,
  type RpcCommandInput,
  type RpcResult,
  type SessionKey
} from '../shared/ipc'
import { startPi, type PiProcess } from './pi/pi-process'
import { deleteSession, listSessions, renameSession } from './sessions'
import { readFile } from './files'
import { transcribe, voiceStatus } from './voice'
import { getEnvironment } from './env'

interface Open {
  pi: PiProcess
  cwd: string
}

const open = new Map<SessionKey, Open>()
// Children spawned whose `open` hasn't resolved yet; tracked so quitting shuts them down too.
const starting = new Set<PiProcess>()

function isDir(p: unknown): p is string {
  return typeof p === 'string' && isAbsolute(p) && existsSync(p) && statSync(p).isDirectory()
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

export function registerIpc(getWindow: () => BrowserWindow | null): void {
  const toRenderer = (channel: string, ...args: unknown[]): void => {
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send(channel, ...args)
  }

  ipcMain.handle(Channels.open, async (_e, opts: OpenOptions) => {
    if (!isDir(opts?.cwd)) throw new Error('Folder does not exist.')
    const sessionFile = opts.sessionFile === undefined ? undefined : str(opts.sessionFile, 'sessionFile')
    // Resolves only once Pi answers; a Pi that fails to start rejects here with the spawn error or stderr tail.
    let child: PiProcess | undefined
    let pi: PiProcess
    try {
      pi = await startPi(opts.cwd, sessionFile, { onSpawn: (p) => starting.add((child = p)) })
    } finally {
      if (child) starting.delete(child)
    }
    const key = randomUUID()
    open.set(key, { pi, cwd: opts.cwd })
    pi.on('event', (event) => toRenderer(Channels.event, key, event))
    pi.on('exit', (info) => {
      open.delete(key)
      toRenderer(Channels.exit, key, info)
    })
    if (pi.exit) {
      // Died between answering and now: report it like any other exit (the store holds exits for keys it hasn't seen yet).
      open.delete(key)
      toRenderer(Channels.exit, key, pi.exit)
    }
    return { key }
  })

  ipcMain.handle(Channels.close, async (_e, key: SessionKey) => {
    const s = open.get(key)
    open.delete(key)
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
}

/** Close every Pi child (stdin EOF, then kill after 5 s). */
export async function closeAll(): Promise<void> {
  const all = [...[...open.values()].map((s) => s.pi), ...starting]
  open.clear()
  starting.clear()
  await Promise.all(all.map((pi) => pi.close()))
}

export function openCount(): number {
  return open.size + starting.size
}
