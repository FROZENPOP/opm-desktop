// Remote control as the person at the computer sees it, against the real server on 127.0.0.1: Settings > Remote
// control, the QR code, the Allow dialog, sessions and answers that come from a phone, and the permission level.
// The server's own side is remote.spec.ts.
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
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
async function launch({ level, port }: { level?: string; port?: number } = {}): Promise<Rig> {
  const dir = temp()
  if (port === undefined) {
    const free = await listen(0)
    port = free.port
    await new Promise((done) => free.server.close(done))
  }
  const log = join(dir, 'messages.jsonl')
  const app = await electron.launch({
    args: [resolve('out/main/index.js'), `--user-data-dir=${join(dir, 'profile')}`],
    env: {
      ...process.env,
      OPM_PI_BIN: `node "${resolve('test/fake-pi/fake-pi.mjs')}"`,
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

// ---- A QR reader (ISO/IEC 18004), for what the window draws: byte mode, error level M, versions 1 to 10. ----

/** Per version, at level M: error-correction bytes per block, then the data bytes of each block. */
const BLOCKS: [ecc: number, ...data: number[]][] = [
  [10, 16], [16, 28], [26, 44], [18, 32, 32], [24, 43, 43], [16, 27, 27, 27, 27], [18, 31, 31, 31, 31],
  [22, 38, 38, 39, 39], [22, 36, 36, 36, 37, 37], [26, 43, 43, 43, 43, 44]
]
const ALIGN = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]]
const MASKS: ((y: number, x: number) => boolean)[] = [
  (y, x) => (y + x) % 2 === 0,
  (y) => y % 2 === 0,
  (_y, x) => x % 3 === 0,
  (y, x) => (y + x) % 3 === 0,
  (y, x) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0,
  (y, x) => ((y * x) % 2) + ((y * x) % 3) === 0,
  (y, x) => (((y * x) % 2) + ((y * x) % 3)) % 2 === 0,
  (y, x) => (((y + x) % 2) + ((y * x) % 3)) % 2 === 0
]

function readQr(dark: boolean[][]): string {
  const n = dark.length
  const version = (n - 17) / 4
  if (!Number.isInteger(version) || version < 1 || version > 10) throw new Error(`not a QR code: ${n} modules`)
  const near = (y: number, x: number, cy: number, cx: number): boolean => Math.abs(y - cy) <= 2 && Math.abs(x - cx) <= 2
  const centres = ALIGN[version - 1]
  const fixed = (y: number, x: number): boolean =>
    (y < 9 && x < 9) || (y < 9 && x >= n - 8) || (y >= n - 8 && x < 9) || y === 6 || x === 6 ||
    (version >= 7 && ((y < 6 && x >= n - 11) || (x < 6 && y >= n - 11))) ||
    centres.some((cy, i) => centres.some((cx, j) => {
      const last = centres.length - 1
      return !((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) && near(y, x, cy, cx)
    }))
  // Format: the first five bits beside the top-left finder, less their own mask: two for the level, three for the mask.
  const format = [0, 1, 2, 3, 4].reduce((v, x) => (v << 1) | Number(dark[8][x]), 0) ^ 0b10101
  expect(format >> 3, 'error level M').toBe(0)
  const mask = MASKS[format & 7]
  const bits: number[] = []
  let up = true
  for (let right = n - 1; right > 0; right -= 2) {
    if (right === 6) right--
    for (let i = 0; i < n; i++) {
      const y = up ? n - 1 - i : i
      for (const x of [right, right - 1]) if (!fixed(y, x)) bits.push(Number(dark[y][x] !== mask(y, x)))
    }
    up = !up
  }
  const words = Array.from({ length: Math.floor(bits.length / 8) }, (_, i) => parseInt(bits.slice(i * 8, i * 8 + 8).join(''), 2))
  const [, ...sizes] = BLOCKS[version - 1]
  const blocks: number[][] = sizes.map(() => [])
  let at = 0
  for (let i = 0; i < Math.max(...sizes); i++) for (const [b, size] of sizes.entries()) if (i < size) blocks[b].push(words[at++])
  const data = blocks.flat().map((w) => w.toString(2).padStart(8, '0')).join('')
  expect(data.slice(0, 4), 'byte mode').toBe('0100')
  const lengthBits = version < 10 ? 8 : 16
  const length = parseInt(data.slice(4, 4 + lengthBits), 2)
  const from = 4 + lengthBits
  return new TextDecoder('utf-8', { fatal: true }).decode(
    Uint8Array.from({ length }, (_, i) => parseInt(data.slice(from + i * 8, from + i * 8 + 8), 2))
  )
}

/** Reads the code from the pixels on screen, as a camera would, and checks that it is dark on white with its margin. */
async function scan(win: Page): Promise<string> {
  await expect(qr(win)).toBeVisible()
  await qr(win).scrollIntoViewIfNeeded()
  const png = await qr(win).locator('..').screenshot() // with the white margin
  const { size, light, lum } = await win.evaluate(async (b64) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))]))
    const c = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!
    c.drawImage(bitmap, 0, 0)
    const { data, width } = c.getImageData(0, 0, bitmap.width, bitmap.height)
    const lum = Array.from({ length: data.length / 4 }, (_, i) => (data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2]) / 3)
    return { size: width, light: Math.max(...lum), lum }
  }, png.toString('base64'))
  const isDark = (y: number, x: number): boolean => lum[Math.floor(y) * size + Math.floor(x)] < 128
  expect(light).toBe(255)
  // The square the dark pixels fill; a finder pattern's edge is seven modules long.
  // What is behind the card shows at its rounded corners and, when it sits between two pixels, along its edges.
  const height = lum.length / size
  const rim = (i: number, by: number): number => Number(i % size < by || i % size >= size - by) + Number(i / size < by || i / size >= height - by)
  const dark = lum.flatMap((l, i) => (l < 128 && rim(i, 2) === 0 && rim(i, size * 0.04) < 2 ? [i] : []))
  const top = Math.floor(dark[0] / size)
  const left = dark[0] % size
  let run = 0
  while (isDark(top, left + run)) run++
  const module = run / 7
  const side = Math.round((Math.floor(dark[dark.length - 1] / size) - top + 1) / module)
  expect(Math.min(top, left) / module, 'a white margin of four modules').toBeGreaterThanOrEqual(3.9)
  return readQr(Array.from({ length: side }, (_, y) => Array.from({ length: side }, (_, x) => isDark(top + (y + 0.5) * module, left + (x + 0.5) * module))))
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
