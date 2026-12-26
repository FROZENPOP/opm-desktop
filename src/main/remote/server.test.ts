import { createConnection, createServer, type AddressInfo, type Server, type Socket } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { REMOTE_LIMITS, RemoteClose, type RemoteRequest } from '../../shared/remote'
import { RemoteClient } from './client'
import { createFailureBlock } from './guards'
import { createPairingCodes, createRemoteStore, type PairingCodes, type RemoteStore } from './pairing'
import { DROP_BYTES, LAG_BYTES, PENDING_PER_ADDRESS, RemoteError, startServer, type Connection, type RemoteServer, type ServerDeps } from './server'

const computer = { id: 'c-1', name: 'Test Mac', platform: 'mac' as const, app: '0.0.0' }
const servers: RemoteServer[] = []
const clients: RemoteClient[] = []
const lines: Server[] = []
afterEach(async () => {
  for (const c of clients.splice(0)) c.ws.terminate()
  for (const l of lines.splice(0)) l.close()
  for (const s of servers.splice(0)) await s.close()
})

interface Harness {
  server: RemoteServer
  url: string
  store: RemoteStore
  codes: PairingCodes
  clock: { get(): number; add(ms: number): void }
  connect(headers?: Record<string, string>): Promise<RemoteClient>
  paired(): Promise<{ client: RemoteClient; token: string }>
  handled: RemoteRequest[]
  deps: ServerDeps
}

async function setup(over: Partial<ServerDeps> = {}): Promise<Harness> {
  const files = new Map<string, string>()
  const store = createRemoteStore({ file: 'f', readFile: async () => files.get('f') ?? '', writeFile: async (_p, d) => void files.set('f', d) })
  await store.load()
  let now = 1_000_000
  const clock = { get: () => now, add: (ms: number) => void (now += ms) }
  const codes = createPairingCodes(clock.get)
  const handled: RemoteRequest[] = []
  const deps: ServerDeps = {
    store,
    codes,
    failures: createFailureBlock(clock.get),
    computer: () => computer,
    peerAllowed: () => true,
    askAllow: async () => true,
    handle: async (_c, req) => {
      handled.push(req)
      if (req.t === 'stop') throw new RemoteError('not-found', 'No such session.')
      if (req.t === 'models') throw new Error('/Users/someone/secret stack')
      return { echo: req.t }
    },
    changed: () => {},
    caughtUp: () => {},
    ...over
  }
  const server = await startServer('127.0.0.1', 0, deps)
  servers.push(server)
  const url = `ws://127.0.0.1:${server.port}`
  const connect = async (headers?: Record<string, string>): Promise<RemoteClient> => {
    const c = await RemoteClient.connect(url, headers)
    clients.push(c)
    return c
  }
  /** A paired, connected phone. */
  const paired = async (): Promise<{ client: RemoteClient; token: string }> => {
    const client = await connect()
    const r = await client.request('pair', { protocol: 1, app: '1.0', code: codes.make(), phone: 'Test iPhone' })
    if (r.t !== 'ok') throw new Error(JSON.stringify(r))
    return { client, token: (r.data as { token: string }).token }
  }
  return { server, url, store, codes, clock, connect, paired, handled, deps }
}

describe('pairing over the connection', () => {
  it('pairs with a good code only after Allow, then the token says hello on a new connection', async () => {
    const ask = vi.fn(async () => true)
    const t = await setup({ askAllow: ask })
    const { client, token } = await t.paired()
    expect(ask).toHaveBeenCalledWith('Test iPhone', expect.any(AbortSignal))
    expect(t.store.get().phones).toHaveLength(1)
    client.close()
    const again = await t.connect()
    const r = await again.request('hello', { protocol: 1, app: '1.0', token })
    expect(r).toEqual({ t: 'ok', id: expect.any(String), data: { protocol: 1, computer } })
    expect(await again.request('sessions')).toMatchObject({ t: 'ok', data: { echo: 'sessions' } })
  })

  it("pairs nothing without Allow: Don't allow and no answer are both denied", async () => {
    const t = await setup({ askAllow: async () => false })
    const c = await t.connect()
    const r = await c.request('pair', { protocol: 1, app: '1.0', code: t.codes.make(), phone: 'P' })
    expect(r).toMatchObject({ t: 'error', code: 'denied' })
    expect(t.store.get().phones).toEqual([])
  })

  it('refuses a wrong, used or old code and closes the connection', async () => {
    const t = await setup()
    const code = t.codes.make()
    const wrong = await t.connect()
    expect(await wrong.request('pair', { protocol: 1, app: '1', code: 'x'.repeat(43), phone: 'P' })).toMatchObject({ t: 'error', code: 'code-expired' })
    expect((await wrong.closed).code).toBe(RemoteClose.unauthorized)
    await t.paired() // spends a fresh code
    const used = await t.connect()
    expect(await used.request('pair', { protocol: 1, app: '1', code, phone: 'P' })).toMatchObject({ t: 'error', code: 'code-expired' })
    const old = t.codes.make()
    t.clock.add(2 * 60_000 + 1)
    const late = await t.connect()
    expect(await late.request('pair', { protocol: 1, app: '1', code: old, phone: 'P' })).toMatchObject({ t: 'error', code: 'code-expired' })
    expect(t.store.get().phones).toHaveLength(1)
  })

  it('refuses an unknown token and closes with 4001', async () => {
    const t = await setup()
    const c = await t.connect()
    expect(await c.request('hello', { protocol: 1, app: '1', token: 'nope' })).toMatchObject({ t: 'error', code: 'unauthorized' })
    expect((await c.closed).code).toBe(RemoteClose.unauthorized)
  })

  it('says which app to update when the protocols differ', async () => {
    const t = await setup()
    const { token } = await t.paired()
    const a = await t.connect()
    expect(await a.request('hello', { protocol: 0, app: '1', token })).toMatchObject({ t: 'error', code: 'update-phone' })
    const b = await t.connect()
    expect(await b.request('hello', { protocol: 2, app: '1', token })).toMatchObject({ t: 'error', code: 'update-computer' })
  })

  it('Remove closes the live connection at once with 4002 and the token never works again', async () => {
    const t = await setup()
    const { client, token } = await t.paired()
    const phone = t.store.get().phones[0]
    t.server.drop(phone.id, RemoteClose.removed)
    await t.store.removePhone(phone.id)
    expect((await client.closed).code).toBe(RemoteClose.removed)
    const again = await t.connect()
    expect(await again.request('hello', { protocol: 1, app: '1', token })).toMatchObject({ t: 'error', code: 'unauthorized' })
  })

  it('handles nothing else while it waits for Allow', async () => {
    let allow: (v: boolean) => void = () => {}
    const t = await setup({ askAllow: () => new Promise((r) => (allow = r)) })
    const c = await t.connect()
    const pairing = c.request('pair', { protocol: 1, app: '1', code: t.codes.make(), phone: 'P' })
    await vi.waitFor(() => expect(allow).not.toBe(undefined))
    expect(await c.request('sessions')).toMatchObject({ t: 'error', code: 'invalid' })
    expect(t.handled).toEqual([])
    allow(true)
    expect(await pairing).toMatchObject({ t: 'ok' })
  })

  it('stops asking when the phone goes away before Allow', async () => {
    let signal: AbortSignal | undefined
    const t = await setup({ askAllow: (_p, s) => ((signal = s), new Promise(() => {})) })
    const c = await t.connect()
    void c.request('pair', { protocol: 1, app: '1', code: t.codes.make(), phone: 'P' })
    await vi.waitFor(() => expect(signal).toBeDefined())
    c.ws.terminate()
    await vi.waitFor(() => expect(signal!.aborted).toBe(true))
  })
})

describe('half a character, from Pi or a file', () => {
  it('never leaves for the phone: in a list, a message, an approval, a reply and an error', async () => {
    const half = 'x\ud83d'
    const t = await setup({
      handle: async (_c, req) => {
        if (req.t === 'stop') throw new RemoteError('failed', half)
        return { title: half, whole: '😀 \\ud83d' }
      }
    })
    const { client } = await t.paired()
    const raw: string[] = []
    client.ws.on('message', (d) => raw.push(String(d)))
    const c = t.server.connections()[0]
    const row = { id: 's', title: half, folder: 'f', updatedAt: 1, open: true, status: 'idle' as const, waiting: 0 }
    const update = { t: 'update' as const, session: 's', epoch: 'e', seq: 1 }
    c.push(JSON.stringify({ t: 'sessions', sessions: [row] }))
    c.push(JSON.stringify({ ...update, ops: [{ op: 'put', item: { id: 'i', kind: 'text', markdown: half } }] }))
    c.push(JSON.stringify({ ...update, ops: [{ op: 'dialog', dialog: { id: 'd', kind: 'select', title: half } }] }))
    expect(await client.request('sessions')).toMatchObject({ t: 'ok', data: { title: 'x\ufffd', whole: '😀 \\ud83d' } })
    expect(await client.request('stop', { session: 's' })).toMatchObject({ t: 'error', message: 'x\ufffd' })
    expect(raw).toHaveLength(5)
    for (const text of raw) {
      expect(text).toContain('x\ufffd')
      expect(text.replaceAll('\\\\', '')).not.toMatch(/\\ud[89a-f]/)
    }
  })
})

describe('connections', () => {
  it('refuses an upgrade with an Origin header (a browser page)', async () => {
    const t = await setup()
    await expect(t.connect({ Origin: 'https://evil.example' })).rejects.toThrow('HTTP 403')
    await expect(t.connect({ Origin: 'null' })).rejects.toThrow('HTTP 403')
  })

  it('answers plain HTTP with nothing', async () => {
    const t = await setup()
    const r = await fetch(t.url.replace('ws:', 'http:'))
    expect(r.status).toBe(426)
  })

  it('drops a connection that does not authenticate within 5 s', async () => {
    const t = await setup({ authMs: 150 })
    const c = await t.connect()
    const started = Date.now()
    const { code } = await c.closed
    expect(code).toBe(1006) // terminated, no close frame
    expect(Date.now() - started).toBeGreaterThanOrEqual(100)
  })

  it('closes with 4001 when the first message is anything but hello or pair', async () => {
    const t = await setup()
    const c = await t.connect()
    const r = await Promise.race([c.request('sessions'), c.closed.then(() => undefined)])
    expect(r === undefined || r.t === 'error').toBe(true)
    expect((await c.closed).code).toBe(RemoteClose.unauthorized)
    expect(t.handled).toEqual([])
  })

  it('blocks an address for a minute after five failures', async () => {
    const t = await setup()
    for (let i = 0; i < 5; i++) {
      const c = await t.connect()
      await c.request('hello', { protocol: 1, app: '1', token: `bad${i}` })
      await c.closed
    }
    await expect(t.connect()).rejects.toThrow(/ECONNRESET|socket hang up/)
    t.clock.add(59_000)
    await expect(t.connect()).rejects.toThrow(/ECONNRESET|socket hang up/)
    t.clock.add(1_001)
    const ok = await t.connect()
    expect(ok.ws.readyState).toBe(WebSocket.OPEN)
  })

  it('takes at most 4 connections; the 5th is closed with 4004', async () => {
    const t = await setup()
    let token: string | undefined
    for (let i = 0; i < REMOTE_LIMITS.connections; i++) ({ token } = await t.paired())
    const fifth = await t.connect()
    void fifth.request('hello', { protocol: 1, app: '1.0', token: token! })
    expect((await fifth.closed).code).toBe(RemoteClose.tooMany)
  })

  it('takes at most 30 requests a second from a connection', async () => {
    const t = await setup()
    const { client } = await t.paired()
    const replies = await Promise.all(Array.from({ length: 40 }, () => client.request('folders')))
    expect(replies.filter((r) => r.t === 'ok')).toHaveLength(REMOTE_LIMITS.requestsPerSecond)
    expect(replies.filter((r) => r.t === 'error' && r.code === 'too-many')).toHaveLength(10)
  })

  it('closes on a message over 20 MB', async () => {
    const t = await setup()
    const { client } = await t.paired()
    client.sendRaw(JSON.stringify({ t: 'send', id: 'x', session: 's', mode: 'prompt', text: 'a'.repeat(REMOTE_LIMITS.messageBytes) }))
    expect((await client.closed).code).toBe(1009)
  })

  it('closes on a binary frame', async () => {
    const t = await setup()
    const { client } = await t.paired()
    client.sendRaw(Buffer.from('{"t":"sessions","id":"1"}'))
    expect((await client.closed).code).toBe(1003)
  })

  it('sends errors as a code and a sentence, never a stack or path', async () => {
    const t = await setup()
    const { client } = await t.paired()
    expect(await client.request('stop', { session: 's' })).toMatchObject({ t: 'error', code: 'not-found', message: 'No such session.' })
    const r = await client.request('models')
    expect(r).toMatchObject({ t: 'error', code: 'failed', message: 'Something went wrong on the computer.' })
  })
})

describe('malformed input of every request type', () => {
  const junk: unknown[] = [null, 0, -1, 1.5, true, '', 'x'.repeat(300), [], {}, { a: 1 }, ['x']]
  const fields: Record<string, string[]> = {
    hello: ['protocol', 'app', 'token'],
    pair: ['protocol', 'app', 'code', 'phone'],
    start: ['folder', 'model'],
    watch: ['session', 'epoch', 'after'],
    history: ['session', 'before'],
    send: ['session', 'text', 'images', 'mode'],
    stop: ['session'],
    setModel: ['session', 'model'],
    answer: ['session', 'dialog', 'answer'],
    changes: ['session'],
    image: ['session', 'image']
  }
  const good: Record<string, Record<string, unknown>> = {
    hello: { protocol: 1, app: '1', token: 't' },
    pair: { protocol: 1, app: '1', code: 'c', phone: 'p' },
    start: { folder: 'f-1', model: 'm-1' },
    watch: { session: 's-1', epoch: 'e', after: 3 },
    history: { session: 's-1', before: 'i-1' },
    send: { session: 's-1', text: 'hi', mode: 'prompt' },
    stop: { session: 's-1' },
    setModel: { session: 's-1', model: 'm-1' },
    answer: { session: 's-1', dialog: 'd-1', answer: { value: 'v' } },
    changes: { session: 's-1' },
    image: { session: 's-1', image: 'img-1' }
  }

  it('gets an invalid reply or a close, never a crash, and the handler never sees it', async () => {
    const t = await setup()
    const { client } = await t.paired()
    const frames: string[] = ['not json', '[]', 'null', '"str"', '{}', '{"t":"sessions"}', '{"t":"sessions","id":5}', `{"t":"sessions","id":"${'i'.repeat(200)}"}`, '{"t":"nope","id":"1"}']
    for (const [type, names] of Object.entries(fields)) {
      for (const name of names) {
        for (const value of junk) {
          // `epoch`/`model` are optional, and an absent `after`/`images`: only values of the wrong kind are bad.
          const msg = { ...good[type], [name]: value, t: type, id: `${type}-${name}-${frames.length}` }
          frames.push(JSON.stringify(msg))
        }
        const missing: Record<string, unknown> = { ...good[type], t: type, id: `${type}-no-${name}` }
        delete missing[name]
        frames.push(JSON.stringify(missing))
      }
    }
    frames.push(JSON.stringify({ t: 'send', id: 'big', session: 's', mode: 'prompt', text: 'a'.repeat(REMOTE_LIMITS.text + 1) }))
    const img = (data: string, mimeType = 'image/png'): unknown => ({ mimeType, data })
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8)]).toString('base64')
    for (const images of [[img('!!!')], [img(png, 'image/gif')], [img(Buffer.from('GIF89a').toString('base64'))], Array(7).fill(img(png)), [img('A'.repeat(Math.ceil((REMOTE_LIMITS.imageBytes + 3) / 3) * 4))], 'x', [null]]) {
      frames.push(JSON.stringify({ t: 'send', id: `img-${frames.length}`, session: 's', mode: 'prompt', text: 'hi', images }))
    }
    for (const answer of [{ value: 1 }, { confirmed: 'yes' }, { cancelled: false }, { value: 'a', confirmed: true }, {}, { value: 'x'.repeat(REMOTE_LIMITS.text + 1) }]) {
      frames.push(JSON.stringify({ t: 'answer', id: `ans-${frames.length}`, session: 's', dialog: 'd', answer }))
    }

    const before = t.handled.length
    const expectedOk = new Set<string>()
    let closedAt = -1
    for (const [i, f] of frames.entries()) {
      if (client.ws.readyState !== WebSocket.OPEN) {
        closedAt = i
        break
      }
      let parsed: { id?: unknown; t?: unknown } | undefined
      try {
        parsed = JSON.parse(f)
      } catch {
        parsed = undefined
      }
      const id = typeof parsed?.id === 'string' && parsed.id.length <= 128 ? parsed.id : undefined
      if (!id) continue // these close the connection; tried one at a time below
      const reply = await new Promise<{ t: string; code?: string }>((resolve) => {
        const onMsg = (d: WebSocket.RawData): void => {
          const m = JSON.parse(String(d)) as { id?: string; t: string; code?: string }
          if (m.id !== id) return
          client.ws.off('message', onMsg)
          resolve(m)
        }
        client.ws.on('message', onMsg)
        client.sendRaw(f)
      })
      if (reply.t === 'ok') expectedOk.add(f)
      else expect(['invalid', 'too-many'], f.slice(0, 200)).toContain(reply.code)
      await new Promise((r) => setTimeout(r, 40)) // stay under 30 requests a second
    }
    expect(closedAt).toBe(-1)
    // Only frames whose bad value is an allowed one (absent optional fields) reached the handler.
    for (const f of expectedOk) {
      const m = JSON.parse(f) as Record<string, unknown>
      expect(['start', 'watch', 'send', 'hello', 'pair'], f).toContain(m.t)
    }
    expect(t.handled.length - before).toBe(expectedOk.size - [...expectedOk].filter((f) => /"t":"(hello|pair)"/.test(f)).length)

    for (const f of ['not json', '[]', 'null', '"str"', '{}', '{"t":"sessions"}', '{"t":"sessions","id":5}']) {
      const { client: c } = await t.paired()
      c.sendRaw(f)
      expect((await c.closed).code, f).toBe(1008)
    }
  }, 60_000)
})

describe('a phone that falls behind', () => {
  it('stops getting pushes past the lag limit, is closed past the drop limit, and catches up once it drains', async () => {
    const caughtUp = vi.fn()
    const t = await setup({ caughtUp, changed: () => {} })
    const { client } = await t.paired()
    await vi.waitFor(() => expect(t.server.connections()).toHaveLength(1))
    const conn = t.server.connections()[0]
    // The phone stops reading: its socket is paused, so the server's buffer fills.
    const raw = (client.ws as unknown as { _socket: { pause(): void; resume(): void } })._socket
    raw.pause()
    const chunk = JSON.stringify({ t: 'update', pad: 'x'.repeat(1024 * 1024) })
    let pushed = 0
    for (let i = 0; i < 40 && !conn.lagging; i++, pushed++) conn.push(chunk)
    expect(conn.lagging).toBe(true)
    const ws = [...(t.server as unknown as { connections(): Connection[] }).connections()][0] as unknown as { ws: WebSocket }
    const buffered = ws.ws.bufferedAmount
    for (let i = 0; i < 100; i++) conn.push(chunk) // skipped: nothing more is buffered
    expect(ws.ws.bufferedAmount).toBe(buffered)
    expect(buffered).toBeLessThan(LAG_BYTES + 2 * chunk.length)
    raw.resume()
    await vi.waitFor(() => expect(caughtUp).toHaveBeenCalledWith(conn), { timeout: 5000 })
    expect(conn.lagging).toBe(false)
  })

  it('is dropped when it stops reading and keeps asking: replies count too (review 5)', async () => {
    const image = 'x'.repeat(5 * 1024 * 1024)
    const t = await setup({ handle: async () => ({ data: image, mimeType: 'image/png' }) })
    const { client } = await t.paired()
    const conn = t.server.connections()[0] as Connection & { ws: WebSocket }
    ;(client.ws as unknown as { _socket: { pause(): void } })._socket.pause()
    let most = 0
    for (let i = 0; i < 25; i++) {
      client.sendRaw(JSON.stringify({ t: 'image', id: `i${i}`, session: 's', image: 'img' }))
      await new Promise((r) => setTimeout(r, 2))
      most = Math.max(most, conn.ws.bufferedAmount)
    }
    await vi.waitFor(() => expect(t.server.connections()).toHaveLength(0))
    expect(conn.ws.readyState).not.toBe(WebSocket.OPEN)
    expect(most).toBeGreaterThan(LAG_BYTES)
    expect(most).toBeLessThanOrEqual(DROP_BYTES)
  })

  it('a ping drops a connection that answers nothing, and leaves one that does (review 18)', async () => {
    const t = await setup({ pingMs: 60 })
    const { client: dead } = await t.paired()
    const { client: alive } = await t.paired()
    ;(dead.ws as unknown as { _socket: { pause(): void } })._socket.pause()
    await vi.waitFor(() => expect(t.server.connections()).toHaveLength(1), { timeout: 3000 })
    await new Promise((r) => setTimeout(r, 300))
    expect(t.server.connections()).toHaveLength(1)
    expect(await alive.request('sessions')).toMatchObject({ t: 'ok' })
  })
})

/** A line between phone and computer whose upload can be slowed or stopped. Everything keeps its place on it, pongs too. */
async function slowLine(server: RemoteServer): Promise<{ url: string; slow(bytes: number, everyMs: number): void; stop(): void; passed(): number }> {
  let rate: { bytes: number; everyMs: number } | undefined
  let stopped = false
  let passed = 0
  const line = createServer((phone: Socket) => {
    const computer = createConnection({ host: '127.0.0.1', port: server.port, noDelay: true })
    let waiting = Buffer.alloc(0)
    let timer: NodeJS.Timeout | undefined
    const pass = (): void => {
      timer = undefined
      if (stopped || !waiting.length) return
      const part = waiting.subarray(0, rate?.bytes)
      waiting = waiting.subarray(part.length)
      passed += part.length
      computer.write(part)
      if (waiting.length) timer = setTimeout(pass, rate?.everyMs)
    }
    phone.on('data', (d) => {
      waiting = Buffer.concat([waiting, d])
      if (!timer) pass()
    })
    computer.pipe(phone)
    for (const [a, b] of [
      [phone, computer],
      [computer, phone]
    ])
      a.on('error', () => {}).on('close', () => (clearTimeout(timer), b.destroy()))
  })
  lines.push(line)
  await new Promise<void>((resolve) => line.listen(0, '127.0.0.1', resolve))
  return {
    url: `ws://127.0.0.1:${(line.address() as AddressInfo).port}`,
    slow: (bytes, everyMs) => void (rate = { bytes, everyMs }),
    stop: () => void (stopped = true),
    passed: () => passed
  }
}

describe('a big message on a slow line', () => {
  const pingMs = 150
  interface OnSlowLine {
    t: Harness
    line: Awaited<ReturnType<typeof slowLine>>
    phone: RemoteClient
    /** The server's end of the connection. */
    socket: Socket
  }
  /** A phone that has signed in over a slow line. */
  const onSlowLine = async (): Promise<OnSlowLine> => {
    const t = await setup({ pingMs })
    const { token } = await t.paired()
    clients[0].ws.terminate()
    await vi.waitFor(() => expect(t.server.connections()).toHaveLength(0))
    const line = await slowLine(t.server)
    const phone = await RemoteClient.connect(line.url)
    clients.push(phone)
    expect(await phone.request('hello', { protocol: 1, app: '1', token })).toMatchObject({ t: 'ok' })
    const socket = (t.server.connections()[0] as unknown as { ws: { _socket: Socket } }).ws._socket
    return { t, line, phone, socket }
  }

  it('gets through however many pings it takes: what arrives of it counts as heard', async () => {
    const { t, line, phone } = await onSlowLine()
    line.slow(1000, 10)
    const text = 'x'.repeat(REMOTE_LIMITS.text)
    const began = performance.now()
    const reply = await Promise.race([phone.request('send', { session: 's', text, mode: 'prompt' }), phone.closed])
    expect(reply).toMatchObject({ t: 'ok' })
    expect(performance.now() - began).toBeGreaterThan(4 * pingMs)
    expect(t.handled).toEqual([expect.objectContaining({ t: 'send', text })])
    // And the connection goes on as before.
    line.slow(100_000, 1)
    expect(await phone.request('sessions')).toMatchObject({ t: 'ok' })
  }, 20_000)

  it('ends as soon as any other connection when nothing more of it arrives, and leaves no listener behind', async () => {
    const { t, line, phone, socket } = await onSlowLine()
    expect(socket.listenerCount('data')).toBeGreaterThan(0)
    line.slow(1000, 10)
    void phone.request('send', { session: 's', text: 'x'.repeat(REMOTE_LIMITS.text), mode: 'prompt' })
    await vi.waitFor(() => expect(line.passed()).toBeGreaterThan(20_000), { timeout: 5000 })
    line.stop()
    const stopped = performance.now()
    await phone.closed
    // Heard until it stopped: dropped at the second ping after that, as a connection that says nothing is.
    expect(performance.now() - stopped).toBeLessThan(2 * pingMs + 500)
    expect(t.server.connections()).toHaveLength(0)
    expect(t.handled).toEqual([])
    expect(socket.listenerCount('data')).toBe(0)
  }, 20_000)

  it("doesn't hold a connection open before the phone is let in, not even while the computer asks", async () => {
    let asked: AbortSignal | undefined
    const t = await setup({ pingMs, askAllow: (_name, signal) => ((asked = signal), new Promise(() => {})) })
    const line = await slowLine(t.server)
    const phone = await RemoteClient.connect(line.url)
    clients.push(phone)
    void phone.request('pair', { protocol: 1, app: '1', code: t.codes.make(), phone: 'P' })
    await vi.waitFor(() => expect(asked).toBeDefined())
    // Under the 8 KB a phone may send before that, and slow enough to last ten pings.
    line.slow(20, 10)
    const before = line.passed()
    void phone.request('sessions', { pad: 'x'.repeat(3000) })
    await phone.closed
    expect(line.passed() - before).toBeLessThan(2500)
    expect(asked?.aborted).toBe(true)
  }, 20_000)
})

describe('before a connection authenticates (review 4, 7, 10)', () => {
  const counted = (): { deps: Partial<ServerDeps>; fails: () => number } => {
    let n = 0
    return { deps: { failures: { blocked: () => false, fail: () => void n++, succeed: () => {} } }, fails: () => n }
  }

  it('is refused at once when its address is not one that may connect, before any byte is read', async () => {
    const asked: string[] = []
    const t = await setup({ peerAllowed: (a) => (asked.push(a), false) })
    await expect(t.connect()).rejects.toThrow(/ECONNRESET|socket hang up/)
    expect(asked).toEqual(['127.0.0.1'])
  })

  it('is read for at most 8 KB: a longer message is never parsed, even one that never ends', async () => {
    const c = counted()
    const t = await setup(c.deps)
    const code = t.codes.make()
    const big = await t.connect()
    void big.request('pair', { protocol: 1, app: '1', code, phone: 'P', pad: 'x'.repeat(9 * 1024) })
    await big.closed
    expect(t.store.get().phones).toEqual([])
    expect(t.codes.take(code)).toBe(true) // the request never got as far as its code
    // One frame that says it is 20 MB and comes slowly: closed after 8 KB, not collected.
    const slow = await t.connect()
    const raw = (slow.ws as unknown as { _socket: { write(b: Buffer): void; destroyed: boolean } })._socket
    const head = Buffer.alloc(14)
    head[0] = 0x81
    head[1] = 0xff
    head.writeBigUInt64BE(20n * 1024n * 1024n, 2)
    raw.write(head)
    let sent = 0
    while (slow.ws.readyState === WebSocket.OPEN && sent < 200) {
      raw.write(Buffer.alloc(1024))
      sent++
      await new Promise((r) => setTimeout(r, 5))
    }
    expect(sent).toBeLessThan(40)
    expect(c.fails()).toBe(2)
  })

  it('counts as a failure when it closes early, sends a binary frame, or says nothing; not when it did nothing wrong', async () => {
    const c = counted()
    const t = await setup({ ...c.deps, authMs: 150, askAllow: async (name) => name !== 'No' })
    const early = await t.connect()
    early.close()
    await vi.waitFor(() => expect(c.fails()).toBe(1))
    const binary = await t.connect()
    binary.sendRaw(Buffer.from('{"t":"hello"}'))
    expect((await binary.closed).code).toBe(1003)
    expect(c.fails()).toBe(2)
    await (await t.connect()).closed
    expect(c.fails()).toBe(3)
    const denied = await t.connect()
    expect(await denied.request('pair', { protocol: 1, app: '1', code: t.codes.make(), phone: 'No' })).toMatchObject({ code: 'denied' })
    const old = await t.connect()
    await old.request('hello', { protocol: 0, app: '1', token: 'x' })
    await Promise.all([denied.closed, old.closed])
    const { client } = await t.paired()
    client.close()
    await client.closed
    await new Promise((r) => setTimeout(r, 30))
    expect(c.fails()).toBe(3)
  })

  it("has a small limit of its own, and never takes a phone's slot", async () => {
    const t = await setup()
    const { token } = await t.paired()
    const idle: RemoteClient[] = []
    for (let i = 0; i < PENDING_PER_ADDRESS - 1; i++) idle.push(await t.connect())
    // All but one of the slots before authentication are held, and phones still come and stay.
    for (let i = 0; i < REMOTE_LIMITS.connections - 1; i++) {
      const phone = await t.connect()
      expect(await phone.request('hello', { protocol: 1, app: '1', token })).toMatchObject({ t: 'ok' })
    }
    expect(t.server.connections()).toHaveLength(REMOTE_LIMITS.connections)
    idle.push(await t.connect())
    await expect(t.connect()).rejects.toThrow(/ECONNRESET|socket hang up/)
    expect(t.server.connections()).toHaveLength(REMOTE_LIMITS.connections)
  })

  it("a blocked address holds none of them, not even with a connection that says nothing", async () => {
    let blocked = true
    const t = await setup({ failures: { blocked: () => blocked, fail: () => {}, succeed: () => {} } })
    for (let i = 0; i < PENDING_PER_ADDRESS; i++) {
      const s = createConnection(t.server.port, '127.0.0.1')
      s.on('error', () => {})
      const closed = new Promise<boolean>((r) => s.once('close', () => r(true)))
      expect(await Promise.race([closed, new Promise<boolean>((r) => setTimeout(() => r(false), 500))])).toBe(true)
    }
    blocked = false
    expect((await t.connect()).ws.readyState).toBe(WebSocket.OPEN)
  })

  it('a phone removed while its pairing is being saved is not let in', async () => {
    let saved: () => void = () => {}
    const store = createRemoteStore({ file: 'f', readFile: async () => '', writeFile: () => new Promise((r) => (saved = r)) })
    const load = store.load()
    const settle = setInterval(() => saved(), 1) // whatever loading writes
    await load
    clearInterval(settle)
    const t = await setup({ store })
    const c = await t.connect()
    const reply = c.request('pair', { protocol: 1, app: '1', code: t.codes.make(), phone: 'P' })
    await vi.waitFor(() => expect(store.get().phones).toHaveLength(1))
    const { id } = store.get().phones[0]
    const removed = store.removePhone(id)
    t.server.drop(id, RemoteClose.removed) // as Remove does: nothing to drop yet
    const go = setInterval(() => saved(), 1)
    await removed
    expect(await reply).toMatchObject({ t: 'error', code: 'denied' })
    expect((await c.closed).code).toBe(RemoteClose.removed)
    clearInterval(go)
    expect(t.server.connections()).toEqual([])
  })

  it('a connection that never becomes a WebSocket is closed after 5 s too', async () => {
    const t = await setup({ authMs: 100 })
    const s = createConnection(t.server.port, '127.0.0.1')
    const started = Date.now()
    await new Promise<void>((r) => s.once('close', () => r()).on('error', () => {}))
    expect(Date.now() - started).toBeLessThan(2000)
  })

  it("cleans the phone's name before anyone is asked about it", async () => {
    const asked: string[] = []
    const t = await setup({ askAllow: async (name) => (asked.push(name), true) })
    const c = await t.connect()
    await c.request('pair', { protocol: 1, app: '1', code: t.codes.make(), phone: `iPhone\u202e\r\n\n${'\u3164'}Allowed${'\u200b'} ${'y'.repeat(200)}` })
    const d = await t.connect()
    await d.request('pair', { protocol: 1, app: '1', code: t.codes.make(), phone: '\u200b\u2066' })
    expect(asked[0]).toMatch(/^iPhone Allowed y+$/)
    expect(asked[0]).toHaveLength(40)
    expect(asked[1]).toBe('iPhone')
    expect(t.store.get().phones.map((p) => p.name)).toEqual(asked)
  })

  it('says why when the pairing could not be saved, and lets nobody in', async () => {
    const t = await setup()
    vi.spyOn(t.store, 'addPhone').mockRejectedValue(new Error("ENOSPC: no space left on device, write"))
    const c = await t.connect()
    expect(await c.request('pair', { protocol: 1, app: '1', code: t.codes.make(), phone: 'P' })).toMatchObject({ t: 'error', code: 'failed', message: "The computer couldn't save the pairing: no space left on device (ENOSPC)." })
    expect(t.server.connections()).toEqual([])
  })
})

describe('closing', () => {
  it('a phone that authenticates while the server closes is not let in', async () => {
    let allow: (v: boolean) => void = () => {}
    const t = await setup({ askAllow: () => new Promise((r) => (allow = r)) })
    const c = await t.connect()
    void c.request('pair', { protocol: 1, app: '1', code: t.codes.make(), phone: 'P' })
    await vi.waitFor(() => expect(t.codes.take('x')).toBe(false))
    await new Promise((r) => setTimeout(r, 20))
    const closed = t.server.close()
    allow(true)
    await closed
    expect(t.server.connections()).toEqual([])
    expect(t.handled).toEqual([])
  })
})
