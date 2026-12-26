// The WebSocket server the phone connects to (ARCHITECTURE.md v13, Connection and pairing). It authenticates, limits
// and parses; what a request does is the host's business (`handle`).
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type RawData, type WebSocket } from 'ws'
import {
  REMOTE_LIMITS,
  REMOTE_PROTOCOL,
  RemoteClose,
  type RemoteComputer,
  type RemoteErrorCode,
  type RemoteMessage,
  type RemoteRequest
} from '../../shared/remote'
import { wholeJson } from '../text'
import { reasonOf } from './errors'
import { createRateLimit, type FailureBlock } from './guards'
import { cleanName, type PairingCodes, type PairedPhone, type RemoteStore } from './pairing'
import { parseRequest } from './requests'

export const AUTH_MS = 5000
/** Before it authenticates, a connection is read this far and no further. */
export const FIRST_BYTES = 8 * 1024
/** Connections that haven't authenticated: in all, and from one address. They have no part of the phones' four. */
export const PENDING = 16
export const PENDING_PER_ADDRESS = 4
/** A connection nothing was heard from since the last ping is dead, and is dropped at the next. */
export const PING_MS = 30_000
/** Past this much unsent data a connection gets no more pushes until it drains (then a fresh snapshot). */
export const LAG_BYTES = 4 * 1024 * 1024
/** Past this much it is closed, replies included: a phone that doesn't read can't make main's memory grow. */
export const DROP_BYTES = 48 * 1024 * 1024

/** An error the phone sees: a code and a sentence it shows as it is. */
export class RemoteError extends Error {
  constructor(
    readonly code: RemoteErrorCode,
    message: string
  ) {
    super(message)
  }
}

/** A reply with work to do right after it is sent (a watch's snapshot comes after its reply). */
export class ThenReply {
  constructor(
    readonly data: unknown,
    readonly after: () => void
  ) {}
}

export interface Connection {
  readonly id: number
  readonly phone: PairedPhone
  /** The session this connection watches. */
  watching?: string
  /** It asked for `sessions`, so it gets the list whenever it changes. */
  wantsSessions: boolean
  /** Sends a push (JSON text). False when it was skipped because the phone is behind; caughtUp follows later. */
  push(json: string): boolean
  readonly lagging: boolean
}

export interface ServerDeps {
  store: Pick<RemoteStore, 'get' | 'findByToken' | 'addPhone' | 'touch'>
  codes: PairingCodes
  failures: FailureBlock
  computer(): RemoteComputer
  /** Whether a device at this address may connect at all. */
  peerAllowed(address: string): boolean
  /** Asks the person at the computer; false when they chose Don't allow, nobody answered, or `signal` aborted. */
  askAllow(phone: string, signal: AbortSignal): Promise<boolean>
  handle(conn: Connection, req: RemoteRequest): Promise<unknown>
  /** A connection came, authenticated or went. */
  changed(): void
  /** A lagging connection drained: send it what it needs to catch up. */
  caughtUp(conn: Connection): void
  authMs?: number
  pingMs?: number
}

/** A TCP connection that hasn't authenticated. */
interface Pending {
  address: string
  bytes: number
  /** Set once it is a WebSocket: counts a failure and closes it. */
  refuse?: () => void
  timer: NodeJS.Timeout
}

interface Conn extends Connection {
  ws: WebSocket
  address: string
  closed: boolean
  phone: PairedPhone
  lagging: boolean
}

export interface RemoteServer {
  readonly port: number
  connections(): Connection[]
  /** Closes this phone's connections at once (Remove). */
  drop(phoneId: string, code: number): void
  close(code?: number): Promise<void>
}

/** The one way anything is sent, so what a phone leaves unread is bounded whatever it asked for. */
const send = (ws: WebSocket, msg: RemoteMessage | string): boolean => {
  if (ws.readyState !== ws.OPEN) return false
  const json = wholeJson(typeof msg === 'string' ? msg : JSON.stringify(msg))
  const unread = ws.bufferedAmount
  if (unread > 0 && unread + Buffer.byteLength(json) > DROP_BYTES) {
    ws.terminate()
    return false
  }
  ws.send(json)
  return true
}

function refuse(socket: Duplex, status: number, text: string): void {
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
  socket.destroy()
}

/** Listens on `host:port` (port 0 picks one, for tests). Rejects with the listen error, e.g. EADDRINUSE. */
export async function startServer(host: string, port: number, deps: ServerDeps): Promise<RemoteServer> {
  const authMs = deps.authMs ?? AUTH_MS
  const conns = new Set<Conn>()
  const sockets = new Set<WebSocket>()
  const pending = new Map<Duplex, Pending>()
  let closing = false
  let nextId = 1

  const http: Server = createServer({ maxHeaderSize: FIRST_BYTES }, (_req, res) => {
    res.writeHead(426, { Connection: 'close' }).end()
  })
  http.headersTimeout = 5000
  http.requestTimeout = 5000
  http.maxHeadersCount = 50
  const wss = new WebSocketServer({ noServer: true, maxPayload: REMOTE_LIMITS.messageBytes, perMessageDeflate: false, clientTracking: false })

  http.on('connection', (socket) => {
    const address = socket.remoteAddress ?? ''
    const same = [...pending.values()].filter((p) => p.address === address).length
    if (closing || !deps.peerAllowed(address) || deps.failures.blocked(address) || pending.size >= PENDING || same >= PENDING_PER_ADDRESS) {
      socket.destroy()
      return
    }
    const p: Pending = { address, bytes: 0, timer: setTimeout(() => (p.refuse ? p.refuse() : socket.destroy()), authMs) }
    p.timer.unref()
    pending.set(socket, p)
    socket.once('close', () => {
      clearTimeout(p.timer)
      pending.delete(socket)
    })
  })

  http.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => {})
    const p = pending.get(socket)
    if (!p) return socket.destroy()
    // A browser always sends Origin; the phone app never does. No page on any site can reach the server.
    if (req.headers.origin !== undefined || req.headers['sec-websocket-origin'] !== undefined) return refuse(socket, 403, 'Forbidden')
    // Blocked since it connected; from then on it is refused above.
    if (deps.failures.blocked(p.address)) return refuse(socket, 429, 'Too Many Requests')
    // Counted here, before the WebSocket sees the bytes: it would hold a frame of up to 20 MB for us.
    const count = (chunk: Buffer): void => {
      p.bytes += chunk.length
      if (p.bytes > FIRST_BYTES) p.refuse?.()
    }
    socket.on('data', count)
    wss.handleUpgrade(req, socket, head, (ws) =>
      accept(ws, socket, p, () => {
        clearTimeout(p.timer)
        socket.off('data', count)
        pending.delete(socket)
      })
    )
  })

  function accept(ws: WebSocket, socket: Duplex, p: Pending, authenticated: () => void): void {
    const address = p.address
    ws.on('error', () => {})
    sockets.add(ws)
    let conn: Conn | undefined
    let pairing: AbortController | undefined
    let first = true
    // One failure at most, whichever way it ends; none when it did nothing wrong (`excused`).
    let judged = false
    const fail = (): void => {
      if (!judged) deps.failures.fail(address)
      judged = true
    }
    const excused = (): void => void (judged = true)
    const shut = (code: number, reason: string): void => {
      if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) ws.close(code, reason)
      setTimeout(() => ws.terminate(), 1000).unref()
    }
    p.refuse = () => {
      fail()
      ws.terminate()
    }

    let heard = true
    let unread = 0
    const beat = setInterval(() => {
      const now = ws.bufferedAmount
      // A slow phone that is still reading is alive: its pong waits behind what it reads.
      if (!heard && now >= unread) return ws.terminate()
      heard = false
      unread = now
      if (ws.readyState === ws.OPEN) ws.ping()
    }, deps.pingMs ?? PING_MS)
    beat.unref()
    ws.on('pong', () => (heard = true))
    ws.on('ping', () => (heard = true))
    // A message counts only once it is whole, and the phone's pong waits behind it: six photos take minutes on a slow
    // line. Listened to from the sign-in on, so nobody else keeps a connection by sending a byte now and then. A paired
    // phone may, as it may by answering pings: it has one of the four connections and at most one message in memory.
    const arrived = (): void => void (heard = true)
    const limit = createRateLimit(REMOTE_LIMITS.requestsPerSecond)

    ws.on('close', () => {
      clearInterval(beat)
      socket.off('data', arrived)
      pairing?.abort()
      sockets.delete(ws)
      if (!conn && !closing) fail()
      if (conn) {
        conn.closed = true
        conns.delete(conn)
        deps.changed()
      }
    })

    ws.on('message', (data: RawData, isBinary: boolean) => {
      heard = true
      if (closing || ws.readyState !== ws.OPEN) return
      if (isBinary) {
        if (!conn) fail()
        return shut(1003, 'Text frames only')
      }
      const text = Array.isArray(data) ? Buffer.concat(data).toString('utf8') : Buffer.from(data as ArrayBuffer).toString('utf8')
      if (first) {
        first = false
        void authenticate(text).catch(() => shut(1011, 'Internal error'))
        return
      }
      if (!conn) {
        // Still waiting for Allow: nothing else is handled meanwhile.
        const p = parseRequest(text)
        if (p.ok || p.id) send(ws, { t: 'error', id: p.ok ? p.req.id : p.id!, code: 'invalid', message: 'Not paired yet.' })
        return
      }
      if (conn.closed) return
      if (!limit()) {
        const p = parseRequest(text)
        const id = p.ok ? p.req.id : p.id
        if (id) send(ws, { t: 'error', id, code: 'too-many', message: 'Too many requests. Slow down.' })
        return
      }
      const c = conn
      const p = parseRequest(text)
      if (!p.ok) {
        if (p.id === undefined) return shut(1008, 'Malformed request')
        return send(ws, { t: 'error', id: p.id, code: 'invalid', message: p.message })
      }
      if (p.req.t === 'hello' || p.req.t === 'pair') return send(ws, { t: 'error', id: p.req.id, code: 'invalid', message: 'Already connected.' })
      const id = p.req.id
      deps
        .handle(c, p.req)
        .then(
          (data) => {
            if (data instanceof ThenReply) {
              if (send(ws, { t: 'ok', id, data: data.data ?? {} }) && !c.closed) data.after()
            } else {
              send(ws, { t: 'ok', id, data: data ?? {} })
            }
          },
          (e: unknown) =>
            send(ws, e instanceof RemoteError ? { t: 'error', id, code: e.code, message: e.message } : { t: 'error', id, code: 'failed', message: 'Something went wrong on the computer.' })
        )
        .catch(() => {})
    })

    function connected(phone: PairedPhone): Conn {
      authenticated()
      socket.on('data', arrived)
      const c: Conn = {
        id: nextId++,
        ws,
        address,
        phone,
        closed: false,
        watching: undefined,
        wantsSessions: false,
        lagging: false,
        push(json) {
          if (c.closed || c.lagging) return false
          if (ws.bufferedAmount > LAG_BYTES) {
            c.lagging = true
            const poll = setInterval(() => {
              if (c.closed) return clearInterval(poll)
              if (ws.bufferedAmount > LAG_BYTES / 4) return
              clearInterval(poll)
              c.lagging = false
              deps.caughtUp(c)
            }, 200)
            poll.unref()
            return false
          }
          return send(ws, json)
        }
      }
      conns.add(c)
      deps.failures.succeed(address)
      void deps.store.touch(phone.id).catch(() => {})
      deps.changed()
      return c
    }

    /** The phones' connections are all taken: this one is told so and closed. */
    function full(): boolean {
      if (conns.size < REMOTE_LIMITS.connections) return false
      shut(RemoteClose.tooMany, 'Too many connections')
      return true
    }

    async function authenticate(text: string): Promise<void> {
      const parsed = parseRequest(text)
      const req = parsed.ok ? parsed.req : undefined
      if (!req || (req.t !== 'hello' && req.t !== 'pair')) {
        fail()
        if (!parsed.ok && parsed.id) send(ws, { t: 'error', id: parsed.id, code: 'unauthorized', message: 'Pair this phone first.' })
        return shut(RemoteClose.unauthorized, 'Authenticate first')
      }
      const version = (protocol: number): RemoteErrorCode | undefined =>
        protocol < REMOTE_PROTOCOL ? 'update-phone' : protocol > REMOTE_PROTOCOL ? 'update-computer' : undefined
      const old = version(req.protocol)
      if (old) {
        excused()
        send(ws, {
          t: 'error',
          id: req.id,
          code: old,
          message: old === 'update-phone' ? 'Update OPM Remote on the phone to connect to this computer.' : 'Update OPM Desktop on the computer to connect from this phone.'
        })
        return shut(1000, 'Protocol mismatch')
      }
      if (req.t === 'hello') {
        const phone = deps.store.findByToken(req.token)
        if (!phone) {
          fail()
          send(ws, { t: 'error', id: req.id, code: 'unauthorized', message: 'This phone is no longer paired. Pair it again.' })
          return shut(RemoteClose.unauthorized, 'Unknown token')
        }
        excused()
        if (full()) return
        conn = connected(phone)
        send(ws, { t: 'ok', id: req.id, data: { protocol: REMOTE_PROTOCOL, computer: deps.computer() } })
        return
      }
      if (!deps.codes.take(req.code)) {
        fail()
        send(ws, { t: 'error', id: req.id, code: 'code-expired', message: 'This code was used, is wrong or is too old. Show a new one on the computer.' })
        return shut(RemoteClose.unauthorized, 'Bad code')
      }
      excused()
      clearTimeout(p.timer)
      if (full()) return
      pairing = new AbortController()
      const name = cleanName(req.phone) ?? 'iPhone'
      const allowed = await deps.askAllow(name, pairing.signal).catch(() => false)
      if (pairing.signal.aborted) return
      pairing = undefined
      if (!allowed) {
        send(ws, { t: 'error', id: req.id, code: 'denied', message: "The computer didn't allow this phone." })
        return shut(1000, 'Denied')
      }
      if (full()) return
      let added: { phone: PairedPhone; token: string }
      try {
        added = await deps.store.addPhone(name)
      } catch (e) {
        send(ws, { t: 'error', id: req.id, code: 'failed', message: `The computer couldn't save the pairing: ${reasonOf(e)}.` })
        return shut(1011, 'Not saved')
      }
      const { phone, token } = added
      if (closing || ws.readyState !== ws.OPEN) return
      if (!deps.store.get().phones.some((x) => x.id === phone.id)) {
        // Removed while it was being saved: there was no connection to drop yet.
        send(ws, { t: 'error', id: req.id, code: 'denied', message: 'This phone was removed on the computer.' })
        return shut(RemoteClose.removed, 'Removed')
      }
      if (full()) return
      conn = connected(phone)
      send(ws, { t: 'ok', id: req.id, data: { token, protocol: REMOTE_PROTOCOL, computer: deps.computer() } })
    }
  }

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject)
    http.listen({ host, port, exclusive: true }, () => {
      http.off('error', reject)
      resolve()
    })
  })
  http.on('error', () => {})
  const addr = http.address()
  const actual = typeof addr === 'object' && addr ? addr.port : port

  return {
    port: actual,
    connections: () => [...conns],
    drop(phoneId, code) {
      for (const c of conns) {
        if (c.phone.id !== phoneId) continue
        c.closed = true
        conns.delete(c)
        c.ws.close(code, 'Removed')
        setTimeout(() => c.ws.terminate(), 1000).unref()
      }
      deps.changed()
    },
    async close(code = RemoteClose.off) {
      closing = true
      const closed = new Promise<void>((resolve) => http.close(() => resolve())) // nothing new from here on
      for (const c of conns) c.closed = true
      conns.clear()
      const all = [...sockets]
      for (const ws of all) ws.close(code, 'Remote control is off')
      // Close frames first, so the phone can tell "off" from a lost connection; then nothing is left open.
      await Promise.race([
        Promise.all(all.map((ws) => new Promise<void>((resolve) => (ws.readyState === ws.CLOSED ? resolve() : ws.once('close', () => resolve()))))),
        new Promise<void>((resolve) => setTimeout(resolve, 500).unref())
      ])
      for (const ws of all) ws.terminate()
      sockets.clear()
      http.closeAllConnections()
      await closed
    }
  }
}
