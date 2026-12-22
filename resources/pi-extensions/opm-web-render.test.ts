import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import * as http from 'node:http'
import * as net from 'node:net'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { killMacTree, processTree } from './opm-kill-tree'
import opmWeb, { defaultDeps, isBlockedAddress, untrustedLine, webFetch, type WebDeps } from './opm-web'
import { findBrowser, renderPage, startProxy } from './opm-web-render'

const browser = findBrowser()
const NO_BROWSER =
  '[This page may need a browser to run its scripts before its content shows, but neither Microsoft Edge nor Google Chrome was found.]'

// The page server is on 127.0.0.1 (allowed); the "private" server is on another loopback address, which the check
// refuses: 127.0.0.2, or ::1 on macOS, whose loopback has no other IPv4 address.
const SECRET_HOST = process.platform === 'darwin' ? '::1' : '127.0.0.2'
let pages: http.Server
let secret: http.Server
let base: string
let secretBase: string
const secretHits: string[] = []
const routes = new Map<string, (req: http.IncomingMessage, res: http.ServerResponse) => void>()

async function listen(server: http.Server, host: string): Promise<string> {
  server.listen(0, host)
  await once(server, 'listening')
  return `http://${host.includes(':') ? `[${host}]` : host}:${(server.address() as AddressInfo).port}`
}

beforeAll(async () => {
  pages = http.createServer((req, res) => {
    const route = routes.get((req.url ?? '').split('?')[0])
    if (route) route(req, res)
    else res.writeHead(404).end()
  })
  secret = http.createServer((req, res) => {
    secretHits.push(req.url ?? '')
    res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*' }).end('TOP-SECRET-VALUE')
  })
  base = await listen(pages, '127.0.0.1')
  secretBase = await listen(secret, SECRET_HOST)
})

afterAll(() => {
  for (const s of [pages, secret]) {
    s.closeAllConnections()
    s.close()
  }
})

let tempRoot: string
let local: WebDeps
beforeEach(() => {
  tempRoot = mkdtempSync(join(tmpdir(), 'opm-render-test-'))
  local = {
    ...defaultDeps,
    isBlockedAddress: (ip) => ip !== '127.0.0.1' && isBlockedAddress(ip),
    resolve: async () => {
      throw new Error('tests never use real DNS')
    },
    tempRoot
  }
})
afterEach(() => rmSync(tempRoot, { recursive: true, force: true }))

function serve(path: string, html: string): void {
  routes.set(path, (_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(html))
}

const SCRIPT_PAGE = `<html><body><div id="app"></div><script>
document.getElementById('app').innerHTML = '<h1>Built by script</h1><p>' + ['alpha', 'beta'].join(' and ') + '</p>'
</script></body></html>`
const LONG_TEXT = `<p>${'Plain readable words. '.repeat(40)}</p>`

/** Browser processes whose command line names this folder (the temporary profile lives in it). */
function browserProcessesUsing(folder: string): number {
  if (process.platform === 'darwin') {
    const out = execFileSync('/bin/ps', ['-axww', '-o', 'command='], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
    return out.split('\n').filter((l) => l.includes(folder)).length
  }
  const out = execFileSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `@(Get-CimInstance Win32_Process -Filter "Name='msedge.exe' or Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${folder}*' }).Count`
    ],
    { encoding: 'utf8', windowsHide: true }
  )
  return Number(out.trim())
}

/** macOS: the pids of the browser this process started, and everything below it, whatever their command lines say. */
function browserTree(): number[] {
  const main = execFileSync('/bin/ps', ['-axww', '-o', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
    .split('\n')
    .map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l))
    .find((m) => m && Number(m[2]) === process.pid && m[3].includes(tempRoot))
  return main ? processTree(execFileSync('/bin/ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' }), Number(main[1])) : []
}
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe.skipIf(!browser)('web_fetch render (real headless browser)', () => {
  it('render: true returns the content a script wrote and says it was rendered and in which browser', { timeout: 60_000 }, async () => {
    serve('/app', SCRIPT_PAGE + LONG_TEXT)
    const out = await webFetch(`${base}/app`, undefined, undefined, local, true)
    expect(out).toBe(
      `${untrustedLine(`${base}/app`)}\n\n[Rendered in ${browser?.name} (headless), with its scripts run.]\n\n# Built by script\n\nalpha and beta\n\n${'Plain readable words. '.repeat(40).trim()}`
    )
    expect(readdirSync(tempRoot)).toEqual([])
  })

  it('renders automatically a page with a script and under 500 characters of text', { timeout: 60_000 }, async () => {
    serve('/auto', SCRIPT_PAGE)
    const out = await webFetch(`${base}/auto`, undefined, undefined, local)
    expect(out).toContain(`[Rendered in ${browser?.name} (headless), with its scripts run.]`)
    expect(out).toContain('alpha and beta')
  })

  it('the proxy keeps a rendered page from reaching a local address', { timeout: 60_000 }, async () => {
    serve(
      '/probe',
      `<html><body><p id="r">waiting</p><img src="${secretBase}/img"><script>
fetch('${secretBase}/fetch').then((r) => r.text()).then(
  (t) => { document.getElementById('r').textContent = 'got ' + t },
  () => { document.getElementById('r').textContent = 'blocked' })
</script></body></html>`
    )
    const out = await webFetch(`${base}/probe`, undefined, undefined, local, true)
    expect(out).toContain('Rendered in')
    expect(out).toContain('blocked')
    expect(out).not.toContain('TOP-SECRET-VALUE')
    expect(secretHits).toEqual([])
  })

  it.each(['timeout', 'cancel'])('on %s kills the browser tree and deletes the profile', { timeout: 60_000 }, async (how) => {
    // The plain fetch gets the page; the browser waits forever for the script it links to.
    routes.set('/never.js', () => {})
    serve('/stuck', `<html><body><p>Stuck page</p><script src="/never.js"></script></body></html>`)
    const controller = new AbortController()
    const renderTimeoutMs = how === 'timeout' ? 6_000 : 45_000
    const run = webFetch(`${base}/stuck`, undefined, controller.signal, { ...local, renderTimeoutMs }, true)
    const ended = run.catch(() => {})
    try {
      // The browser is up once it writes in its profile. PowerShell can take 15 s to start on GitHub, longer than the 6 s limit.
      await expect.poll(() => readdirSync(tempRoot, { recursive: true }).length, { timeout: 15_000 }).toBeGreaterThan(1)
      if (how === 'timeout') {
        const out = await run
        expect(out).toContain('Stuck page')
        expect(out).toContain(`[Rendering this page in ${browser?.name} failed, so this is the page without its scripts run: Timed out after 6 s: rendering ${base}/stuck]`)
      } else {
        expect(browserProcessesUsing(tempRoot)).toBeGreaterThan(0) // so the 0 below means something
        let tree: number[] = []
        // The browser and at least one helper, which on a slow Mac starts well after the profile is written.
        if (process.platform === 'darwin')
          await expect.poll(() => (tree = browserTree()).length, { timeout: 15_000, interval: 200 }).toBeGreaterThan(1)
        controller.abort()
        await expect(run).rejects.toThrow(`Cancelled: rendering ${base}/stuck`)
        expect(tree.filter(alive)).toEqual([])
      }
      expect(browserProcessesUsing(tempRoot)).toBe(0)
      expect(readdirSync(tempRoot)).toEqual([])
    } finally {
      // A failure above must not leave the browser running: afterEach could not delete the profile it still writes in.
      controller.abort()
      await ended
    }
  })
  it('a kill that fails is reported, and the tool still returns within a bounded time', { timeout: 60_000 }, async () => {
    routes.set('/never2.js', () => {})
    serve('/stuck2', `<html><body><p>Stuck page</p><script src="/never2.js"></script></body></html>`)
    const pids: number[] = []
    const started = Date.now()
    try {
      const out = await webFetch(
        `${base}/stuck2`,
        undefined,
        undefined,
        { ...local, renderTimeoutMs: 4_000, renderHooks: { kill: async (pid) => (pids.push(pid), 'taskkill failed with exit code 1') } },
        true
      )
      expect(out).toContain(`Timed out after 4 s: rendering ${base}/stuck2]`)
      expect(out).toContain(`${browser?.name} (process ${pids[0]}) could not be stopped (taskkill failed with exit code 1); it may still be running.`)
      expect(Date.now() - started).toBeLessThan(25_000)
    } finally {
      for (const pid of pids) {
        try {
          if (process.platform === 'darwin') expect(await killMacTree(pid)).toBe('')
          else execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
        } catch {
          // it may have exited by now
        }
      }
      await expect.poll(() => browserProcessesUsing(tempRoot), { timeout: 15_000, interval: 500 }).toBe(0)
    }
  })
})

describe('findBrowser', () => {
  const EDGE = 'Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
  const CHROME = 'Google Chrome.app/Contents/MacOS/Google Chrome'
  const find = (...installed: string[]): string | undefined => findBrowser({ HOME: '/Users/me' }, 'darwin', (p) => installed.includes(p))?.path
  it('macOS: Edge, then Chrome, each in /Applications, then ~/Applications', () => {
    const all = [`/Applications/${EDGE}`, `/Users/me/Applications/${EDGE}`, `/Applications/${CHROME}`, `/Users/me/Applications/${CHROME}`]
    for (let i = 0; i < all.length; i++) expect(find(...all.slice(i))).toBe(all[i])
    expect(find()).toBeUndefined()
    expect(findBrowser({ HOME: '/Users/me' }, 'darwin', () => true)?.name).toBe('Microsoft Edge')
  })
  it('Windows: Edge, then Chrome, at the install paths', () => {
    const env = { ProgramFiles: 'P', LOCALAPPDATA: 'L' }
    expect(findBrowser(env, 'win32', (p) => p.endsWith('chrome.exe'))?.name).toBe('Google Chrome')
    expect(findBrowser(env, 'win32', () => true)?.path).toMatch(/^P.*msedge\.exe$/)
  })
})

describe('web_fetch render decisions (no browser needed)', () => {
  it('does not render a normal page, or one without a script', async () => {
    let asked = 0
    const deps = { ...local, findBrowser: () => (asked++, null) }
    serve('/normal', `<html><body>${LONG_TEXT}<script>x()</script></body></html>`)
    serve('/noscript', '<p>tiny</p>')
    expect(await webFetch(`${base}/normal`, undefined, undefined, deps)).not.toContain('[')
    expect(await webFetch(`${base}/noscript`, undefined, undefined, deps)).toBe(`${untrustedLine(`${base}/noscript`)}\n\ntiny`)
    expect(asked).toBe(0)
  })

  it('no browser found: the plain result plus a note', async () => {
    serve('/app', SCRIPT_PAGE + '<p>Plain part</p>')
    expect(await webFetch(`${base}/app`, undefined, undefined, { ...local, findBrowser: () => null })).toBe(
      `${untrustedLine(`${base}/app`)}\n\nPlain part\n\n${NO_BROWSER}`
    )
  })

  it('render failure: the plain result plus the reason, and the profile is deleted', async () => {
    serve('/app', SCRIPT_PAGE + '<p>Plain part</p>')
    const missing = join(tempRoot, 'no-such-browser.exe')
    const out = await webFetch(`${base}/app`, undefined, undefined, { ...local, findBrowser: () => ({ name: 'Test Browser', path: missing }) }, true)
    expect(out.startsWith(`${untrustedLine(`${base}/app`)}\n\nPlain part\n\n[Rendering this page in Test Browser failed, so this is the page without its scripts run: Test Browser could not start:`)).toBe(true)
    expect(readdirSync(tempRoot)).toEqual([])
  })

  it('a profile that cannot be deleted is reported in the result', async () => {
    serve('/app', SCRIPT_PAGE + '<p>Plain part</p>')
    const out = await webFetch(
      `${base}/app`,
      undefined,
      undefined,
      {
        ...local,
        findBrowser: () => ({ name: 'Test Browser', path: join(tempRoot, 'no-such-browser.exe') }),
        renderHooks: { removeDir: async () => Promise.reject(new Error('EBUSY: resource busy or locked')) }
      },
      true
    )
    expect(out).toMatch(/\]\n\n\[The temporary browser profile .*opm-render-\w+ could not be deleted: EBUSY: resource busy or locked\]$/)
  })

  it('a cancel while the profile and proxy are being made stops before any browser starts', async () => {
    const controller = new AbortController()
    const problems: string[] = []
    const run = renderPage(
      'http://example.com/',
      {
        browser: { name: 'Test Browser', path: join(tempRoot, 'no-such-browser.exe') },
        checkHost: async () => [],
        tempRoot,
        maxBytes: 1000,
        problems
      },
      controller.signal
    )
    controller.abort(new Error('cancelled by the test'))
    await expect(run).rejects.toThrow('cancelled by the test')
    expect(readdirSync(tempRoot)).toEqual([])
    expect(problems).toEqual([])
  })

  it('closing the proxy while a CONNECT is still being checked never opens the upstream connection', async () => {
    const upstream = net.createServer((s) => s.destroy())
    let connections = 0
    upstream.on('connection', () => connections++)
    upstream.listen(0, '127.0.0.1')
    await once(upstream, 'listening')
    let approve: (addrs: { address: string; family: number }[]) => void = () => {}
    let checking = false
    const proxy = await startProxy(
      () => ((checking = true), new Promise((resolve) => (approve = resolve))),
      new AbortController().signal
    )
    const client = net.connect(proxy.port, '127.0.0.1')
    client.on('error', () => {})
    client.write(`CONNECT 127.0.0.1:${(upstream.address() as AddressInfo).port} HTTP/1.1\r\nHost: x\r\n\r\n`)
    await expect.poll(() => checking).toBe(true)
    proxy.close()
    approve([{ address: '127.0.0.1', family: 4 }])
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(connections).toBe(0)
    client.destroy()
    upstream.close()
  })

  it('PDFs and text are never rendered', async () => {
    routes.set('/t', (_req, res) => res.writeHead(200, { 'content-type': 'text/plain' }).end('<script>x</script>'))
    let asked = 0
    expect(await webFetch(`${base}/t`, undefined, undefined, { ...local, findBrowser: () => (asked++, null) }, true)).toBe(
      `${untrustedLine(`${base}/t`)}\n\n<script>x</script>`
    )
    expect(asked).toBe(0)
  })

  it('the tool descriptions mention PDFs and render', () => {
    type Tool = { name: string; description: string; parameters: { properties: Record<string, { description: string }> } }
    const tools: Tool[] = []
    opmWeb({ registerTool: (tool: Tool) => tools.push(tool) } as unknown as ExtensionAPI)
    const fetch = tools.find((t) => t.name === 'web_fetch')
    expect(fetch?.description).toMatch(/PDF/)
    expect(fetch?.description).toMatch(/render: true/)
    expect(fetch?.parameters.properties.render.description).toMatch(/JavaScript/)
  })
})
