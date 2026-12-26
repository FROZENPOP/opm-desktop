// Archive in OPM Desktop's own window, and what a phone does to sessions while the window is open: the real app and the
// real server on 127.0.0.1, the fake Pi, and a folder of the test's as the Trash or Recycle Bin.
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { RemoteClient } from '../../src/main/remote/client'
import type { PairingCode, RemoteSession } from '../../src/shared/remote'

const TRASH = process.platform === 'darwin' ? 'Trash' : 'Recycle Bin'
const created: string[] = []
const apps: ElectronApplication[] = []
const clients: RemoteClient[] = []
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'opm-desktop-e2e-'))
  created.push(dir)
  return dir
}

test.afterEach(async () => {
  for (const c of clients.splice(0)) c.close()
  for (const app of apps.splice(0)) await app.close().catch(() => {})
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

const freePort = (): Promise<number> =>
  new Promise((done, fail) => {
    const s = createServer()
    s.once('error', fail)
    s.listen(0, '127.0.0.1', () => {
      const a = s.address()
      s.close(() => (typeof a === 'object' && a ? done(a.port) : fail(new Error('no port'))))
    })
  })

interface Rig {
  app: ElectronApplication
  win: Page
  dir: string
  port: number
  trash: string
  errors: string[]
}

/** Three sessions in two folders, newest first: "shop one" and "shop two" in shop, "blog one" in blog. */
function seed(dir: string): void {
  const names = [
    ['shop one', 'shop'],
    ['shop two', 'shop'],
    ['blog one', 'blog']
  ]
  mkdirSync(join(dir, 'sessions'))
  for (const [i, [name, folder]] of names.entries()) {
    const cwd = join(dir, 'work', folder)
    mkdirSync(cwd, { recursive: true })
    const time = Date.now() - (i + 1) * 3_600_000
    const at = new Date(time).toISOString()
    const lines = [
      { type: 'session', version: 3, id: `s${i}`, timestamp: at, cwd },
      { type: 'message', id: 'm1', parentId: null, timestamp: at, message: { role: 'user', content: name, timestamp: time } },
      { type: 'message', id: 'm2', parentId: 'm1', timestamp: at, message: { role: 'assistant', content: [{ type: 'text', text: `Read ${name}.` }], stopReason: 'stop', timestamp: time } }
    ]
    const file = join(dir, 'sessions', `Session-${i}.jsonl`)
    writeFileSync(file, lines.map((l) => JSON.stringify(l) + '\n').join(''))
    utimesSync(file, time / 1000, time / 1000) // the list goes by this
  }
}

const slowBy = (dir: string, ms: number): void => writeFileSync(join(dir, 'slow'), String(ms))

// Own profile, own sessions folder, the fake Pi and a stand-in for the Trash: nothing of the owner's is touched.
// With `slow`, Pi says which file it is on only after the milliseconds in <dir>/slow (see `slowBy`), and one named
// "Landed elsewhere" is on "blog one" from then on, whose messages come after `messagesMs`. One named
// "Slipped away" doesn't have that name when it is asked. A new session has a file then. A message with "on the blog"
// has it on "blog one" too, before it asks anything; while <dir>/refuse is there, Pi refuses messages, 2.5 s late.
// With <dir>/hop, an extension takes it to the `file` in it, and opm-permissions says so.
// Once <dir>/moved is there, Pi is on "blog one", by itself and without a word.
// With <dir>/told, a question comes with the `cwd` in it, as opm-permissions says it, and with the `title` in it.
async function launch(dir = temp(), slow = false, messagesMs = 0): Promise<Rig> {
  if (!existsSync(join(dir, 'sessions'))) seed(dir)
  const trash = join(dir, 'trash')
  mkdirSync(trash, { recursive: true })
  const port = await freePort()
  let pi = resolve('test/fake-pi/fake-pi.mjs')
  if (slow) {
    slowBy(dir, 0)
    const slowPi = `import { existsSync, readFileSync, rmSync } from 'node:fs'
const write = process.stdout.write.bind(process.stdout)
let moved = false
let to = ${JSON.stringify(join(dir, 'sessions', 'Session-2.jsonl'))}
setInterval(() => {
  const hop = ${JSON.stringify(join(dir, 'hop'))}
  if (!existsSync(hop)) return
  const statusText = readFileSync(hop, 'utf8')
  rmSync(hop)
  to = JSON.parse(statusText).file
  moved = true
  write(JSON.stringify({ type: 'extension_ui_request', id: 'hop', method: 'setStatus', statusKey: 'opm-folder', statusText }) + '\\n')
}, 50).unref()
process.stdout.write = (line, ...rest) => {
  if (existsSync(${JSON.stringify(join(dir, 'moved'))})) moved = true
  if (line.includes('session_info_changed') && line.includes('Landed elsewhere')) moved = true
  if (line.includes('"message_start"') && line.includes('on the blog')) moved = true
  if (line.includes('"disposition":"started"') && existsSync(${JSON.stringify(join(dir, 'refuse'))})) {
    const { id, type, command } = JSON.parse(line)
    return void setTimeout(() => write(JSON.stringify({ id, type, command, success: false, error: 'Not now.' }) + '\\n'), 2500)
  }
  if (line.includes('"extension_ui_request"') && existsSync(${JSON.stringify(join(dir, 'told'))})) {
    const { cwd, title } = JSON.parse(readFileSync(${JSON.stringify(join(dir, 'told'))}, 'utf8'))
    const statusText = JSON.stringify({ cwd })
    write(JSON.stringify({ type: 'extension_ui_request', id: 'told', method: 'setStatus', statusKey: 'opm-approval', statusText }) + '\\n')
    if (title) line = JSON.stringify({ ...JSON.parse(line), title }) + '\\n'
  }
  if (moved && line.includes('"command":"get_state"')) {
    const m = JSON.parse(line)
    m.data.sessionFile = to
    line = JSON.stringify(m) + '\\n'
  }
  if (line.includes('"command":"get_state"') && line.includes('Slipped away')) {
    const m = JSON.parse(line)
    delete m.data.sessionName
    line = JSON.stringify(m) + '\\n'
  }
  if (moved && line.includes('"command":"get_messages"')) {
    const m = JSON.parse(line)
    m.data.messages = [{ role: 'user', content: 'An old question', timestamp: 1 }]
    return void setTimeout(() => write(JSON.stringify(m) + '\\n'), ${messagesMs})
  }
  const ms = line.includes('"command":"get_state"') ? Number(readFileSync(${JSON.stringify(join(dir, 'slow'))}, 'utf8')) : 0
  if (!ms) return write(line, ...rest)
  setTimeout(() => write(line, ...rest), ms)
  return true
}
await import(${JSON.stringify(pathToFileURL(pi).href)})`
    pi = join(dir, 'slow-pi.mjs')
    writeFileSync(pi, slowPi)
  }
  const app = await electron.launch({
    args: [resolve('out/main/index.js'), `--user-data-dir=${join(dir, 'profile')}`],
    env: {
      ...process.env,
      OPM_PI_BIN: `node "${pi}"`,
      ...(slow ? { FAKE_PI_EAGER_SESSION: '1' } : {}),
      PI_CODING_AGENT_SESSION_DIR: join(dir, 'sessions'),
      OPM_REMOTE_HOST: '127.0.0.1',
      OPM_REMOTE_PORT: String(port)
    }
  })
  apps.push(app)
  await app.evaluate(({ shell }, to) => {
    shell.trashItem = async (path) => {
      const { renameSync } = process.getBuiltinModule('node:fs')
      const { basename, join: at } = process.getBuiltinModule('node:path')
      renameSync(path, at(to, basename(path)))
    }
  }, trash)
  const win = await app.firstWindow()
  await win.emulateMedia({ colorScheme: null }) // follow the app's own theme
  const errors: string[] = []
  win.on('pageerror', (e) => errors.push(e.message))
  win.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && errors.push(m.text()))
  await win.setViewportSize({ width: 1100, height: 800 })
  await expect(win.getByRole('heading', { name: 'What should we work on?' })).toBeVisible()
  return { app, win, dir, port, trash, errors }
}

const sidebar = (win: Page): Locator => win.getByRole('complementary', { name: 'Sessions' })
const row = (win: Page, name: string): Locator => sidebar(win).locator('[data-row]', { hasText: name })
const group = (win: Page, name: string): Locator => sidebar(win).getByRole('region', { name })
/** Scroll bars that take up width, as on Windows; this Mac's lie over the text. */
const WIDE_BARS = '::-webkit-scrollbar { width: 15px; height: 15px }'
const box = (win: Page): Locator => win.getByRole('combobox', { name: 'Message' })
const empty = (win: Page): Locator => win.getByRole('heading', { name: 'What should we work on?' })
const undo = (win: Page): Locator => sidebar(win).getByRole('button', { name: /^Undo/ })
const inside = (win: Page, name: string): Promise<string[]> => group(win, name).locator('[data-row] > span:first-child').allInnerTexts()

async function openArchived(win: Page): Promise<void> {
  const header = group(win, 'Archived').locator('[data-folder]')
  if ((await header.getAttribute('aria-expanded')) === 'false') await header.click()
  await expect(header).toHaveAttribute('aria-expanded', 'true')
}
async function menu(win: Page, name: string): Promise<Locator> {
  await row(win, name).focus()
  await win.keyboard.press('Shift+F10')
  return sidebar(win).getByRole('menu', { name: 'Session actions' })
}
async function choose(win: Page, name: string, item: string): Promise<void> {
  await (await menu(win, name)).getByRole('menuitem', { name: item, exact: true }).click()
}
async function open(win: Page, name: string): Promise<void> {
  await row(win, name).click()
  await expect(win.getByRole('textbox', { name: 'Session name' })).toHaveValue(name)
  await expect(box(win)).toBeEnabled()
}
async function theme(r: Rig, source: 'light' | 'dark'): Promise<void> {
  await r.app.evaluate(({ nativeTheme }, s) => void (nativeTheme.themeSource = s), source)
  await expect.poll(() => r.win.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(source === 'dark')
}

class Phone {
  constructor(readonly client: RemoteClient) {}

  /** Turns remote control on and pairs, past the Allow dialog, which remote-window.spec.ts tests. */
  static async pair(r: Rig): Promise<Phone> {
    await r.win.evaluate(() => {
      window.pi.onRemotePairRequest!((req) => void window.pi.answerRemotePair!(req.id, true))
      return window.pi.setRemote!(true)
    })
    const { qr } = await r.win.evaluate(() => window.pi.remotePairingCode!())
    const client = await RemoteClient.connect(`ws://127.0.0.1:${r.port}`)
    clients.push(client)
    const phone = new Phone(client)
    await phone.ask('pair', { protocol: 1, app: '1.0', code: (JSON.parse(qr) as PairingCode).code, phone: 'Test iPhone' })
    await expect(r.win.getByRole('alertdialog')).toHaveCount(0)
    await r.win.waitForTimeout(600) // the pause after the dialog, in which clicks do nothing
    return phone
  }

  async ask<T = object>(t: string, params: object = {}): Promise<T> {
    const reply = (await this.client.request(t as 'sessions', params)) as unknown as { t: string; data?: T }
    expect(reply.t, JSON.stringify(reply)).toBe('ok')
    return reply.data ?? ({} as T)
  }

  async row(title: string): Promise<RemoteSession> {
    const { sessions } = await this.ask<{ sessions: RemoteSession[] }>('sessions')
    const s = sessions.find((x) => x.title === title)
    expect(s, title).toBeDefined()
    return s!
  }
}

test('archive by keyboard, Undo, the Archived group, search, a restart, and the message that brings it back', async () => {
  const r = await launch()
  const { win } = r
  await expect(group(win, 'Archived')).toHaveCount(0)
  await expect.poll(() => inside(win, 'shop')).toEqual(['shop one', 'shop two'])

  // By keyboard alone: the menu, Archive, and Undo has the focus.
  expect(await (await menu(win, 'shop one')).getByRole('menuitem').allInnerTexts()).toEqual(['Rename', 'Archive', 'Move to folder…', 'Delete'])
  await win.keyboard.press('ArrowDown')
  await win.keyboard.press('Enter')
  await expect(undo(win)).toBeFocused()
  await expect.poll(() => inside(win, 'shop')).toEqual(['shop two'])
  await expect(group(win, 'Archived').getByRole('button')).toHaveText(/^Archived\s*1$/)
  await win.keyboard.press('Enter')
  await expect(row(win, 'shop one')).toBeFocused()
  await expect.poll(() => inside(win, 'shop')).toEqual(['shop one', 'shop two'])
  await expect(group(win, 'Archived')).toHaveCount(0)
  await expect(undo(win)).toHaveCount(0)

  // One in front, with a draft: the empty state. Undo goes after 6 s; the group is the last one, closed.
  await open(win, 'shop one')
  await box(win).fill('not sent yet')
  await choose(win, 'shop one', 'Archive')
  await expect(empty(win)).toBeVisible()
  await expect(undo(win)).toBeVisible()
  await win.waitForTimeout(5000)
  await expect(undo(win)).toBeVisible()
  await expect(undo(win)).toHaveCount(0, { timeout: 2500 })
  await expect(sidebar(win).getByRole('region').last()).toHaveAccessibleName('Archived')
  await expect(row(win, 'shop one')).toHaveCount(0)
  await sidebar(win).getByRole('searchbox').fill('one')
  await expect.poll(() => inside(win, 'blog')).toEqual(['blog one'])
  await expect.poll(() => inside(win, 'Archived')).toEqual(['shop one'])
  await sidebar(win).getByRole('searchbox').fill('')

  // Opened to read, it stays there, with its draft; the message brings it back.
  await openArchived(win)
  await open(win, 'shop one')
  await expect(box(win)).toHaveValue('not sent yet')
  await expect.poll(() => inside(win, 'Archived')).toEqual(['shop one'])
  await box(win).press('Enter')
  await expect(group(win, 'Archived')).toHaveCount(0)
  await expect.poll(() => inside(win, 'shop')).toEqual(['shop one', 'shop two'])
  await expect(win.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0)

  await choose(win, 'blog one', 'Archive')
  await expect(group(win, 'Archived')).toBeVisible()
  expect(r.errors).toEqual([])
  await r.app.close()
  const again = await launch(r.dir)
  await expect(box(again.win)).toBeEnabled() // the last folder's new session, which takes the focus
  await expect(group(again.win, 'Archived').getByRole('button')).toHaveAttribute('aria-expanded', 'false')
  await openArchived(again.win)
  const items = await menu(again.win, 'blog one')
  expect(await items.getByRole('menuitem').allInnerTexts()).toEqual(['Rename', 'Unarchive', 'Delete'])
  await items.getByRole('menuitem', { name: 'Unarchive' }).click()
  await expect.poll(() => inside(again.win, 'blog')).toEqual(['blog one'])
  await expect(row(again.win, 'blog one')).toBeFocused()
})

test('a session that works or waits for an answer cannot be archived; a refusal says why and changes nothing', async () => {
  const r = await launch()
  const { win } = r
  await open(win, 'shop one')
  for (const text of ['slow: go', 'select: go']) {
    await box(win).fill(text)
    await box(win).press('Enter')
    if (text.startsWith('select')) await expect(win.getByRole('dialog', { name: /^Allow bash/ })).toBeVisible()
    const item = (await menu(win, 'shop one')).getByRole('menuitem', { name: /^Archive/ })
    await expect(item).toHaveText(/Stop it first/)
    await expect(item).toBeDisabled()
    if (text.startsWith('select')) await win.screenshot({ path: 'test-results/screens/archive-off.png' })
    await item.focus()
    await win.keyboard.press('Enter')
    await win.keyboard.press('Escape')
    await win.getByRole('button', { name: 'Stop', exact: true }).click()
    await expect(win.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0)
  }
  await expect(group(win, 'Archived')).toHaveCount(0)

  // Main can't save the list: a folder is where its file goes.
  mkdirSync(join(r.dir, 'profile', 'opm-archive.json'))
  await box(win).fill('my draft')
  await choose(win, 'shop one', 'Archive')
  await expect(sidebar(win).getByRole('alert')).toHaveText(/^Couldn't archive “shop one”: .+/)
  await expect(box(win)).toHaveValue('my draft')
  await expect(box(win)).toBeEnabled()
  await expect.poll(() => inside(win, 'shop')).toEqual(['shop one', 'shop two'])
  await expect(undo(win)).toHaveCount(0)
})

test('a Pi that is slow to answer: the row says what is going on and takes no second press; one that never answers is a refusal', async () => {
  const r = await launch(temp(), true)
  const { win } = r
  await win.evaluate(() => {
    const seen: string[] = ((window as unknown as { seen: string[] }).seen = [])
    window.pi.onSessionChanged!((c) => void seen.push(c.what))
  })
  await open(win, 'shop one')
  slowBy(r.dir, 1500) // main asks twice: before it saves the mark, and before it closes the Pi
  await choose(win, 'shop one', 'Archive')
  await expect(row(win, 'shop one')).toContainText('Archiving…')
  await expect(row(win, 'shop one')).toBeFocused()
  await expect(row(win, 'shop one')).toBeDisabled()
  await win.keyboard.press('Shift+F10')
  await expect(sidebar(win).getByRole('menu')).toHaveCount(0)
  for (const source of ['light', 'dark'] as const) {
    await theme(r, source)
    await win.screenshot({ path: `test-results/screens/archive-slow-${source}.png` })
  }
  await expect(undo(win)).toBeFocused({ timeout: 10_000 })
  await expect(empty(win)).toBeVisible()
  await win.keyboard.press('Enter')
  await expect.poll(() => inside(win, 'shop')).toEqual(['shop one', 'shop two'])

  slowBy(r.dir, 0)
  await open(win, 'shop one')
  await box(win).fill('my draft')
  slowBy(r.dir, 60_000)
  await choose(win, 'shop one', 'Archive')
  await expect(sidebar(win).getByRole('alert')).toHaveText(/^Couldn't archive “shop one”: Pi didn't say which session it is on/, { timeout: 10_000 })
  await expect(row(win, 'shop one')).toBeEnabled()
  await expect(row(win, 'shop one')).not.toContainText('Archiving…')
  await expect(box(win)).toHaveValue('my draft')
  await expect(undo(win)).toHaveCount(0)
  await expect(group(win, 'Archived')).toHaveCount(0)
  expect(await win.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual(['archived']) // one press, one archive
  expect(r.errors).toEqual([])
})

test('a message sent while a slow archive waits, its run over in time: the session is in its folder, and nothing says Archived', async () => {
  const r = await launch(temp(), true)
  const { win } = r
  await open(win, 'shop one')
  slowBy(r.dir, 3000)
  await choose(win, 'shop one', 'Archive')
  await box(win).fill('hi')
  await box(win).press('Enter')
  const alert = sidebar(win).getByRole('alert')
  await expect(alert).toHaveText(/^Couldn't archive “shop one”: It was brought back at once, by a message/, { timeout: 15_000 })
  await expect(empty(win)).toBeVisible() // its Pi is closed all the same
  await expect.poll(() => inside(win, 'shop')).toEqual(['shop one', 'shop two'])
  await expect(group(win, 'Archived')).toHaveCount(0)
  await expect(undo(win)).toHaveCount(0)
  expect(r.errors).toEqual([])
})

test('a new name stays when the answer to an older rename, or the news of a phone\'s, comes after it', async () => {
  const r = await launch()
  const { app, win } = r
  // Main's answer to "Older", and its news of the phone's name, wait until the test lets them go.
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    const late: (() => void)[] = []
    Object.assign(globalThis, { late })
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => Promise<unknown>> })._invokeHandlers
    const rename = handlers.get('sessions:rename')!
    handlers.set('sessions:rename', async (...a) => {
      const answer = await rename(...a)
      if (a[2] === 'Older') await new Promise<void>((go) => late.push(go))
      return answer
    })
    const web = BrowserWindow.getAllWindows()[0].webContents
    const tell = web.send.bind(web)
    web.send = (channel, ...a) => (channel === 'sessions:changed' ? void late.push(() => tell(channel, ...a)) : tell(channel, ...a))
  })
  const letGo = async (): Promise<void> => {
    await expect.poll(() => app.evaluate(() => (globalThis as unknown as { late: unknown[] }).late.length)).toBe(1)
    await app.evaluate(() => (globalThis as unknown as { late: (() => void)[] }).late.splice(0).forEach((go) => go()))
    await win.waitForTimeout(300) // nothing should change, so there is nothing to wait for
  }
  const title = win.getByRole('main').getByRole('textbox', { name: 'Session name' })
  const rename = async (name: string): Promise<void> => {
    await title.fill(name)
    await title.press('Enter')
    await expect(title).toHaveValue(name)
    await expect(row(win, name)).toBeVisible()
  }
  await open(win, 'shop one')
  await rename('Older')
  await rename('Newer')
  await letGo()
  await expect(title).toHaveValue('Newer')
  await expect(row(win, 'Newer')).toBeVisible()

  const phone = await Phone.pair(r)
  const { id } = await phone.row('Newer')
  await phone.ask('rename', { session: id, name: 'From the phone' })
  await expect(title).toHaveValue('From the phone')
  await rename('Newest')
  await letGo()
  await expect(title).toHaveValue('Newest')
  await expect(row(win, 'Newest')).toBeVisible()
  expect(r.errors).toEqual([])
})

test("a rename that lands on another conversation says so, and the window shows that one's name on its own row", async () => {
  const r = await launch(temp(), true)
  const { win } = r
  await open(win, 'shop one')
  await box(win).fill('only for shop one')
  const title = win.getByRole('main').getByRole('textbox', { name: 'Session name' })
  await title.fill('Landed elsewhere')
  await title.press('Enter')
  await expect(win.getByText(/Couldn't rename: This session went on in another conversation just then/)).toBeVisible()
  await expect.poll(() => inside(win, 'blog')).toEqual(['Landed elsewhere'])
  expect(await inside(win, 'shop')).toEqual(['shop one', 'shop two'])
  await expect(win.getByRole('log')).toContainText('An old question')
  await expect(win.getByText("Pi went on in another conversation, which is shown here now. The message you hadn't sent is still with the one before.")).toBeVisible()
  await expect(box(win)).toHaveValue('')
  await theme(r, 'light')
  await win.screenshot({ path: 'test-results/screens/went-on-light.png' })
  await win.setViewportSize({ width: 360, height: 600 })
  await theme(r, 'dark')
  await win.screenshot({ path: 'test-results/screens/went-on-phone-dark.png' })
  await win.setViewportSize({ width: 1100, height: 800 })
  await open(win, 'shop one')
  await expect(box(win)).toHaveValue('only for shop one')
  await expect(win.getByRole('log')).toContainText('Read shop one.')
  expect(r.errors).toEqual([])
})

test('a rename that did not stick says so, and the title and the row are as before', async () => {
  const r = await launch(temp(), true)
  const { win } = r
  await open(win, 'shop one')
  await box(win).fill('half a thought')
  const title = win.getByRole('main').getByRole('textbox', { name: 'Session name' })
  await title.fill('Slipped away')
  await title.press('Enter')
  await expect(win.getByText(/Couldn't rename: This session doesn't have the new name/)).toBeVisible()
  await expect(title).toHaveValue('shop one')
  await expect.poll(() => inside(win, 'shop')).toEqual(['shop one', 'shop two'])
  await expect(box(win)).toHaveValue('half a thought')
  await expect(win.getByText('Pi went on in another conversation')).toHaveCount(0)
  expect(r.errors).toEqual([])
})

test('a delete refused because another open session stays silent names that one, and keeps the file and the unsent message', async () => {
  const r = await launch(temp(), true)
  const { win } = r
  await open(win, 'shop one')
  await open(win, 'shop two')
  await box(win).fill('half a thought')
  slowBy(r.dir, 20_000)
  await choose(win, 'shop two', 'Delete')
  await sidebar(win).getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(sidebar(win).getByRole('alert')).toHaveText(/Nothing was changed: “shop one” doesn't answer/, { timeout: 15_000 })
  slowBy(r.dir, 0)
  expect(readdirSync(r.trash)).toEqual([])
  expect(await inside(win, 'shop')).toEqual(['shop one', 'shop two'])
  await expect(win.getByRole('main').getByRole('textbox', { name: 'Session name' })).toHaveValue('shop two') // not closed
  await expect(box(win)).toBeEnabled()
  await expect(box(win)).toHaveValue('half a thought')
  await choose(win, 'shop two', 'Delete')
  await sidebar(win).getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(empty(win)).toBeVisible()
  await expect.poll(() => inside(win, 'shop')).toEqual(['shop one'])
  expect(readdirSync(r.trash)).toEqual(['Session-1.jsonl'])
  expect(r.errors).toEqual([])
})

test('an approval names the folder its command runs in: the new one after Pi went on elsewhere, and none that is not known', async () => {
  const r = await launch(temp(), true)
  const { win } = r
  const folder = win.getByTestId('session-folder')
  const [shop, blog] = ['shop', 'blog'].map((f) => join(r.dir, 'work', f))
  const card = win.getByRole('dialog', { name: /^Allow bash/ })
  const pictures = async (name: string): Promise<void> => {
    for (const source of ['light', 'dark'] as const) {
      await theme(r, source)
      await win.setViewportSize({ width: 1100, height: 800 })
      await win.screenshot({ path: `test-results/screens/folder-${name}-${source}.png` })
      await win.setViewportSize({ width: 360, height: 640 })
      await win.screenshot({ path: `test-results/screens/folder-${name}-phone-${source}.png` })
    }
    await win.setViewportSize({ width: 1100, height: 800 })
  }
  await open(win, 'shop one')
  await expect(folder).toHaveText(shop)
  await box(win).fill('select: here')
  await box(win).press('Enter')
  await expect(card).toContainText(`In ${shop}`)
  await pictures('known')
  await win.waitForTimeout(600) // the card's buttons do nothing at first
  await card.getByRole('button', { name: 'Allow once' }).click()
  await expect(card).toHaveCount(0)
  await expect(win.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0)

  // Whatever the card has said since it came up.
  await win.evaluate(() => {
    const seen: string[] = ((window as unknown as { seen: string[] }).seen = [])
    new MutationObserver(() => {
      const text = document.querySelector('[role=dialog]')?.textContent
      if (text && seen.at(-1) !== text) seen.push(text)
    }).observe(document.body, { subtree: true, childList: true, characterData: true })
  })
  await box(win).fill('select: on the blog')
  await box(win).press('Enter')
  await expect(card).toContainText(`In ${blog}`)
  await expect(folder).toHaveText(blog)
  await expect(win.getByRole('log')).toContainText('An old question')
  expect((await win.evaluate(() => (window as unknown as { seen: string[] }).seen)).filter((t) => t.includes(shop))).toEqual([])
  await win.waitForTimeout(600)
  await card.getByRole('button', { name: 'Allow once' }).click()
  await expect(win.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0)

  // Pi doesn't say where it is for 12 s; main asks for 5.
  slowBy(r.dir, 12_000)
  await box(win).fill('select: again')
  await box(win).press('Enter')
  await expect(card).toContainText('Folder not known', { timeout: 9000 })
  await expect(folder).toHaveText('Folder not known')
  expect(await card.innerText()).not.toContain(blog)
  slowBy(r.dir, 0)
  await pictures('unknown')
  await expect(folder).toHaveText(blog, { timeout: 12_000 }) // once it is known again
  await expect(card).toContainText('Folder not known') // it wasn't when this was asked
  await card.getByRole('button', { name: 'Allow once' }).click()
  await expect(win.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0)

  // Pi itself says where the command runs: another folder than the session's file names.
  const told = join(r.dir, 'work', 'told')
  writeFileSync(join(r.dir, 'told'), JSON.stringify({ cwd: told }))
  await box(win).fill('select: there')
  await box(win).press('Enter')
  await expect(card).toContainText(`In ${told}`)
  await expect(folder).toHaveText(told)
  expect(r.errors).toEqual([])
})

for (const zoom of [1, 1.5, 2])
test(`an approval at 360x480, zoom ${zoom}: a long command and folder can be read whole, and every button reached and clicked`, async () => {
  const r = await launch(temp(), true)
  const { app, win } = r
  await open(win, 'shop one')
  const card = win.getByRole('dialog', { name: /^Allow bash/ })
  const command = `Allow bash: echo אבג; ${Array.from({ length: 30 }, (_, i) => `echo ${i} >> notes.txt`).join(' && ')}`
  const folders = [
    `/${'x'.repeat(249)}`,
    `/C:\\Users\\Some One\\${'My Documents\\'.repeat(20)}`.slice(0, 250),
    `/home/אבג/مرحبا\\דהו/\u202eppa/efas\u202c/evil\n/ok`
  ]
  await win.addStyleTag({ content: WIDE_BARS })
  await win.setViewportSize({ width: 360, height: 480 })
  await app.evaluate(({ BrowserWindow }, z) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(z), zoom)
  for (const [m, cwd] of folders.entries()) {
    writeFileSync(join(r.dir, 'told'), JSON.stringify({ cwd, title: command }))
    await box(win).fill(`select: ${m}`)
    await box(win).press('Enter')
    await expect(card).toBeVisible()
    const where = `zoom ${zoom}, folder ${m}`
    if (m === 1) await win.screenshot({ path: `test-results/screens/card-long-${zoom}.png` })
    const lines = await card.locator(':scope > :first-child').evaluate((t) => t.clientHeight / parseFloat(getComputedStyle(t).lineHeight))
    expect(Math.abs((lines % 1) - 0.5), `${where}: the command ends on half a line`).toBeLessThan(0.1)
    /** Is this point of the card's `part` on screen, with nothing over it? */
    const look = (part: string, end: 'start' | 'end' | 'middle'): Promise<{ seen: boolean; at: { x: number; y: number }; far: number; is: string }> =>
      card.evaluate((c, [part, end]) => {
        const el = part === 'title' ? c.firstElementChild! : part === 'folder' ? c.querySelector('p')! : [...c.querySelectorAll('button')].find((b) => b.textContent === part)!
        const b = el.getBoundingClientRect()
        const y = end === 'start' ? b.top + 5 : end === 'end' ? b.bottom - 5 : (b.top + b.bottom) / 2
        const more = part === 'folder' && end === 'end' && el.scrollTop + el.clientHeight < el.scrollHeight - 2 // it scrolls too
        const on = document.elementFromPoint(b.left + 5, y)
        // Where a person would point to scroll to it, and how far: the folder itself when it goes on, else the card's edge.
        const card = c.getBoundingClientRect()
        const at = more && b.top < innerHeight - 10 && b.bottom > 60 ? { x: b.left + 30, y: (Math.max(b.top, 50) + Math.min(b.bottom, innerHeight)) / 2 } : { x: card.left + 7, y: (Math.max(card.top, 50) + Math.min(card.bottom, innerHeight)) / 2 }
        const inside = at.x > b.left && more
        const far = inside ? el.scrollHeight - el.clientHeight - el.scrollTop : y < 50 ? y - 60 : Math.max(20, y - innerHeight + 10)
        const is = JSON.stringify({ at, far, y, innerHeight, top: b.top, bottom: b.bottom, scroll: [el.scrollTop, el.clientHeight, el.scrollHeight], on: on?.className })
        return { seen: !more && el.contains(on), at, far, is }
      }, [part, end])
    const seen = async (part: string, end: 'start' | 'end' | 'middle'): Promise<boolean> => (await look(part, end)).seen
    expect(await seen('title', 'start'), `${where}: it starts at its beginning`).toBe(true)
    expect(await card.locator('p').evaluate((p) => p.scrollWidth <= p.clientWidth), where).toBe(true)
    for (const b of await card.getByRole('button').all()) expect(await b.evaluate((e) => e.scrollHeight <= e.clientHeight), `${where}: its text is in the button`).toBe(true)
    expect(await card.locator('p').textContent()).toBe(`In ${m === 2 ? '/home/אבג/مرحبا\\דהו/⟨U+202E⟩ppa/efas⟨U+202C⟩/evil⟨U+000A⟩/ok' : cwd}`)
    if (m === 2) {
      /** Where the first letter of each is drawn. */
      const drawn = (place: Locator, words: string[]): Promise<{ x: number; y: number }[]> =>
        place.evaluate((el, words) => {
          const letters: { node: Node; i: number }[] = []
          const all = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
          while (all.nextNode()) for (let i = 0; i < all.currentNode.textContent!.length; i++) letters.push({ node: all.currentNode, i })
          return words.map((w) => {
            const { node, i } = letters[el.textContent!.indexOf(w)]
            const at = document.createRange()
            at.setStart(node, i)
            at.setEnd(node, i + 1)
            const b = at.getBoundingClientRect()
            return { x: b.left, y: b.top + b.height / 2 }
          })
        }, words)
      const parts = ['home', 'אבג', 'مرحبا', 'דהו', 'U+202E', 'ppa', 'efas', 'U+202C', 'evil', 'U+000A', 'ok']
      for (const place of [card.locator('p'), win.getByTestId('session-folder')]) {
        const at = await drawn(place, parts)
        const wrong = parts.filter((_, i) => i > 0 && !(at[i].y > at[i - 1].y + 8 || at[i].x > at[i - 1].x))
        expect(wrong, `${where}: the parts stay in their order`).toEqual([])
        const [a, g, m1, m2] = await drawn(place, ['א', 'ג', 'م', 'ا'])
        expect([a.x > g.x, m1.x > m2.x], `${where}: a name is read as it was written`).toEqual([true, true])
      }
      const [a, g] = await drawn(card.locator(':scope > :first-child'), ['א', 'ג'])
      expect(a.x < g.x, `${where}: a command's letters stay in their order`).toBe(true)
      if (zoom === 1) await win.screenshot({ path: 'test-results/screens/card-right-to-left.png' })
    }
    // By the wheel, as a person does; the folder itself too when it goes on.
    const wheelTo = async (part: string, end: 'start' | 'end' | 'middle'): Promise<void> => {
      let steps = 0
      await expect(async () => {
        const { seen, at, far, is } = await look(part, end)
        if (!seen) {
          await win.mouse.move(at.x, at.y)
          await win.mouse.wheel(0, far * zoom)
          steps++
        }
        expect(seen, `${where}: ${part} ${end}, ${steps} turns of the wheel ${is}`).toBe(true)
      }).toPass({ timeout: 10_000, intervals: [100] })
    }
    for (const end of ['start', 'end'] as const) await wheelTo('folder', end)
    for (const name of ['Allow once', 'Allow for session', 'Deny']) await wheelTo(name, 'middle')
    if (m === 1) await win.screenshot({ path: `test-results/screens/card-long-${zoom}-buttons.png` })
    await win.waitForTimeout(600) // the card's buttons do nothing at first
    await card.getByRole('button', { name: 'Deny' }).click()
    await expect(card).toHaveCount(0)
    await expect(win.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0)
  }
  expect(r.errors).toEqual([])
})

test('an approval at 360x640: the longest path leaves the buttons of a short command in view', async () => {
  const r = await launch(temp(), true)
  const { win } = r
  await open(win, 'shop one')
  const card = win.getByRole('dialog', { name: /^Allow bash/ })
  // The longest path of a Mac leaves the buttons of a short command where they are seen at once.
  await win.setViewportSize({ width: 360, height: 640 })
  writeFileSync(join(r.dir, 'told'), JSON.stringify({ cwd: `/${'LONG NAME/'.repeat(102)}` }))
  await box(win).fill('select: at last')
  await box(win).press('Enter')
  for (const name of ['Allow once', 'Allow for session', 'Deny']) await expect(card.getByRole('button', { name })).toBeInViewport({ ratio: 1 })
  // Half a line at the end shows that there is more.
  const lines = await card.locator('p').evaluate((p) => p.clientHeight / parseFloat(getComputedStyle(p).lineHeight))
  expect(Math.abs((lines % 1) - 0.5)).toBeLessThan(0.1)
  await win.screenshot({ path: 'test-results/screens/card-1000.png' })
  expect(r.errors).toEqual([])
})

test('a command and a folder of any length: what is too long for its box scrolls with the wheel', async () => {
  const r = await launch(temp(), true)
  const { app, win } = r
  await open(win, 'shop one')
  await win.addStyleTag({ content: WIDE_BARS })
  await win.setViewportSize({ width: 360, height: 480 })
  await box(win).fill('select: go')
  await box(win).press('Enter')
  const card = win.locator('[data-card]')
  await expect(card).toBeVisible()
  for (const zoom of [1, 1.5]) {
    await app.evaluate(({ BrowserWindow }, z) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(z), zoom)
    await expect.poll(() => win.evaluate(() => innerWidth)).toBe(360 / zoom)
    for (const which of ['command', 'folder'] as const) {
      const stuck: number[] = []
      let long = 0
      // The first that are too long are the ones that can go wrong.
      for (let n = 200; n < 1200 && long < 5; n += 6) {
        // The card comes anew with this text, for the layout of the moment it appears.
        const over = await card.evaluate((c, [which, n]) => {
          const [command, folder] = [c.firstElementChild!, c.querySelector('p')!]
          c.style.display = 'none'
          void c.parentElement!.offsetWidth
          command.textContent = which === 'command' ? 'x'.repeat(n) : 'x '.repeat(300)
          folder.textContent = which === 'folder' ? 'x'.repeat(n) : 'x'.repeat(100)
          c.style.display = ''
          const el = which === 'folder' ? folder : command
          return el.scrollHeight - el.clientHeight
        }, [which, n] as const)
        if (over < 2) continue
        long++
        // A turn that comes while a slow window still draws the card can be lost; a box that is stuck never moves.
        let moved = false
        for (let turn = 0; turn < 3 && !moved; turn++) {
          const { x, y } = await card.evaluate((c, which) => {
            const el = which === 'folder' ? c.querySelector('p')! : c.firstElementChild!
            el.scrollIntoView({ block: 'start' })
            const b = el.getBoundingClientRect()
            return { x: b.left + 20, y: b.top + 30 }
          }, which)
          await win.mouse.move(x, y)
          await win.mouse.wheel(0, 8)
          moved = await card.evaluate(async (c, which) => {
            const el = which === 'folder' ? c.querySelector('p')! : c.firstElementChild!
            for (let i = 0; i < 50 && !el.scrollTop; i++) await new Promise((r) => setTimeout(r, 30))
            return el.scrollTop > 0
          }, which)
        }
        if (!moved) stuck.push(n)
      }
      expect(long).toBe(5)
      expect(stuck, `zoom ${zoom}: a ${which} of so many letters doesn't scroll`).toEqual([])
    }
  }
})

test('an open session moved to another folder keeps the message being typed, its file and its photo, and sends them there', async () => {
  const r = await launch()
  const { app, win } = r
  const to = join(r.dir, 'work', 'garden')
  mkdirSync(to)
  await app.evaluate(({ dialog }, dir) => void (dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })), to)
  const chips = win.getByRole('list', { name: 'Attachments' })
  await open(win, 'shop one')
  await box(win).fill('half a thought')
  await win.getByLabel('Attach files').setInputFiles([
    { name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('some notes') },
    { name: 'dot.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') }
  ])
  await expect(chips.getByRole('listitem')).toHaveCount(2)
  await choose(win, 'shop one', 'Move to folder…')
  await expect(win.getByTestId('session-folder')).toHaveText(to)
  await expect.poll(() => inside(win, 'garden')).toEqual(['shop one'])
  await expect(box(win)).toHaveValue('half a thought')
  await expect(box(win)).toBeFocused()
  await win.keyboard.type(' more') // goes on where it ended
  await expect(box(win)).toHaveValue('half a thought more')
  await box(win).fill('half a thought')
  await expect(chips).toContainText('notes.md')
  await expect(chips.getByRole('img', { name: 'dot.png' })).toBeVisible()
  await expect(chips.getByRole('listitem')).toHaveCount(2)
  await win.screenshot({ path: 'test-results/screens/moved-with-message.png' })
  // Nowhere else, and it is this conversation's.
  await open(win, 'shop two')
  await expect(box(win)).toHaveValue('')
  await expect(chips).toHaveCount(0)
  await open(win, 'shop one')
  await expect(box(win)).toHaveValue('half a thought')
  await box(win).press('Enter')
  await expect(win.getByRole('log')).toContainText('half a thought')
  await expect(box(win)).toHaveValue('')
  await expect(chips).toHaveCount(0)
  expect(r.errors).toEqual([])
})

test('archived after its Pi went elsewhere unseen: the archived one is what was pointed at, and that Pi is shown where it is', async () => {
  const r = await launch(temp(), true)
  const { win } = r
  await open(win, 'shop one')
  writeFileSync(join(r.dir, 'moved'), '')
  await choose(win, 'shop one', 'Archive')
  await expect.poll(() => inside(win, 'shop')).toEqual(['shop two'])
  await expect(win.getByRole('log')).toContainText('An old question')
  await openArchived(win)
  await expect.poll(() => inside(win, 'Archived')).toEqual(['shop one'])
  // It is the same Pi, and it answers.
  await box(win).fill('hello there')
  await box(win).press('Enter')
  await expect(win.getByRole('log')).toContainText('hello there')
  expect(r.errors).toEqual([])
})

test('a message sent right after /clone or a fork goes to the new conversation', async () => {
  const r = await launch(temp(), true)
  const { win } = r
  const send = async (text: string): Promise<void> => {
    await box(win).fill(text)
    await box(win).press('Escape') // the list of commands
    await box(win).press('Enter')
  }
  await open(win, 'shop one')
  slowBy(r.dir, 500)
  await send('/clone')
  await expect(box(win)).toHaveValue('')
  await send('right after the clone')
  // Pi is on the clone alone by then: a message that reaches it is saved there.
  await expect(win.getByRole('log')).toContainText('right after the clone')
  await expect(win.getByRole('button', { name: 'Send' })).toBeVisible()
  await send('/fork')
  await win.getByRole('listbox', { name: 'Fork from a message' }).getByRole('option', { name: 'right after the clone' }).click()
  await send('right after the fork')
  await expect(win.getByRole('log')).toContainText('right after the fork')
  await expect(win.getByText(/another conversation/)).toHaveCount(0)
  expect(r.errors).toEqual([])
})

test('Pi goes to another conversation in the same folder: that one is shown, with the message being typed kept for its own', async () => {
  const r = await launch(temp(), true)
  const { win } = r
  await open(win, 'shop one')
  await box(win).fill('only for shop one')
  const news = win.evaluate(() => new Promise<string | undefined>((done) => window.pi.onSessionChanged!((c) => done(c.key))))
  const next = join(r.dir, 'hop.next')
  writeFileSync(next, JSON.stringify({ cwd: join(r.dir, 'work', 'shop'), file: join(r.dir, 'sessions', 'Session-1.jsonl') }))
  renameSync(next, join(r.dir, 'hop')) // whole at once
  await expect(win.getByRole('log')).toContainText('An old question')
  await expect(win.getByRole('log')).not.toContainText('Read shop one.')
  await expect(box(win)).toHaveValue('')
  await expect(win.getByText(/^Pi went on in another conversation, which is shown here now/)).toBeVisible()
  await win.screenshot({ path: 'test-results/screens/same-folder.png' })
  // One for the conversation before, as from a window that hasn't heard of it yet: main doesn't pass it on.
  const late = await win.evaluate(([key, file]) => window.pi.send(key!, { type: 'prompt', message: 'too late' }, file), [await news, join(r.dir, 'sessions', 'Session-0.jsonl')])
  expect(late.ok).toBe(false)
  await box(win).fill('for shop two')
  await box(win).press('Enter')
  await expect(win.getByRole('log')).toContainText('for shop two')
  await expect(win.getByRole('log')).not.toContainText('too late')
  await open(win, 'shop one')
  await expect(box(win)).toHaveValue('only for shop one')
  expect(r.errors).toEqual([])
})

test('a message refused after Pi went on elsewhere is back with the conversation it was written in', async () => {
  const r = await launch(temp(), true)
  const { win } = r
  await open(win, 'shop one')
  writeFileSync(join(r.dir, 'refuse'), '')
  await box(win).fill('select: on the blog')
  await box(win).press('Enter')
  await expect(win.getByRole('log')).toContainText('An old question')
  await expect(box(win)).toHaveValue('')
  await expect(win.getByText("The message you sent last wasn't delivered. It's back with the one before.")).toBeVisible()
  await expect(box(win)).toHaveValue('')
  await win.screenshot({ path: 'test-results/screens/refused-elsewhere.png' })
  await open(win, 'shop one')
  await expect(box(win)).toHaveValue('select: on the blog')
  expect(r.errors).toEqual([])
})

test('a new session renamed just as Pi goes to an old conversation: leaving it before its messages come trashes nothing', async () => {
  const r = await launch(temp(), true, 3000)
  const { app, win } = r
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
  }, join(r.dir, 'work', 'shop'))
  await win.getByRole('button', { name: 'Choose folder' }).click()
  await expect(win.getByTestId('session-folder')).toBeVisible()
  const title = win.getByRole('main').getByRole('textbox', { name: 'Session name' })
  await title.fill('Landed elsewhere')
  await title.press('Enter')
  await expect.poll(() => inside(win, 'blog')).toEqual(['Landed elsewhere'])
  await open(win, 'shop one')
  await win.waitForTimeout(4000) // past the messages
  expect(readdirSync(r.trash).filter((f) => f.startsWith('Session-'))).toEqual([])
  expect(readdirSync(join(r.dir, 'sessions'))).toContain('Session-2.jsonl')
  expect(r.errors).toEqual([])
})

test('what a phone does shows at once: renamed, archived, brought back, deleted; one in front says what happened', async () => {
  const r = await launch()
  const { win } = r
  const phone = await Phone.pair(r)
  const { id: one } = await phone.row('shop one')
  const { id: two } = await phone.row('shop two')
  const { id: blog } = await phone.row('blog one')

  // Behind the one in front: only the list changes, and the draft and the focus stay.
  await open(win, 'shop one')
  await box(win).fill('half a thought')
  await phone.ask('rename', { session: two, name: 'Cart totals' })
  await expect(row(win, 'Cart totals')).toBeVisible({ timeout: 1000 })
  await phone.ask('archive', { session: two })
  await expect(group(win, 'Archived')).toBeVisible({ timeout: 1000 })
  await expect.poll(() => inside(win, 'shop')).toEqual(['shop one'])
  await phone.ask('unarchive', { session: two })
  await expect(group(win, 'Archived')).toHaveCount(0, { timeout: 1000 })
  await phone.ask('delete', { session: blog })
  await expect(group(win, 'blog')).toHaveCount(0, { timeout: 1000 })
  expect(readdirSync(r.trash)).toEqual(['Session-2.jsonl'])
  await expect(box(win)).toBeFocused()
  await expect(box(win)).toHaveValue('half a thought')
  await expect(win.getByText('from your phone')).toHaveCount(0)

  // The one in front.
  await phone.ask('rename', { session: one, name: 'Checkout' })
  await expect(win.getByRole('textbox', { name: 'Session name' })).toHaveValue('Checkout')
  await phone.ask('archive', { session: one })
  await expect(empty(win)).toBeVisible()
  await expect(win.getByText('“Checkout” was archived from your phone.')).toBeVisible()
  await expect(undo(win)).toHaveCount(0)
  await theme(r, 'light')
  await win.screenshot({ path: 'test-results/screens/archive-phone-light.png' })
  await openArchived(win)
  await open(win, 'shop one') // the fake Pi doesn't write a new name to the file
  await expect(box(win)).toHaveValue('half a thought')
  await expect(win.getByText('from your phone')).toHaveCount(0)

  await phone.ask('delete', { session: one })
  await expect(empty(win)).toBeVisible()
  await expect(win.getByText(`“shop one” was deleted from your phone. It's in the ${TRASH}.`)).toBeVisible()
  await expect(win.locator('pre', { hasText: 'half a thought' })).toBeVisible()
  await win.screenshot({ path: 'test-results/screens/archive-phone-deleted-light.png' })
  await theme(r, 'dark')
  await win.screenshot({ path: 'test-results/screens/archive-phone-deleted-dark.png' })
  await win.setViewportSize({ width: 360, height: 640 })
  expect(await win.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  await win.screenshot({ path: 'test-results/screens/archive-phone-deleted-dark-narrow.png' })
  await win.getByRole('button', { name: 'Dismiss' }).click()
  await expect(win.getByText('from your phone')).toHaveCount(0)
  expect(r.errors).toEqual([])
})

test('at 360 px, the permission menu stays in the window, and Stop in the message box once tok/s shows', async () => {
  const r = await launch()
  const { win } = r
  await open(win, 'shop one')
  await box(win).fill('hello')
  await box(win).press('Enter')
  const tps = win.getByTestId('tps')
  const ring = win.getByRole('img', { name: /^Context:/ })
  await expect(tps).toBeVisible()
  await expect(ring).toBeVisible()
  await expect(win.getByRole('button', { name: 'Send' })).toBeVisible()
  const edges = (l: Locator): Promise<{ left: number; right: number; top: number; bottom: number }> => l.evaluate((el) => el.getBoundingClientRect().toJSON() as DOMRect)
  /** The last button is inside the box's bar, and nothing in the bar is over anything else. */
  const fits = async (last: string): Promise<void> => {
    const bar = win.getByRole('button', { name: last }).locator('..')
    const end = await edges(win.getByRole('button', { name: last }))
    const b = await edges(bar)
    expect(end.right).toBeLessThanOrEqual(b.right)
    const row = [win.getByLabel('Attach files').locator('..'), win.getByRole('button', { name: /^Permissions: / }), win.getByRole('button', { name: /^Model: / }), ring, win.getByRole('button', { name: /voice input/ }), win.getByRole('button', { name: last })]
    const all = await Promise.all(row.map(edges))
    for (let i = 1; i < all.length; i++) expect(all[i].left).toBeGreaterThanOrEqual(all[i - 1].right)
  }
  // The figure is there whole, or not at all.
  const figure = (): Promise<string> =>
    tps.evaluate((el) => {
      const [f, p] = [el.getBoundingClientRect(), el.parentElement!.getBoundingClientRect()]
      return f.top >= p.bottom ? 'none' : f.left >= p.left && f.right <= p.right && f.bottom <= p.bottom + 1 ? 'whole' : 'cut'
    })
  for (const [width, there] of [[390, /^whole$/], [375, /whole|none/], [360, /whole|none/], [320, /^none$/]] as const) {
    await win.setViewportSize({ width, height: 640 })
    await expect.poll(() => win.evaluate(() => innerWidth)).toBe(width)
    await fits('Send')
    expect(await figure(), `${width}`).toMatch(there) // how wide it is goes by the speed and the font
  }
  await win.setViewportSize({ width: 360, height: 640 })

  await win.getByRole('button', { name: /^Permissions: / }).click()
  const m = await edges(win.getByRole('listbox', { name: 'Permission level' }).locator('..'))
  expect([m.left >= 0, m.right <= 360, m.top >= 0]).toEqual([true, true, true])
  await win.screenshot({ path: 'test-results/screens/permission-menu-narrow.png' })
  await win.keyboard.press('Escape')

  // A question keeps the run going: Stop is there.
  await box(win).fill('select: Which one?')
  await box(win).press('Enter')
  await expect(win.getByRole('button', { name: 'Stop', exact: true })).toBeVisible()
  await fits('Stop')
  await win.screenshot({ path: 'test-results/screens/stop-narrow.png' })
  expect(r.errors).toEqual([])
})

test('at 360 px, in both themes: the sidebar stays for Undo, and everything fits', async () => {
  const r = await launch()
  const { win } = r
  for (const source of ['light', 'dark'] as const) {
    await theme(r, source)
    await win.setViewportSize({ width: 1100, height: 800 })
    await open(win, 'shop one')
    await menu(win, 'shop one')
    await win.screenshot({ path: `test-results/screens/archive-menu-${source}.png` })
    await win.keyboard.press('Escape')
    await win.setViewportSize({ width: 360, height: 640 })
    await win.getByRole('button', { name: 'Show sessions' }).click()
    await choose(win, 'shop one', 'Archive')
    await expect(undo(win)).toBeFocused()
    await openArchived(win)
    await win.screenshot({ path: `test-results/screens/archive-undo-${source}-narrow.png` })
    const { x, width, y, height } = (await undo(win).boundingBox())!
    expect([x >= 0, x + width <= 360, y + height <= 640]).toEqual([true, true, true])
    await win.setViewportSize({ width: 1100, height: 800 })
    await win.screenshot({ path: `test-results/screens/archive-undo-${source}.png` })
    await menu(win, 'shop one')
    await win.screenshot({ path: `test-results/screens/archive-group-${source}.png` })
    await win.keyboard.press('Escape')
    await undo(win).click()
    await expect(group(win, 'Archived')).toHaveCount(0)
  }
  expect(r.errors).toEqual([])
})
