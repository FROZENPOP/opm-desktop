import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import * as http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import opmWeb, { defaultDeps, isBlockedAddress, untrustedLine, webFetch, type WebDeps } from './opm-web'
import { findBrowser } from './opm-web-render'

const browser = findBrowser()
const NO_BROWSER =
  '[This page may need a browser to run its scripts before its content shows, but neither Microsoft Edge nor Google Chrome was found.]'

// The page server is on 127.0.0.1 (allowed); the "private" server is on 127.0.0.2, which the check refuses.
let pages: http.Server
let secret: http.Server
let base: string
let secretBase: string
const secretHits: string[] = []
const routes = new Map<string, (req: http.IncomingMessage, res: http.ServerResponse) => void>()

async function listen(server: http.Server, host: string): Promise<string> {
  server.listen(0, host)
  await once(server, 'listening')
  return `http://${host}:${(server.address() as AddressInfo).port}`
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
  secretBase = await listen(secret, '127.0.0.2')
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
    const run = webFetch(`${base}/stuck`, undefined, controller.signal, { ...local, renderTimeoutMs: 6_000 }, true)
    await expect.poll(() => browserProcessesUsing(tempRoot), { timeout: 15_000, interval: 500 }).toBeGreaterThan(0)
    if (how === 'timeout') {
      const out = await run
      expect(out).toContain('Stuck page')
      expect(out).toContain(`[Rendering this page in ${browser?.name} failed, so this is the page without its scripts run: Timed out after 6 s: rendering ${base}/stuck]`)
    } else {
      controller.abort()
      await expect(run).rejects.toThrow(`Cancelled: rendering ${base}/stuck`)
    }
    expect(browserProcessesUsing(tempRoot)).toBe(0)
    expect(readdirSync(tempRoot)).toEqual([])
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
