// A small Node client that speaks the phone's side of the protocol, for tests and for trying the server by hand.
import WebSocket from 'ws'
import type { RemoteMessage, RemotePush, RemoteReply, RemoteRequests, RemoteRequestType } from '../../shared/remote'

export class RemoteClient {
  readonly pushes: RemotePush[] = []
  readonly closed: Promise<{ code: number; reason: string }>
  private next = 1
  private waiting = new Map<string, (r: RemoteReply) => void>()
  private watchers = new Set<() => void>()

  private constructor(readonly ws: WebSocket) {
    ws.on('message', (data) => {
      const msg = JSON.parse(String(data)) as RemoteMessage
      if (msg.t === 'ok' || msg.t === 'error') {
        this.waiting.get(msg.id)?.(msg)
        this.waiting.delete(msg.id)
      } else {
        this.pushes.push(msg)
      }
      for (const w of this.watchers) w()
    })
    this.closed = new Promise((resolve) => ws.on('close', (code, reason) => resolve({ code, reason: String(reason) })))
    ws.on('error', () => {})
  }

  static connect(url: string, headers: Record<string, string> = {}): Promise<RemoteClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, { headers, perMessageDeflate: false })
      const client = new RemoteClient(ws)
      ws.once('open', () => resolve(client))
      ws.once('error', reject)
      ws.once('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)))
    })
  }

  /** Sends a request and resolves with its reply, ok or error. */
  request<K extends RemoteRequestType>(t: K, fields: RemoteRequests[K]['in'] | Record<string, unknown> = {}): Promise<RemoteReply> {
    const id = `r${this.next++}`
    return new Promise((resolve) => {
      this.waiting.set(id, resolve)
      this.ws.send(JSON.stringify({ ...fields, t, id }))
    })
  }

  sendRaw(text: string | Buffer): void {
    this.ws.send(text)
  }

  /** The first push (from `from` on) that matches, waiting up to `ms`. */
  waitFor<P extends RemotePush>(match: (p: RemotePush) => p is P, ms?: number, from?: number): Promise<P>
  waitFor(match: (p: RemotePush) => boolean, ms?: number, from?: number): Promise<RemotePush>
  waitFor(match: (p: RemotePush) => boolean, ms = 5000, from = 0): Promise<RemotePush> {
    return new Promise((resolve, reject) => {
      const check = (): boolean => {
        const hit = this.pushes.slice(from).find(match)
        if (!hit) return false
        this.watchers.delete(check)
        clearTimeout(timer)
        resolve(hit)
        return true
      }
      const timer = setTimeout(() => {
        this.watchers.delete(check)
        reject(new Error(`No matching push within ${ms} ms. Got: ${JSON.stringify(this.pushes.slice(from)).slice(-2000)}`))
      }, ms)
      if (!check()) this.watchers.add(check)
    })
  }

  close(): void {
    this.ws.close()
  }
}
