// Remote control as the person at the computer sees it, against the real server on 127.0.0.1: Settings > Remote
// control, the QR code, the Allow dialog, sessions and answers that come from a phone, and the permission level.
// The server's own side is remote.spec.ts.
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import jsQR from 'jsqr'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { RemoteClient } from '../../src/main/remote/client'
import { RemoteClose, type PairingCode, type RemoteFolder, type RemoteModel, type RemotePush, type RemoteReply, type RemoteSession } from '../../src/shared/remote'

const created: string[] = []
const apps: ElectronApplication[] = []
const clients: RemoteClient[] = []
const servers: Server[] = []
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'opm-desktop-e2e-'))
  created.push(dir)
  return dir
}

test.afterEach(async () => {
  for (const c of clients.splice(0)) c.close()
  for (const s of servers.splice(0)) s.close()
  for (const app of apps.splice(0)) await app.close().catch(() => {})
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

/** Listens on `port` (0: a free one) and says which. */
const listen = (port: number): Promise<{ server: Server; port: number }> =>
  new Promise((done, fail) => {
    const server = createServer()
    server.once('error', fail)
    server.listen(port, '127.0.0.1', () => {
      const a = server.address()
      if (typeof a === 'object' && a) done({ server, port: a.port })
      else fail(new Error('no port'))
    })
  })

interface Rig {
  app: ElectronApplication
  win: Page
  port: number
  log: string
  errors: string[]
}

// Own profile, own sessions folder and the fake Pi: nothing of the owner's is read or written, their clipboard and
// browser included, and nothing listens beyond this machine.
// `twice`: Pi asks about `ls` right before it asks about `rm -rf build`, as it does for two calls at once.
async function launch({ level, port, twice }: { level?: string; port?: number; twice?: boolean } = {}): Promise<Rig> {
  const dir = temp()
  if (port === undefined) {
    const free = await listen(0)
    port = free.port
    await new Promise((done) => free.server.close(done))
  }
  const log = join(dir, 'messages.jsonl')
  let pi = resolve('test/fake-pi/fake-pi.mjs')
  if (twice) {
    const asksTwice = `const write = process.stdout.write.bind(process.stdout)
process.stdout.write = (line, ...rest) => {
  const r = line.includes('extension_ui_request') && JSON.parse(line)
  if (r) write(JSON.stringify({ ...r, id: 'ls', title: 'Allow bash: ls' }) + '\\n')
  return write(line, ...rest)
}
await import(${JSON.stringify(pathToFileURL(pi).href)})`
    pi = join(dir, 'asks-twice.mjs')
    writeFileSync(pi, asksTwice)
  }
  const app = await electron.launch({
    args: [resolve('out/main/index.js'), `--user-data-dir=${join(dir, 'profile')}`],
    env: {
      ...process.env,
      OPM_PI_BIN: `node "${pi}"`,
      PI_CODING_AGENT_SESSION_DIR: join(dir, 'sessions'),
      FAKE_PI_EAGER_SESSION: '1',
      FAKE_PI_MESSAGE_LOG: log,
      OPM_REMOTE_HOST: '127.0.0.1',
      OPM_REMOTE_PORT: String(port)
    }
  })
  apps.push(app)
  const win = await app.firstWindow()
  await win.emulateMedia({ colorScheme: null }) // follow the app's own theme
  const errors: string[] = []
  win.on('pageerror', (e) => errors.push(e.message))
  win.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && errors.push(m.text()))
  await app.evaluate(({ clipboard, shell }) => {
    const g = globalThis as unknown as { copied: string[] }
    g.copied = []
    clipboard.writeText = async (t: string) => void g.copied.push(t)
    shell.openExternal = async () => {}
  })
  if (level) {
    await win.evaluate((l) => localStorage.setItem('opm.permissionLevel', l), level)
    await win.reload()
  }
  await expect(win.getByRole('heading', { name: 'What should we work on?' })).toBeVisible()
  await win.setViewportSize({ width: 1100, height: 800 })
  return { app, win, port, log, errors }
}

const messages = (r: Rig): string[] =>
  existsSync(r.log)
    ? readFileSync(r.log, 'utf8')
        .trim()
        .split('\n')
        .map((l) => (JSON.parse(l) as { message: string }).message)
    : []

const box = (win: Page): Locator => win.getByRole('combobox', { name: 'Message' })
const settings = (win: Page): Locator => win.getByRole('dialog', { name: 'Settings' })
const allowDialog = (win: Page): Locator => win.getByRole('alertdialog', { name: /^Allow .* to control OPM Desktop\?$/ })
const qr = (win: Page): Locator => settings(win).getByRole('img', { name: 'Pairing code' })
const rows = (win: Page): Locator => win.getByRole('complementary', { name: 'Sessions' }).locator('[data-row]')
const theme = (app: ElectronApplication, source: 'light' | 'dark'): Promise<void> =>
  app.evaluate(({ nativeTheme }, s) => void (nativeTheme.themeSource = s), source)

async function openRemoteSettings(win: Page): Promise<void> {
  await win.getByRole('button', { name: 'Settings' }).click()
  await settings(win).getByRole('tab', { name: 'Remote control' }).click()
}
async function send(win: Page, text: string): Promise<void> {
  await box(win).fill(text)
  await box(win).press('Enter')
}
/** Opens a session in a new folder through the window's own Choose folder. */
async function openInWindow({ app, win }: Rig): Promise<string> {
  const folder = temp()
  await app.evaluate(({ dialog }, d) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [d] })
  }, folder)
  await win.getByRole('button', { name: 'Choose folder' }).click()
  await expect(win.getByTestId('session-folder')).toBeVisible()
  await expect(win.getByText('Starting Pi…')).toBeHidden()
  return folder
}
async function connect(r: Rig): Promise<RemoteClient> {
  const c = await RemoteClient.connect(`ws://127.0.0.1:${r.port}`)
  clients.push(c)
  return c
}
const askToPair = (c: RemoteClient, code: string, phone: string): Promise<RemoteReply> =>
  c.request('pair', { protocol: 1, app: '1.0', code, phone })
const ok = <T>(reply: RemoteReply): T => {
  expect(reply.t, JSON.stringify(reply)).toBe('ok')
  return (reply as { data: T }).data
}
/** Turns remote control on and pairs through Settings and the Allow dialog, by the code that is on screen. */
async function pairByHand(r: Rig, phone: string): Promise<RemoteClient> {
  await openRemoteSettings(r.win)
  await settings(r.win).getByRole('switch', { name: 'Remote control' }).click()
  const { code } = JSON.parse(await scan(r.win)) as PairingCode
  const client = await connect(r)
  const reply = askToPair(client, code, phone)
  await allowDialog(r.win).getByRole('button', { name: 'Allow' }).click()
  ok(await reply)
  await expect(allowDialog(r.win)).toHaveCount(0)
  return client
}

/** Reads the code from the pixels on screen, as a camera would, and checks that it is dark on white with its margin. */
async function scan(win: Page): Promise<string> {
  await expect(qr(win)).toBeVisible()
  await qr(win).scrollIntoViewIfNeeded()
  const png = await qr(win).locator('..').screenshot() // with the white margin
  const { data, width, height } = await win.evaluate(async (b64) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))]))
    const c = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!
    c.drawImage(bitmap, 0, 0)
    return { data: [...c.getImageData(0, 0, bitmap.width, bitmap.height).data], width: bitmap.width, height: bitmap.height }
  }, png.toString('base64'))
  const found = jsQR(Uint8ClampedArray.from(data), width, height, { inversionAttempts: 'dontInvert' }) // dark on white only
  expect(found, 'a QR code that scans').not.toBeNull()
  const { data: text, location, version } = found!
  const module = (location.topRightCorner.x - location.topLeftCorner.x) / (17 + 4 * version)
  const margins = [location.topLeftCorner.x, location.topLeftCorner.y, width - location.topRightCorner.x, height - location.bottomLeftCorner.y]
  expect(Math.min(...margins) / module, 'a white margin of four modules').toBeGreaterThan(3.7)
  return text
}

// ---- The tests. ----

test('Settings turns it on, the code on screen scans in both themes, Allow pairs, Remove cuts the phone off', async () => {
  const r = await launch()
  const { app, win } = r
  await openRemoteSettings(win)
  const toggle = settings(win).getByRole('switch', { name: 'Remote control' })
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await expect(qr(win)).toHaveCount(0)
  await win.screenshot({ path: 'test-results/screens/remote-off-light.png' })
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  await expect(settings(win).getByText(/Windows/)).toHaveCount(process.platform === 'win32' ? 1 : 0)

  await theme(app, 'light')
  const text = await scan(win)
  const code = JSON.parse(text) as PairingCode
  expect(code).toMatchObject({ v: 1, host: '127.0.0.1', port: r.port })
  await win.screenshot({ path: 'test-results/screens/remote-on-light.png' })
  await theme(app, 'dark')
  await expect.poll(() => win.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(true)
  expect(await scan(win)).toBe(text)
  await win.screenshot({ path: 'test-results/screens/remote-on-dark.png' })
  await settings(win).getByRole('button', { name: 'Copy code' }).click()
  await expect(settings(win).getByText('Copied. Paste it in the iPhone app.')).toBeVisible()
  expect(await app.evaluate(() => (globalThis as unknown as { copied: string[] }).copied)).toEqual([text])

  // The narrowest window: everything is reachable, nothing sticks out sideways, and the code still scans.
  await win.setViewportSize({ width: 360, height: 480 })
  expect(await scan(win)).toBe(text)
  expect(await settings(win).evaluate((d) => [d, ...d.querySelectorAll('*')].every((e) => e.getBoundingClientRect().right <= innerWidth))).toBe(true)
  await win.screenshot({ path: 'test-results/screens/remote-on-dark-narrow.png' })
  await win.setViewportSize({ width: 1100, height: 800 })

  // Someone denied: their code is used up, and there is a new one.
  const stranger = await connect(r)
  void askToPair(stranger, code.code, 'Stranger')
  await expect(allowDialog(win)).toBeVisible()
  await expect(qr(win)).toHaveCount(0)
  await expect(allowDialog(win).getByRole('button', { name: 'Deny' })).toBeFocused()
  await allowDialog(win).getByRole('heading').click() // beside the buttons: the focus stays
  await expect(allowDialog(win).getByRole('button', { name: 'Deny' })).toBeFocused()
  await win.screenshot({ path: 'test-results/screens/remote-allow-dark.png' })
  await expect(allowDialog(win).getByRole('button', { name: 'Allow' })).toBeEnabled()
  await win.keyboard.press('Escape')
  expect((await stranger.closed).code).toBe(1000)
  await expect(allowDialog(win)).toHaveCount(0)
  await expect(settings(win)).toBeVisible() // Esc was the dialog's, not Settings'
  const second = JSON.parse(await scan(win)) as PairingCode
  expect(second.code).not.toBe(code.code)

  const client = await connect(r)
  const reply = askToPair(client, second.code, 'Test iPhone')
  await allowDialog(win).getByRole('button', { name: 'Allow' }).click()
  const { token } = ok<{ token: string }>(await reply)
  await expect(settings(win).getByText('Test iPhone is paired')).toBeVisible()
  await expect(qr(win)).toHaveCount(0)
  await expect(settings(win).getByRole('listitem')).toHaveText(/Test iPhone.*Connected now/)
  await win.screenshot({ path: 'test-results/screens/remote-paired-dark.png' })

  await settings(win).getByRole('button', { name: 'Remove Test iPhone' }).click()
  await win.screenshot({ path: 'test-results/screens/remote-remove-dark.png' })
  await settings(win).getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click()
  expect((await client.closed).code).toBe(RemoteClose.removed)
  await expect(settings(win).getByRole('listitem')).toHaveCount(0)
  expect(await (await connect(r)).request('hello', { protocol: 1, app: '1.0', token })).toMatchObject({ t: 'error', code: 'unauthorized' })
  expect(r.errors).toEqual([])
})

test("a port in use: Settings says so, and the code comes by itself once it is free", async () => {
  const taken = await listen(0)
  servers.push(taken.server)
  const r = await launch({ port: taken.port })
  await openRemoteSettings(r.win)
  await settings(r.win).getByRole('switch', { name: 'Remote control' }).click()
  await expect(settings(r.win).getByRole('status')).toContainText(`It uses port ${taken.port}`)
  await expect(qr(r.win)).toHaveCount(0)
  await r.win.screenshot({ path: 'test-results/screens/remote-port-light.png' })
  taken.server.close()
  await expect(qr(r.win)).toBeVisible({ timeout: 15_000 })
})

test('the Allow dialog comes up over a session, and typing that goes on answers nothing', async () => {
  const r = await launch()
  const { win } = r
  await openInWindow(r)
  await win.evaluate(() => window.pi.setRemote!(true))
  const code = JSON.parse((await win.evaluate(() => window.pi.remotePairingCode!())).qr) as PairingCode
  await box(win).focus()
  await win.keyboard.type('half a mess')
  const client = await connect(r)
  const reply = askToPair(client, code.code, 'Test iPhone')
  await expect(allowDialog(win)).toBeVisible()
  await win.keyboard.type('age ')
  for (const key of ['Tab', 'Enter', 'Space', 'n', 'Tab', 'Space', 'Enter', 'o']) await win.keyboard.press(key)
  await expect(allowDialog(win)).toBeVisible()
  await expect(box(win)).toHaveValue('half a mess')
  client.close() // the phone gave up: the dialog goes, and the draft has the focus again
  await expect(allowDialog(win)).toHaveCount(0)
  await expect(box(win)).toBeFocused()
  void reply
  expect((await win.evaluate(() => window.pi.getRemote!())).phones).toEqual([])
  expect(messages(r).filter((m) => !m.startsWith('/opm-permissions'))).toEqual([])
})

test('a request over an approval, then one during hold to talk: Enter twice approves nothing, and letting go ends the recording', async () => {
  const r = await launch()
  const { app, win } = r
  await openInWindow(r)
  await win.evaluate(() => window.pi.setRemote!(true))
  const asks = async (): Promise<RemoteClient> => {
    const code = JSON.parse((await win.evaluate(() => window.pi.remotePairingCode!())).qr) as PairingCode
    const client = await connect(r)
    void askToPair(client, code.code, 'Test iPhone')
    await expect(allowDialog(win).getByRole('button', { name: 'Allow' })).toBeEnabled()
    return client
  }

  await send(win, 'select: go')
  const card = win.getByRole('dialog', { name: 'Allow bash: rm -rf build?' })
  await card.getByRole('button', { name: 'Allow once' }).focus()
  const first = await asks()
  await win.keyboard.press('Enter')
  expect((await first.closed).code).toBe(1000)
  await expect(allowDialog(win)).toHaveCount(0)
  await expect(card).toBeFocused()
  await win.keyboard.press('Enter')
  await win.waitForTimeout(600) // past the pause after the dialog: Enter on the card itself does nothing either
  await win.keyboard.press('Enter')
  await expect(card).toBeVisible()
  await card.getByRole('button', { name: 'Deny' }).click()
  await expect(win.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0)

  // A recorder of our own: no microphone, no whisper.
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('voice:status')
    ipcMain.handle('voice:status', () => ({ ready: true }))
  })
  await win.evaluate(() => {
    const g = window as unknown as { recording: boolean }
    navigator.mediaDevices.getUserMedia = async () => new MediaStream()
    window.MediaRecorder = class {
      state = 'inactive'
      mimeType = 'audio/webm'
      onstop?: () => void
      start(): void {
        this.state = 'recording'
        g.recording = true
      }
      stop(): void {
        this.state = 'inactive'
        g.recording = false
        this.onstop?.()
      }
    } as unknown as typeof MediaRecorder
  })
  const recording = (): Promise<boolean> => win.evaluate(() => (window as unknown as { recording: boolean }).recording)
  await box(win).focus()
  const modifier = process.platform === 'darwin' ? 'Alt' : 'Control'
  await win.keyboard.down(modifier)
  await win.keyboard.down('Space')
  await expect.poll(recording).toBe(true)
  const second = await asks()
  expect(await recording()).toBe(true)
  await win.keyboard.down('Space') // held: it repeats
  await win.keyboard.up('Space')
  await win.keyboard.up(modifier)
  await expect.poll(recording).toBe(false)
  await expect(allowDialog(win)).toBeVisible()
  second.close()
  await expect(allowDialog(win)).toHaveCount(0)
  await expect(box(win)).toBeFocused()
})

test('the request ends by itself at 360x480: a click meant for it does not reach the approval underneath, nor Enter the draft', async () => {
  const r = await launch()
  const { win } = r
  await openInWindow(r)
  await win.evaluate(() => window.pi.setRemote!(true))
  await win.setViewportSize({ width: 360, height: 480 })
  await send(win, 'select: go')
  const card = win.getByRole('dialog', { name: 'Allow bash: rm -rf build?' })
  await expect(card).toBeVisible()
  const allow = card.getByRole('button', { name: 'Allow for session' })

  /** A request that is up, with the mouse where the card's Allow is, on the dialog. Ending it waits until it is gone. */
  const upOverAllow = async (): Promise<{ end: () => Promise<void> }> => {
    const code = JSON.parse((await win.evaluate(() => window.pi.remotePairingCode!())).qr) as PairingCode
    const client = await connect(r)
    void askToPair(client, code.code, 'Test iPhone')
    await expect(allowDialog(win).getByRole('button', { name: 'Allow' })).toBeEnabled()
    const [over, under] = [(await allowDialog(win).boundingBox())!, (await allow.boundingBox())!]
    const x = under.x + under.width / 2
    const y = Math.max(over.y, under.y) + 3
    expect(y, 'the dialog lies over the card').toBeLessThan(Math.min(over.y + over.height, under.y + under.height))
    await win.mouse.move(x, y)
    return {
      end: async () => {
        // Watching first, then the phone goes: the other way round the dialog can be gone before anyone looks.
        await win.evaluate(() => {
          const up = (): boolean => [...document.querySelectorAll('[role=alertdialog]')].some((d) => d.textContent?.includes('to control OPM Desktop'))
          const g = window as unknown as { gone: Promise<void> }
          g.gone = new Promise((done) => {
            new MutationObserver((_m, o) => {
              if (up()) return
              o.disconnect()
              done()
            }).observe(document.body, { childList: true, subtree: true })
          })
        })
        client.close()
        await win.evaluate(() => (window as unknown as { gone: Promise<void> }).gone)
      }
    }
  }

  // Pressed on the dialog, let go on the card long after.
  const held = await upOverAllow()
  await win.mouse.down()
  await held.end()
  await win.waitForTimeout(700)
  await win.mouse.up()
  await win.waitForTimeout(300)
  await expect(card).toBeVisible()

  // Clicks just after the end, and one once that is over; Enter waits too, and the rest of the typing arrives.
  await box(win).fill('half')
  const sent = messages(r).length
  const { end } = await upOverAllow()
  await end()
  const ended = Date.now()
  for (const later of [0, 100, 300]) {
    await win.waitForTimeout(Math.max(0, ended + later - Date.now()))
    await win.mouse.down()
    await win.mouse.up()
  }
  await win.keyboard.press('Enter')
  const took = Date.now() - ended
  await win.keyboard.type(' a draft')
  await win.waitForTimeout(600)
  expect(took, 'all of it within the 500 ms').toBeLessThan(500)
  await expect(card).toBeVisible()
  await expect(box(win)).toHaveValue('half a draft')
  expect(messages(r)).toHaveLength(sent)
  await win.mouse.down()
  await win.mouse.up()
  await expect(card).toHaveCount(0)
})

test('360 px wide before the app has heard of it: the conversation has the width, not the sidebar', async () => {
  const r = await launch()
  const { win } = r
  // As on a slow computer that draws nothing: a page hears of a new size only with its next frame.
  await win.addInitScript(() => {
    const add = window.addEventListener.bind(window) as (...a: unknown[]) => void
    window.addEventListener = (type: string, ...rest: unknown[]) => (type === 'resize' ? undefined : add(type, ...rest))
    MediaQueryList.prototype.addEventListener = () => {}
  })
  await win.reload()
  await openInWindow(r)
  await win.setViewportSize({ width: 360, height: 480 })
  await send(win, 'select: go')
  const card = win.getByRole('dialog', { name: 'Allow bash: rm -rf build?' })
  await expect(card).toBeVisible()
  await expect(win.locator('[data-layout]')).toHaveAttribute('data-layout', 'wide') // it still hasn't
  expect((await card.boundingBox())!.width).toBeGreaterThan(300)
  for (const name of ['Allow once', 'Allow for session', 'Deny']) await expect(card.getByRole('button', { name })).toBeInViewport({ ratio: 1 })
  // The same with the right pane open. Its button is in the rail, which isn't there at this size.
  await win.setViewportSize({ width: 1200, height: 480 })
  await win.getByRole('button', { name: 'Show right pane' }).click()
  await expect(win.locator('[data-pane="open"]')).toHaveCount(1)
  await win.setViewportSize({ width: 360, height: 480 })
  const { x, width } = (await card.boundingBox())!
  expect(width).toBeGreaterThan(300)
  expect(x + width).toBeLessThanOrEqual(360)
})

test('the phone answers one approval while the owner clicks on it: the click does not approve the next one', async () => {
  const r = await launch({ twice: true })
  const { win } = r
  await openInWindow(r)
  const client = await pairByHand(r, 'Test iPhone')
  await settings(win).press('Escape')
  await expect(settings(win)).toHaveCount(0)
  await send(win, 'select: go')
  const [first, next] = ['ls', 'rm -rf build?'].map((c) => win.getByRole('dialog', { name: `Allow bash: ${c}`, exact: true }))
  await expect(first.getByRole('button', { name: 'Allow once' })).toBeEnabled()
  const at = (await first.getByRole('button', { name: 'Allow once' }).boundingBox())!
  await win.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
  const { sessions } = ok<{ sessions: RemoteSession[] }>(await client.request('sessions'))
  const session = sessions.find((s) => s.open)!.id
  const from = client.pushes.length
  ok(await client.request('watch', { session }))
  const ls = (p: RemotePush): string | undefined => (p.t === 'snapshot' ? p.dialogs.find((d) => d.title === 'Allow bash: ls')?.id : undefined)
  const dialog = ls(await client.waitFor((p) => ls(p) !== undefined, 5000, from))!

  // Pressed on the first, which goes; clicks just after it; and the first press lets go long after.
  await win.mouse.down()
  await win.evaluate(() => {
    const g = window as unknown as { next: Promise<void> }
    g.next = new Promise((done) => {
      new MutationObserver((_m, o) => {
        if (!document.querySelector('[role=dialog]')?.textContent?.includes('rm -rf')) return
        o.disconnect()
        done()
      }).observe(document.body, { childList: true, subtree: true })
    })
  })
  ok(await client.request('answer', { session, dialog, answer: { value: 'Allow once' } }))
  await win.evaluate(() => (window as unknown as { next: Promise<void> }).next)
  const came = Date.now()
  await win.mouse.up()
  for (const later of [100, 300]) {
    await win.waitForTimeout(Math.max(0, came + later - Date.now()))
    await win.mouse.down()
    await win.mouse.up()
  }
  expect(Date.now() - came, 'all of it within the 500 ms').toBeLessThan(500)
  await expect(next, 'not approved').toBeVisible()
  const under = (await next.getByRole('button', { name: 'Allow once' }).boundingBox())!
  expect(Math.abs(under.x - at.x) + Math.abs(under.y - at.y), 'the same button in the same place').toBeLessThan(2)
  await win.waitForTimeout(600)
  await expect(next).toBeVisible()
  await expect(win.getByText('Extension UI answer')).toHaveCount(0)

  await win.mouse.down() // a click of its own
  await win.mouse.up()
  await expect(win.getByText('Extension UI answer: value=Allow once.')).toBeVisible()
  expect(r.errors).toEqual([])
})

test('Enter or Space held from before an approval, then Tab to Allow once, approves nothing; a fresh press does', async () => {
  const r = await launch()
  const { win } = r
  await openInWindow(r)
  const card = win.getByRole('dialog', { name: 'Allow bash: rm -rf build?', exact: true })
  const allow = card.getByRole('button', { name: 'Allow once' })
  for (const held of ['Enter', 'Space']) {
    await box(win).fill('select: go')
    await box(win).focus()
    await win.keyboard.down(held) // Enter sends it; Space only types
    if (held === 'Space') await win.keyboard.press('Enter')
    await expect(card).toBeFocused()
    await win.keyboard.press('Tab')
    await expect(allow).toBeFocused()
    await win.keyboard.down(held) // the key repeats, in the card's first half second or right after it
    await expect(allow).toBeEnabled()
    await win.keyboard.down(held) // and after it
    await win.keyboard.down(held)
    await win.keyboard.up(held)
    await win.waitForTimeout(300)
    await expect(allow, `${held} approved it`).toBeFocused()
    await expect(win.getByText('Extension UI answer: value=Allow once.')).toHaveCount(held === 'Enter' ? 0 : 1)
    await win.keyboard.press(held)
    await expect(win.getByText('Extension UI answer: value=Allow once.')).toHaveCount(held === 'Enter' ? 1 : 2)
    await expect(win.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0)
  }
  expect(r.errors).toEqual([])
})

test("a phone's session appears without taking the window over; approvals can be answered from either side", async () => {
  const r = await launch({ level: 'auto-edit' })
  const { win } = r
  const folder = await openInWindow(r)
  await send(win, 'hi')
  await expect(win.getByText('All done: the folder has a README and a src directory.')).toBeVisible()
  const client = await pairByHand(r, 'Test iPhone')
  await settings(win).press('Escape')
  await expect(settings(win)).toHaveCount(0)

  // The phone starts one, with a model of its own, while a draft is being typed here.
  await box(win).fill('my draft')
  const active = win.locator('[data-row][aria-current="true"]')
  const mine = await active.innerText()
  const { folders } = ok<{ folders: RemoteFolder[] }>(await client.request('folders'))
  const { models, current } = ok<{ models: RemoteModel[]; current?: string }>(await client.request('models'))
  const other = models.find((m) => m.id !== current)!
  const { session } = ok<{ session: string }>(await client.request('start', { folder: folders.find((f) => f.name === basename(folder))!.id }))
  ok(await client.request('watch', { session }))
  ok(await client.request('send', { session, text: 'select: from the phone', mode: 'prompt' }))
  const asked = await client.waitFor((p) => p.t === 'update' && p.ops.some((o) => o.op === 'dialog'))
  await expect(rows(win)).toHaveCount(2)
  expect(await active.innerText()).toBe(mine)
  await expect(box(win)).toBeFocused()
  await expect(box(win)).toHaveValue('my draft')
  // It had the window's level before the phone's first message, and never another one.
  const levels = messages(r).filter((m) => m.startsWith('/opm-permissions'))
  expect(new Set(levels)).toEqual(new Set(['/opm-permissions auto-edit']))
  expect(messages(r).indexOf('select: from the phone')).toBeGreaterThan(messages(r).indexOf('hi') + 1)

  // Opened here it is the same session, not a second copy: its question is up, and the window answers it.
  const dialogs = (p: RemotePush): string[] => (p.t === 'update' ? p.ops.flatMap((o) => (o.op === 'dialog' ? [o.dialog.id] : [])) : [])
  await rows(win).and(win.locator(':not([aria-current="true"])')).click()
  const card = win.getByRole('dialog', { name: 'Allow bash: rm -rf build?' })
  await expect(card).toBeVisible()
  await win.screenshot({ path: 'test-results/screens/remote-session-light.png' })
  const from = client.pushes.length
  await card.getByRole('button', { name: 'Deny' }).click()
  await client.waitFor((p) => p.t === 'update' && p.ops.some((o) => o.op === 'state' && o.state.status === 'idle'), 10_000, from)
  await expect(card).toHaveCount(0)

  // The model the phone picks shows in the picker.
  ok(await client.request('setModel', { session, model: other.id }))
  await expect(win.getByRole('button', { name: `Model: ${other.name}` })).toBeVisible()

  // The next one is answered on the phone, and goes away here.
  const next = client.pushes.length
  await send(win, 'select: again')
  await expect(card).toBeVisible()
  const update = await client.waitFor((p) => dialogs(p).length > 0, 5000, next)
  expect(dialogs(update)[0]).not.toBe(dialogs(asked)[0])
  ok(await client.request('answer', { session, dialog: dialogs(update)[0], answer: { value: 'Deny' } }))
  await expect(card).toHaveCount(0)
  await expect(box(win)).toBeFocused()
  const { sessions } = ok<{ sessions: RemoteSession[] }>(await client.request('sessions'))
  expect(sessions.filter((s) => s.open)).toHaveLength(2)
  await expect(rows(win)).toHaveCount(2)
  expect(r.errors).toEqual([])
})

test('Fork and Clone give the new Pi session the saved level before anything the composer sends', async () => {
  const r = await launch({ level: 'full' })
  const { win } = r
  await openInWindow(r)
  await send(win, 'hi')
  await expect(win.getByText('All done: the folder has a README and a src directory.')).toBeVisible()
  await send(win, '/clone')
  await expect(win.getByText('Cloned. The original is still in the sidebar.')).toBeVisible()
  await send(win, 'after the clone')
  await expect.poll(() => messages(r).slice(-2)).toEqual(['/opm-permissions full', 'after the clone'])
  await expect(win.getByRole('button', { name: 'Stop' })).toHaveCount(0)
  await send(win, '/fork')
  await win.getByRole('listbox', { name: 'Fork from a message' }).getByRole('option', { name: 'after the clone' }).click()
  await expect(box(win)).toHaveValue('after the clone')
  await box(win).press('Enter')
  await expect.poll(() => messages(r).slice(-2)).toEqual(['/opm-permissions full', 'after the clone'])
  expect(messages(r).filter((m) => m.startsWith('/opm-permissions') && !m.endsWith(' full'))).toEqual([])
  expect(r.errors).toEqual([])
})
