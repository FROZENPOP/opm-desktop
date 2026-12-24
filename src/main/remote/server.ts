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
import { createRateLimit, type FailureBlock } from './guards'
import type { PairingCodes, PairedPhone, RemoteStore } from './pairing'
import { parseRequest } from './requests'

export const AUTH_MS = 5000
/** Past this much unsent data a connection gets no more pushes until it drains (then a fresh snapshot). */
export const LAG_BYTES = 4 * 1024 * 1024
/** Past this much it is closed: a phone that doesn't read can't make main's memory grow. */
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
  /** Sends a push (JSON text); skipped while the phone is behind. Replies always go. */
  push(json: string): void
  readonly lagging: boolean
}

export interface ServerDeps {
  store: Pick<RemoteStore, 'findByToken' | 'addPhone' | 'touch'>
  codes: PairingCodes
  failures: FailureBlock
  computer(): RemoteComputer
  /** Asks the person at the computer; false when they chose Don't allow, nobody answered, or `signal` aborted. */
  askAllow(phone: string, signal: AbortSignal): Promise<boolean>
  handle(conn: Connection, req: RemoteRequest): Promise<unknown>
  /** A connection came, authenticated or went. */
  changed(): void
  /** A lagging connection drained: send it what it needs to catch up. */
  caughtUp(conn: Connection): void
  authMs?: number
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

const send = (ws: WebSocket, msg: RemoteMessage | string): void => {
  if (ws.readyState === ws.OPEN) ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg))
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
  let nextId = 1

  const http: Server = createServer((_req, res) => {
    res.writeHead(426, { Connection: 'close' }).end()
  })
  http.headersTimeout = 5000
  http.requestTimeout = 5000
  http.maxHeadersCount = 50
  const wss = new WebSocketServer({ noServer: true, maxPayload: REMOTE_LIMITS.messageBytes, perMessageDeflate: false, clientTracking: false })

  http.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => {})
    const address = req.socket.remoteAddress ?? ''
    // A browser always sends Origin; the phone app never does. No page on any site can reach the server.
    if (req.headers.origin !== undefined || req.headers['sec-websocket-origin'] !== undefined) return refuse(socket, 403, 'Forbidden')
    if (deps.failures.blocked(address)) return refuse(socket, 429, 'Too Many Requests')
    wss.handleUpgrade(req, socket, head, (ws) => accept(ws, address))
  })

  function accept(ws: WebSocket, address: string): void {
    ws.on('error', () => {})
    if (sockets.size >= REMOTE_LIMITS.connections) {
      ws.close(RemoteClose.tooMany, 'Too many connections')
      setTimeout(() => ws.terminate(), 1000).unref()
      return
    }
    sockets.add(ws)
    let conn: Conn | undefined
    let pairing: AbortController | undefined
    let first = true
    const fail = (): void => deps.failures.fail(address)
    const shut = (code: number, reason: string): void => {
      if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) ws.close(code, reason)
      setTimeout(() => ws.terminate(), 1000).unref()
    }
    const auth = setTimeout(() => {
      if (!conn && !pairing) {
        fail()
        ws.terminate()
      }
    }, authMs)
    auth.unref()
    const limit = createRateLimit(REMOTE_LIMITS.requestsPerSecond)

    ws.on('close', () => {
      clearTimeout(auth)
      pairing?.abort()
      sockets.delete(ws)
      if (conn) {
        conn.closed = true
        conns.delete(conn)
        deps.changed()
      }
    })

    ws.on('message', (data: RawData, isBinary: boolean) => {
      if (isBinary) return shut(1003, 'Text frames only')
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
              send(ws, { t: 'ok', id, data: data.data ?? {} })
              if (!c.closed) data.after()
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
      clearTimeout(auth)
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
          if (c.closed) return
          if (ws.bufferedAmount > DROP_BYTES) return ws.terminate()
          if (c.lagging) return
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
            return
          }
          send(ws, json)
        }
      }
      conns.add(c)
      deps.failures.succeed(address)
      void deps.store.touch(phone.id).catch(() => {})
      deps.changed()
      return c
    }

    async function authenticate(text: string): Promise<void> {
      const p = parseRequest(text)
      const req = p.ok ? p.req : undefined
      if (!req || (req.t !== 'hello' && req.t !== 'pair')) {
        fail()
        if (!p.ok && p.id) send(ws, { t: 'error', id: p.id, code: 'unauthorized', message: 'Pair this phone first.' })
        return shut(RemoteClose.unauthorized, 'Authenticate first')
      }
      const version = (protocol: number): RemoteErrorCode | undefined =>
        protocol < REMOTE_PROTOCOL ? 'update-phone' : protocol > REMOTE_PROTOCOL ? 'update-computer' : undefined
      const old = version(req.protocol)
      if (old) {
        clearTimeout(auth)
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
        conn = connected(phone)
        send(ws, { t: 'ok', id: req.id, data: { protocol: REMOTE_PROTOCOL, computer: deps.computer() } })
        return
      }
      if (!deps.codes.take(req.code)) {
        fail()
        send(ws, { t: 'error', id: req.id, code: 'code-expired', message: 'This code was used, is wrong or is too old. Show a new one on the computer.' })
        return shut(RemoteClose.unauthorized, 'Bad code')
      }
      clearTimeout(auth)
      pairing = new AbortController()
      const allowed = await deps.askAllow(req.phone, pairing.signal).catch(() => false)
      if (pairing.signal.aborted) return
      pairing = undefined
      if (!allowed) {
        send(ws, { t: 'error', id: req.id, code: 'denied', message: "The computer didn't allow this phone." })
        return shut(1000, 'Denied')
      }
      const { phone, token } = await deps.store.addPhone(req.phone)
      if (ws.readyState !== ws.OPEN) return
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
      const closed = new Promise<void>((resolve) => http.close(() => resolve()))
      http.closeAllConnections()
      await closed
    }
  }
}
