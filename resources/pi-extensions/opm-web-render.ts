// Renders a script-built page in the owner's installed Edge (or Chrome), headless, with a fresh temporary profile,
// every request going through a one-render proxy on 127.0.0.1 that applies web_fetch's address check.
// Contract in ARCHITECTURE.md (v11). Node built-ins only.
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import * as http from 'node:http'
import * as net from 'node:net'
import { join } from 'node:path'
import type { Address } from './opm-web'

export interface Browser {
  name: string
  path: string
}

/** Resolves a host to approved addresses, or throws a refusal. The same check web_fetch uses. */
export type CheckHost = (host: string, signal: AbortSignal) => Promise<Address[]>

/** Edge first, then Chrome, at the standard per-machine and per-user install paths. */
export function findBrowser(env: NodeJS.ProcessEnv = process.env): Browser | null {
  const roots = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter((r): r is string => !!r)
  for (const [name, rel] of [
    ['Microsoft Edge', 'Microsoft\\Edge\\Application\\msedge.exe'],
    ['Google Chrome', 'Google\\Chrome\\Application\\chrome.exe']
  ]) {
    for (const root of roots) {
      const path = join(root, rel)
      if (existsSync(path)) return { name, path }
    }
  }
  return null
}

/** Connects a socket to the first approved address that answers. */
function connectTo(addrs: Address[], port: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const lookup: net.LookupFunction = (_host, options, callback) => {
      if (options.all) callback(null, addrs)
      else callback(null, addrs[0].address, addrs[0].family)
    }
    const socket = net.connect({ host: 'approved', port, lookup, autoSelectFamily: addrs.length > 1 })
    socket.once('connect', () => resolve(socket))
    socket.once('error', reject)
  })
}

/** An HTTP proxy on 127.0.0.1 that only reaches addresses checkHost approves (CONNECT tunnels and plain HTTP). */
export async function startProxy(checkHost: CheckHost, signal: AbortSignal): Promise<{ port: number; close: () => void }> {
  const sockets = new Set<net.Socket>()
  const track = (s: net.Socket): net.Socket => {
    sockets.add(s)
    s.once('close', () => sockets.delete(s))
    s.on('error', () => s.destroy())
    return s
  }
  const target = async (host: string, port: number): Promise<net.Socket> =>
    track(await connectTo(await checkHost(host.replace(/^\[|\]$/g, ''), signal), port))

  const server = http.createServer((req, res) => {
    let url: URL
    try {
      url = new URL(req.url ?? '')
    } catch {
      res.writeHead(400).end()
      return
    }
    if (url.protocol !== 'http:') {
      res.writeHead(400).end()
      return
    }
    target(url.hostname, Number(url.port || 80)).then(
      (socket) => {
        const headers = { ...req.headers }
        delete headers['proxy-connection']
        delete headers['proxy-authorization']
        const out = http.request(
          { createConnection: () => socket, method: req.method, path: url.pathname + url.search, headers },
          (upstream) => {
            res.writeHead(upstream.statusCode ?? 502, upstream.headers)
            upstream.pipe(res)
          }
        )
        out.on('error', () => res.destroy())
        req.pipe(out)
      },
      () => res.writeHead(403, { connection: 'close' }).end()
    )
  })
  server.on('connection', track)
  server.on('connect', (req: http.IncomingMessage, client: net.Socket, head: Buffer) => {
    track(client)
    const m = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(req.url ?? '')
    if (!m) {
      client.end('HTTP/1.1 400 Bad Request\r\n\r\n')
      return
    }
    target(m[1], Number(m[2])).then(
      (socket) => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (head.length) socket.write(head)
        socket.pipe(client)
        client.pipe(socket)
      },
      () => client.end('HTTP/1.1 403 Forbidden\r\n\r\n')
    )
  })
  server.listen(0, '127.0.0.1')
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve)
    server.once('error', reject)
  })
  return {
    port: (server.address() as net.AddressInfo).port,
    close: () => {
      server.close()
      for (const s of sockets) s.destroy()
    }
  }
}

/** Kills a process and every child it started. */
function killTree(pid: number): Promise<void> {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // already gone
      }
      resolve()
      return
    }
    execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve())
  })
}

export interface RenderOptions {
  browser: Browser
  checkHost: CheckHost
  /** Folder the temporary profile is made in. */
  tempRoot: string
  maxBytes: number
}

/** Loads url headless and returns the DOM after its scripts ran. Throws a plain reason on failure. */
export async function renderPage(url: string, opts: RenderOptions, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted()
  const profile = await mkdtemp(join(opts.tempRoot, 'opm-render-'))
  let proxy: { port: number; close: () => void } | undefined
  let pid: number | undefined
  let exited: Promise<unknown> = Promise.resolve()
  try {
    proxy = await startProxy(opts.checkHost, signal)
    const child = spawn(
      opts.browser.path,
      [
        '--headless=new',
        '--dump-dom',
        `--user-data-dir=${profile}`,
        `--proxy-server=http://127.0.0.1:${proxy.port}`,
        '--proxy-bypass-list=<-loopback>',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        '--disable-extensions',
        '--disable-sync',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--disable-component-update',
        '--disable-default-apps',
        '--disable-gpu',
        '--disable-crash-reporter',
        '--mute-audio',
        // Lets timers and fetches the page starts settle before the DOM is dumped.
        '--virtual-time-budget=5000',
        url
      ],
      { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
    )
    pid = child.pid
    exited = new Promise((resolve) => child.once('close', resolve))
    const chunks: Buffer[] = []
    let size = 0
    child.stdout.on('data', (chunk: Buffer) => {
      if (size >= opts.maxBytes) return
      chunks.push(chunk)
      size += chunk.length
    })
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', (err) => reject(new Error(`${opts.browser.name} could not start: ${err.message}`)))
      child.once('close', resolve)
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
    pid = undefined
    const html = Buffer.concat(chunks).subarray(0, opts.maxBytes).toString('utf8')
    if (code !== 0 && html === '') throw new Error(`${opts.browser.name} exited with code ${code} and gave no page.`)
    return html
  } finally {
    if (pid !== undefined) await killTree(pid)
    proxy?.close()
    await exited
    // The browser's helpers can hold the profile for a moment after it exits.
    await rm(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }).catch(() => {})
  }
}
