// Remote control on and off (ARCHITECTURE.md v13): where it listens, the power blocker, pairing and the phones.
// Electron objects come in through deps, so this is tested with fakes.
import type { RemoteHostState, RemoteInfo, RemotePairingCode, RemotePairRequest } from '../../shared/ipc'
import { REMOTE_PORT, REMOTE_PROTOCOL, RemoteClose, type PairingCode, type RemoteComputer } from '../../shared/remote'
import { listenAddress, peerAllowed, type Interfaces } from './address'
import { reasonOf } from './errors'
import { createFailureBlock } from './guards'
import { CODE_MS, createPairingCodes, type RemoteStore } from './pairing'
import { startServer, type Connection, type RemoteServer, type ServerDeps } from './server'

export const CHECK_MS = 10_000
/** How long a phone waits for Allow before it is told no. */
export const ALLOW_MS = CODE_MS

export interface ControlDeps {
  store: RemoteStore
  env: NodeJS.ProcessEnv
  isPackaged: boolean
  interfaces(): Interfaces
  computer(): RemoteComputer
  /** The request handler: src/main/remote/host.ts. */
  host: {
    start(): void
    stop(): void
    /** This phone was removed: what it asked for has no effect any more. */
    removed(phoneId: string): void
    handle: ServerDeps['handle']
    caughtUp(c: Connection): void
    sessionsChanged(): void
  }
  power: { start(): number; stop(id: number): void }
  window: {
    changed(info: RemoteInfo): void
    pairRequest(req: RemotePairRequest): void
    pairEnded(id: string): void
  }
  /** Writes the pairing QR text to a file, for development without the Settings screen (OPM_REMOTE_CODE_FILE). */
  writeCodeFile?(path: string, text: string): void
  /** Tests listen on a made-up address through a fake; the app uses the real server. */
  listen?: typeof startServer
  checkMs?: number
  now?: () => number
}

export interface RemoteControl {
  /** Reads the stored setting and turns on if it was on (or OPM_REMOTE=1 in an unpackaged build). */
  init(): Promise<void>
  info(): RemoteInfo
  setEnabled(on: boolean): Promise<RemoteInfo>
  pairingCode(): RemotePairingCode
  answerPair(id: string, allow: boolean): void
  removePhone(id: string): Promise<void>
  /** Checks the address again now (after sleep). */
  recheck(): Promise<void>
  /** On quit: every connection closed, nothing listening, the power blocker released. */
  shutdown(): Promise<void>
  /** A server is listening or the blocker is held. */
  busy(): boolean
  connections(): Connection[]
}

export function createRemoteControl(deps: ControlDeps): RemoteControl {
  const now = deps.now ?? Date.now
  const dev = !deps.isPackaged
  const codes = createPairingCodes(now)
  const failures = createFailureBlock(now)
  const port = dev && /^\d{1,5}$/.test(deps.env.OPM_REMOTE_PORT ?? '') ? Number(deps.env.OPM_REMOTE_PORT) : REMOTE_PORT
  let state: RemoteHostState = { status: 'off' }
  let server: RemoteServer | undefined
  let listeningOn: string | undefined
  let blocker: number | undefined
  let timer: NodeJS.Timeout | undefined
  let codeTimer: NodeJS.Timeout | undefined
  let enabled = false
  let shuttingDown = false
  // One change at a time: turning on, off and the address check never overlap.
  let queue = Promise.resolve()
  const serial = (fn: () => Promise<void>): Promise<void> => (queue = queue.then(fn, fn))
  const asks = new Map<string, (allow: boolean) => void>()
  let nextAsk = 1

  const info = (): RemoteInfo => {
    const live = new Set((server?.connections() ?? []).map((c) => c.phone.id))
    return {
      state,
      computerName: deps.computer().name,
      phones: deps.store.get().phones.map((p) => ({ id: p.id, name: p.name, pairedAt: p.pairedAt, lastConnected: p.lastConnected, connected: live.has(p.id) })),
      unsaved: deps.store.unsaved()
    }
  }
  const changed = (): void => deps.window.changed(info())
  deps.store.onUnsaved(changed)

  const serverDeps: ServerDeps = {
    store: deps.store,
    codes,
    failures,
    computer: deps.computer,
    peerAllowed: (address) => listeningOn !== undefined && peerAllowed(address, listeningOn),
    handle: (c, req) => deps.host.handle(c, req),
    caughtUp: (c) => deps.host.caughtUp(c),
    changed: () => {
      changed()
      deps.host.sessionsChanged()
    },
    askAllow(phone, signal) {
      if (dev && deps.env.OPM_REMOTE_ALLOW === '1') return Promise.resolve(true)
      const id = `p-${nextAsk++}`
      return new Promise<boolean>((resolve) => {
        const done = (allow: boolean): void => {
          if (!asks.delete(id)) return
          clearTimeout(t)
          signal.removeEventListener('abort', abort)
          deps.window.pairEnded(id)
          resolve(allow)
        }
        const abort = (): void => done(false)
        const t = setTimeout(() => done(false), ALLOW_MS)
        t.unref?.()
        asks.set(id, done)
        signal.addEventListener('abort', abort)
        deps.window.pairRequest({ id, phone })
      })
    }
  }

  async function listen(): Promise<void> {
    const addr = listenAddress(deps.env, deps.isPackaged, deps.interfaces())
    const host = addr.ok ? addr.host : undefined
    if (server && host === listeningOn) return
    if (server) {
      // The address moved or went away: the old one stops at once.
      await server.close(RemoteClose.off)
      server = undefined
      listeningOn = undefined
    }
    if (!host) {
      state = { status: 'no-tailscale' }
      return
    }
    try {
      listeningOn = host
      server = await (deps.listen ?? startServer)(host, port, serverDeps)
      state = { status: 'on', host, port: server.port }
      writeCode()
    } catch (e) {
      listeningOn = undefined
      state = (e as NodeJS.ErrnoException).code === 'EADDRINUSE' ? { status: 'port-in-use', port } : { status: 'failed', host, port, reason: reasonOf(e) }
    }
  }

  /** Development only: keeps a fresh pairing code in OPM_REMOTE_CODE_FILE. */
  function writeCode(): void {
    const file = dev ? deps.env.OPM_REMOTE_CODE_FILE : undefined
    if (!file || !deps.writeCodeFile || !server) return
    clearTimeout(codeTimer)
    deps.writeCodeFile(file, makeCode().qr)
    codeTimer = setTimeout(writeCode, CODE_MS / 2)
    codeTimer.unref?.()
  }

  function makeCode(): RemotePairingCode {
    if (!server || !listeningOn) throw new Error("Remote control isn't listening, so a phone can't pair now.")
    const code: PairingCode = { v: REMOTE_PROTOCOL, host: listeningOn, port: server.port, name: deps.computer().name, code: codes.make() }
    return { qr: JSON.stringify(code), expiresAt: now() + CODE_MS }
  }

  async function turnOn(): Promise<void> {
    if (enabled || shuttingDown) return
    enabled = true
    blocker = deps.power.start()
    deps.host.start()
    await listen()
    timer = setInterval(() => void serial(async () => (enabled ? (await listen(), changed()) : undefined)), deps.checkMs ?? CHECK_MS)
    timer.unref?.()
  }

  async function turnOff(code: number = RemoteClose.off): Promise<void> {
    clearInterval(timer)
    clearTimeout(codeTimer)
    timer = undefined
    for (const done of [...asks.values()]) done(false)
    codes.clear()
    // First, so a request still in progress has no effect while the connections close.
    if (enabled) deps.host.stop()
    enabled = false
    if (server) await server.close(code)
    server = undefined
    listeningOn = undefined
    if (blocker !== undefined) deps.power.stop(blocker)
    blocker = undefined
    state = { status: 'off' }
  }

  return {
    async init() {
      await deps.store.load()
      const forced = dev && deps.env.OPM_REMOTE === '1'
      if (deps.store.get().enabled || forced) await serial(turnOn)
      changed()
    },
    info,
    async setEnabled(on) {
      if (typeof on !== 'boolean') throw new Error('Remote control is turned on or off with true or false.')
      await serial(() => (on ? turnOn() : turnOff()))
      changed()
      await deps.store.setEnabled(on)
      return info()
    },
    pairingCode: makeCode,
    answerPair(id, allow) {
      if (typeof id !== 'string' || typeof allow !== 'boolean') throw new Error('A pairing answer needs an id and true or false.')
      asks.get(id)?.(allow)
    },
    async removePhone(id) {
      if (typeof id !== 'string') throw new Error('A phone id must be a string.')
      // Its connection goes first, so nothing it sends after this moment is handled.
      server?.drop(id, RemoteClose.removed)
      deps.host.removed(id)
      await deps.store.removePhone(id)
      changed()
    },
    recheck: () => serial(async () => (enabled ? (await listen(), changed()) : undefined)),
    async shutdown() {
      shuttingDown = true
      await serial(() => turnOff(RemoteClose.off))
      await deps.store.flush()
    },
    busy: () => server !== undefined || blocker !== undefined,
    connections: () => server?.connections() ?? []
  }
}
