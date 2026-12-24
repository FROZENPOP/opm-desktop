// Remote control inside the running app: Electron's objects, the window's IPC and the shared open path.
import { statSync, writeFileSync, renameSync } from 'node:fs'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { homedir, hostname, networkInterfaces } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { app, ipcMain, powerMonitor, powerSaveBlocker, type BrowserWindow } from 'electron'
import { Channels, type SessionKey } from '../../shared/ipc'
import type { RemoteComputer } from '../../shared/remote'
import { readProviders } from '../env'
import { claimAnswer, openKeys, openSession, refuseNetworkFolder, sessionHub, sessionPaths } from '../ipc'
import { listSessions } from '../sessions'
import { createRemoteControl, type RemoteControl } from './control'
import { RemoteHost } from './host'
import type { PiModel } from './ids'
import { createRemoteStore } from './pairing'

/** An existing local folder Pi can run in (the open path checks it again). */
function isFolder(p: string): boolean {
  try {
    if (!isAbsolute(p)) return false
    refuseNetworkFolder(p)
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

/** The computer's name as people know it: the host name without a .local or domain suffix. */
export function computerName(host: string = hostname()): string {
  return host.replace(/\.(local|lan|home)$/i, '').split('.')[0] || 'This computer'
}

async function fallbackModels(): Promise<PiModel[]> {
  return (await readProviders()).flatMap((p) => p.models.map((id) => ({ provider: p.name, id })))
}

/** Replaces the file in one step, so a crash mid-write never leaves half a JSON file. */
async function writeAtomic(path: string, data: string): Promise<void> {
  const tmp = `${path}.${process.pid}.tmp`
  await writeFile(tmp, data, { encoding: 'utf8', mode: 0o600 })
  await rename(tmp, path)
}

export function startRemoteControl(getWindow: () => BrowserWindow | null): RemoteControl {
  const toWindow = (channel: string, ...args: unknown[]): void => {
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send(channel, ...args)
  }
  const store = createRemoteStore({ file: join(app.getPath('userData'), 'opm-remote.json'), readFile: (p) => readFile(p, 'utf8'), writeFile: writeAtomic })
  const computer = (): RemoteComputer => ({
    id: store.get().computerId,
    name: computerName(),
    platform: process.platform === 'darwin' ? 'mac' : 'windows',
    app: app.getVersion()
  })
  // The host lists the connections the control's server holds; the control is made right after the host.
  const ref: { control?: RemoteControl } = {}
  const host = new RemoteHost({
    hub: sessionHub,
    get: (key) => openSession(key),
    keys: openKeys,
    open: (opts, onOpened) => {
      const paths = sessionPaths()
      if (!paths) return Promise.reject(new Error('OPM Desktop is starting.'))
      return paths.open(opts, onOpened)
    },
    close: (key) => sessionPaths()?.close(key) ?? Promise.resolve(),
    claimAnswer,
    listSessions,
    isFolder,
    fallbackModels,
    home: homedir(),
    connections: () => ref.control?.connections() ?? [],
    window: {
      opened: (info) => toWindow(Channels.remoteOpened, info),
      dialogSettled: (key: SessionKey, id: string) => toWindow(Channels.dialogSettled, key, id),
      model: (key: SessionKey, model: unknown) => toWindow(Channels.remoteModel, key, model)
    }
  })
  const c = (ref.control = createRemoteControl({
    store,
    env: process.env,
    isPackaged: app.isPackaged,
    interfaces: networkInterfaces,
    computer,
    host,
    power: { start: () => powerSaveBlocker.start('prevent-app-suspension'), stop: (id) => powerSaveBlocker.stop(id) },
    window: {
      changed: (info) => toWindow(Channels.remoteChanged, info),
      pairRequest: (req) => toWindow(Channels.remotePairRequest, req),
      pairEnded: (id) => toWindow(Channels.remotePairEnded, id)
    },
    writeCodeFile: (path, text) => {
      writeFileSync(`${path}.tmp`, text, 'utf8')
      renameSync(`${path}.tmp`, path)
    }
  }))
  ipcMain.handle(Channels.getRemote, () => c.info())
  ipcMain.handle(Channels.setRemote, (_e, on: unknown) => c.setEnabled(on as boolean))
  ipcMain.handle(Channels.remotePairingCode, () => c.pairingCode())
  ipcMain.handle(Channels.answerRemotePair, (_e, id: unknown, allow: unknown) => c.answerPair(id as string, allow as boolean))
  ipcMain.handle(Channels.removeRemotePhone, (_e, id: unknown) => c.removePhone(id as string))
  // After sleep the address may have changed (or Tailscale come back): check at once, not in up to 10 s.
  powerMonitor.on('resume', () => void c.recheck())
  return c
}
