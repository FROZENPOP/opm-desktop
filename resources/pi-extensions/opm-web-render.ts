// Renders a script-built page in the owner's installed Edge (or Chrome), headless, with a fresh temporary profile,
// every request going through a one-render proxy on 127.0.0.1 that applies web_fetch's address check.
// Contract in ARCHITECTURE.md (v11). Node built-ins only.
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import * as http from 'node:http'
import * as net from 'node:net'
import { homedir } from 'node:os'
import { join, posix } from 'node:path'
import { killMacTree } from './opm-kill-tree'
import type { Address } from './opm-web'

export interface Browser {
  name: string
  path: string
}

/** Resolves a host to approved addresses, or throws a refusal. The same check web_fetch uses. */
export type CheckHost = (host: string, signal: AbortSignal) => Promise<Address[]>

/** Edge first, then Chrome, at the standard per-machine and per-user install paths. */
export function findBrowser(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync
): Browser | null {
  const mac = platform === 'darwin'
  const roots = (
    mac ? ['/Applications', posix.join(env.HOME || homedir(), 'Applications')] : [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA]
  ).filter((r): r is string => !!r)
  for (const [name, win] of [
    ['Microsoft Edge', 'Microsoft\\Edge\\Application\\msedge.exe'],
    ['Google Chrome', 'Google\\Chrome\\Application\\chrome.exe']
  ]) {
    for (const root of roots) {
      const path = mac ? posix.join(root, `${name}.app/Contents/MacOS/${name}`) : join(root, win)
      if (exists(path)) return { name, path }
    }
  }
  return null
}

/** Connects a socket to the first approved address that answers; track sees the socket before it connects. */
function connectTo(addrs: Address[], port: number, track: (s: net.Socket) => net.Socket): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const lookup: net.LookupFunction = (_host, options, callback) => {
      if (options.all) callback(null, addrs)
      else callback(null, addrs[0].address, addrs[0].family)
    }
    const socket = track(net.connect({ host: 'approved', port, lookup, autoSelectFamily: addrs.length > 1 }))
    socket.once('connect', () => resolve(socket))
    socket.once('error', reject)
    socket.once('close', () => reject(new Error('The connection closed before it was made.')))
  })
}

/** An HTTP proxy on 127.0.0.1 that only reaches addresses checkHost approves (CONNECT tunnels and plain HTTP). */
export async function startProxy(checkHost: CheckHost, signal: AbortSignal): Promise<{ port: number; close: () => void }> {
  const sockets = new Set<net.Socket>()
  let closed = false
  const track = (s: net.Socket): net.Socket => {
    sockets.add(s)
    s.once('close', () => sockets.delete(s))
    s.on('error', () => s.destroy())
    return s
  }
  // A connection still being checked or made when the proxy closes is never opened, or is destroyed with the rest.
  const target = async (host: string, port: number): Promise<net.Socket> => {
    const addrs = await checkHost(host.replace(/^\[|\]$/g, ''), signal)
    if (closed) throw new Error('The proxy is closed.')
    return connectTo(addrs, port, track)
  }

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
      closed = true
      server.close()
      for (const s of sockets) s.destroy()
    }
  }
}

/** Kills a process and every child it started. Resolves to why that failed, or '' when it worked. */
function killTree(pid: number): Promise<string> {
  if (process.platform === 'darwin') return killMacTree(pid)
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      try {
        process.kill(pid, 'SIGKILL')
        resolve('')
      } catch (err) {
        resolve((err as Error).message)
      }
      return
    }
    execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, (err) =>
      resolve(err ? `taskkill failed with exit code ${err.code ?? 'unknown'}` : '')
    )
  })
}

/** Deletes the profile; the browser's helpers can hold it for a moment after it exits (about 5 s of retries). */
const removeProfile = (path: string): Promise<void> =>
  rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })

/** Whether p settles within ms. */
function settlesWithin(p: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined
  return Promise.race([
    p.then(() => true),
    new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), ms)))
  ]).finally(() => clearTimeout(timer))
}

/** How long a killed browser gets to exit before the render gives up on it and says so. */
const EXIT_WAIT_MS = 5_000

export interface RenderOptions {
  browser: Browser
  checkHost: CheckHost
  /** Folder the temporary profile is made in. */
  tempRoot: string
  maxBytes: number
  /** Cleanup that failed (a browser that wouldn't stop, a profile that couldn't be deleted) is added here. */
  problems: string[]
  /** Tests only: stand-ins for taskkill and for deleting the profile. */
  kill?: (pid: number) => Promise<string>
  removeDir?: (path: string) => Promise<void>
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
    signal.throwIfAborted() // a cancel while the profile and proxy were made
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
        // The browser would otherwise keep its cookie key in the owner's login keychain, and macOS may ask about it.
        ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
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
    if (pid !== undefined) {
      const why = await (opts.kill ?? killTree)(pid)
      if (!(await settlesWithin(exited, EXIT_WAIT_MS)))
        opts.problems.push(
          `${opts.browser.name} (process ${pid}) could not be stopped${why ? ` (${why})` : ''}; it may still be running.`
        )
    }
    proxy?.close()
    try {
      await (opts.removeDir ?? removeProfile)(profile)
    } catch (err) {
      opts.problems.push(`The temporary browser profile ${profile} could not be deleted: ${(err as Error).message}`)
    }
  }
}
