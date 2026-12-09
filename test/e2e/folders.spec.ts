import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// Each test gets its own Electron profile, sessions dir and project folders, removed afterwards (also when it fails).
const created: string[] = []
const apps: ElectronApplication[] = []
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'opm-desktop-e2e-'))
  created.push(dir)
  return dir
}

test.afterEach(async () => {
  for (const app of apps.splice(0)) await app.close().catch(() => {})
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

// Newest first: the sidebar groups them as opm-web (2), billing-api (2), notes (1).
const FIXTURES = [
  { folder: 'opm-web', prompt: 'Fix the login redirect' },
  { folder: 'billing-api', prompt: 'Refactor invoice totals' },
  { folder: 'opm-web', prompt: 'Add dark mode to the Settings page' },
  { folder: 'billing-api', prompt: 'Stripe webhook retries' },
  { folder: 'notes', prompt: 'Summarise the README' }
]

/** Real Pi session files (one sessions subfolder per project folder), with mtimes in the order above. */
function writeSessions(sessions: string, projects: string): void {
  const now = Date.now() / 1000
  FIXTURES.forEach((f, i) => {
    const cwd = join(projects, f.folder)
    mkdirSync(cwd, { recursive: true })
    const dir = join(sessions, `--${f.folder}--`)
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `2026-12-0${i + 1}T00-00-00-000Z_s${i}.jsonl`)
    const entries = [
      { type: 'session', version: 3, id: `s${i}`, timestamp: '2026-12-01T00:00:00.000Z', cwd },
      { type: 'message', id: 'm1', parentId: null, message: { role: 'user', content: f.prompt, timestamp: 1 } }
    ]
    writeFileSync(file, entries.map((e) => JSON.stringify(e)).join('\n') + '\n')
    const t = now - 600 * (i + 1)
    utimesSync(file, t, t)
  })
}

interface Dirs {
  sessions: string
  profile: string
}

function dirs(): Dirs {
  const d = { sessions: temp(), profile: temp() }
  writeSessions(d.sessions, temp())
  return d
}

async function launch(d: Dirs): Promise<{ app: ElectronApplication; win: Page; errors: string[] }> {
  const app = await electron.launch({
    args: [resolve('out/main/index.js'), `--user-data-dir=${d.profile}`],
    env: { ...process.env, OPM_PI_BIN: `node "${resolve('test/fake-pi/fake-pi.mjs')}"`, PI_CODING_AGENT_SESSION_DIR: d.sessions }
  })
  apps.push(app)
  const win = await app.firstWindow()
  await win.emulateMedia({ colorScheme: null }) // follow nativeTheme, not Playwright's light default
  const errors: string[] = []
  win.on('pageerror', (e) => errors.push(e.message))
  win.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && errors.push(m.text()))
  await size(app, 1400, 900)
  await expect(header(win, 'notes')).toBeVisible()
  return { app, win, errors }
}

async function relaunch(d: Dirs, app: ElectronApplication): Promise<{ app: ElectronApplication; win: Page; errors: string[] }> {
  await app.close()
  apps.splice(apps.indexOf(app), 1)
  return launch(d)
}

const size = (app: ElectronApplication, width: number, height: number): Promise<void> =>
  app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height])
const sidebar = (win: Page): Locator => win.getByRole('complementary', { name: 'Sessions' })
const header = (win: Page, folder: string): Locator => sidebar(win).getByRole('button', { name: new RegExp(`^${folder}`) })
const search = (win: Page): Locator => win.getByRole('searchbox', { name: 'Search sessions' })
/** Visible row titles, top to bottom. */
const titles = (win: Page): Promise<string[]> =>
  sidebar(win).locator('[data-row]').evaluateAll((rows) => rows.map((r) => r.firstElementChild?.textContent ?? ''))
const expanded = async (win: Page): Promise<Record<string, string | null>> =>
  Object.fromEntries(await Promise.all(['opm-web', 'billing-api', 'notes'].map(async (f) => [f, await header(win, f).getAttribute('aria-expanded')])))

/** Screenshot of the hidden window (page.screenshot can hang there after a layout change). */
async function shot(app: ElectronApplication, name: string): Promise<void> {
  const png = await app.evaluate(async ({ BrowserWindow }) => {
    // A hidden window doesn't paint on its own: the first capture wakes it, the second gets the current frame.
    const wc = BrowserWindow.getAllWindows()[0].webContents
    const opts = { stayHidden: true, stayAwake: true }
    await wc.capturePage(undefined, opts)
    await new Promise((r) => setTimeout(r, 300))
    return (await wc.capturePage(undefined, opts)).toPNG().toString('base64')
  })
  mkdirSync('test-results/screens', { recursive: true })
  writeFileSync(`test-results/screens/${name}.png`, Buffer.from(png, 'base64'))
}

test('a header toggles its sessions by click, Enter and Space; collapsed shows a count; remembered across a relaunch', async () => {
  const d = dirs()
  let s = await launch(d)
  let { win } = s
  expect(await expanded(win)).toEqual({ 'opm-web': 'true', 'billing-api': 'true', notes: 'true' })
  const list = header(win, 'billing-api')
  const controls = await list.getAttribute('aria-controls')
  await expect(sidebar(win).locator(`[id="${controls}"] [data-row]`)).toHaveCount(2)

  await list.click()
  await expect(list).toHaveAttribute('aria-expanded', 'false')
  await expect(list.getByLabel('2 sessions')).toHaveText('2')
  // The folder name and the count are muted: the colour of a row's time, not of its title.
  const color = (l: Locator): Promise<string> => l.evaluate((el) => getComputedStyle(el).color)
  const row = sidebar(win).locator('[data-row]').first()
  const muted = await color(row.locator('span').last())
  expect(muted).not.toBe(await color(row.locator('span').first()))
  expect(await color(list.getByText('billing-api'))).toBe(muted)
  expect(await color(list.getByLabel('2 sessions'))).toBe(muted)
  await expect.poll(() => titles(win)).toEqual(['Fix the login redirect', 'Add dark mode to the Settings page', 'Summarise the README'])
  await list.press('Enter')
  await expect(list).toHaveAttribute('aria-expanded', 'true')
  await list.press(' ')
  await expect(list).toHaveAttribute('aria-expanded', 'false')
  expect(s.errors).toEqual([])

  s = await relaunch(d, s.app)
  win = s.win
  expect(await expanded(win)).toEqual({ 'opm-web': 'true', 'billing-api': 'false', notes: 'true' })
  await expect.poll(() => titles(win)).toEqual(['Fix the login redirect', 'Add dark mode to the Settings page', 'Summarise the README'])

  // Bad stored data: every folder starts open.
  await win.evaluate(() => localStorage.setItem('opm.sidebar.collapsed', '{not json'))
  s = await relaunch(d, s.app)
  win = s.win
  expect(await expanded(win)).toEqual({ 'opm-web': 'true', 'billing-api': 'true', notes: 'true' })
  expect(s.errors).toEqual([])
})

test('search shows matching groups open without saving; clearing restores; opening a session opens its folder', async () => {
  const d = dirs()
  let s = await launch(d)
  let { win } = s
  await header(win, 'billing-api').click()
  await header(win, 'notes').click()
  await expect.poll(() => titles(win)).toEqual(['Fix the login redirect', 'Add dark mode to the Settings page'])

  await search(win).fill('e') // matches every session
  await expect.poll(() => titles(win)).toHaveLength(5)
  expect(await expanded(win)).toEqual({ 'opm-web': 'true', 'billing-api': 'true', notes: 'true' })
  await search(win).fill('')
  await expect.poll(() => titles(win)).toEqual(['Fix the login redirect', 'Add dark mode to the Settings page'])
  expect(await expanded(win)).toEqual({ 'opm-web': 'true', 'billing-api': 'false', notes: 'false' })

  // Enter opens the first match, in the collapsed notes folder: the folder opens and stays open.
  await search(win).fill('readme')
  await search(win).press('Enter')
  await expect(win.getByRole('heading', { name: 'What should we work on?' })).toBeHidden()
  await search(win).fill('')
  await expect(header(win, 'notes')).toHaveAttribute('aria-expanded', 'true')
  await expect(sidebar(win).locator('[data-row][aria-current="true"]')).toContainText('Summarise the README')

  s = await relaunch(d, s.app)
  win = s.win
  await expect(header(win, 'notes')).toHaveAttribute('aria-expanded', 'true')
  await expect(header(win, 'billing-api')).toHaveAttribute('aria-expanded', 'false')
  expect(s.errors).toEqual([])
})

test('keyboard: arrows cross headers and open rows; ArrowLeft to the header and collapse, ArrowRight opens', async () => {
  const d = dirs()
  const { win, errors } = await launch(d)
  const web = header(win, 'opm-web')
  const billing = header(win, 'billing-api')
  await sidebar(win).locator('[data-row]').nth(1).focus()
  await win.keyboard.press('ArrowLeft')
  await expect(web).toBeFocused()
  await win.keyboard.press('ArrowLeft')
  await expect(web).toHaveAttribute('aria-expanded', 'false')
  await win.keyboard.press('ArrowDown')
  await expect(billing).toBeFocused()
  await win.keyboard.press('ArrowDown')
  await expect(sidebar(win).locator('[data-row]').first()).toBeFocused()
  await expect(sidebar(win).locator('[data-row]').first()).toContainText('Refactor invoice totals')
  await win.keyboard.press('ArrowUp')
  await win.keyboard.press('ArrowUp')
  await expect(web).toBeFocused()
  await win.keyboard.press('ArrowRight')
  await expect(web).toHaveAttribute('aria-expanded', 'true')
  await win.keyboard.press('ArrowDown')
  await expect(sidebar(win).locator('[data-row]').first()).toBeFocused()
  await expect(sidebar(win).locator('[data-row]').first()).toContainText('Fix the login redirect')
  expect(errors).toEqual([])
})

test('screenshots: one folder collapsed, light and dark, desktop and phone', async () => {
  const d = dirs()
  const { app, win, errors } = await launch(d)
  await header(win, 'billing-api').click()
  await sidebar(win).locator('[data-row]').first().click() // an active row, so the screenshot shows its highlight
  await expect(header(win, 'billing-api')).toHaveAttribute('aria-expanded', 'false')
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => void (nativeTheme.themeSource = t), theme)
    await expect.poll(() => win.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(theme === 'dark')
    await size(app, 1400, 900)
    await expect.poll(() => win.evaluate(() => innerWidth)).toBe(1400)
    await shot(app, `folders-${theme}-desktop`)
  }
  await size(app, 390, 844)
  await expect(sidebar(win)).toHaveCount(0)
  await win.getByRole('button', { name: 'Show sessions' }).click()
  await expect(header(win, 'billing-api')).toHaveAttribute('aria-expanded', 'false')
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => void (nativeTheme.themeSource = t), theme)
    await expect.poll(() => win.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(theme === 'dark')
    await shot(app, `folders-${theme}-phone`)
  }
  expect(errors).toEqual([])
})
