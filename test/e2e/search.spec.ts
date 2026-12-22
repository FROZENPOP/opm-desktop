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

interface Fixture {
  folder: string
  prompt: string
  name?: string
}

// Newest first: the sidebar shows them in this order, grouped by folder (opm-web, billing-api, notes).
const FIXTURES: Fixture[] = [
  { folder: 'opm-web', prompt: 'the login page loops back to itself', name: 'Fix the login redirect' },
  { folder: 'billing-api', prompt: 'Refactor invoice totals' },
  { folder: 'opm-web', prompt: 'Add dark mode to the Settings page' },
  { folder: 'billing-api', prompt: 'retry failed deliveries with backoff', name: 'Stripe webhook retries' },
  { folder: 'notes', prompt: 'Summarise the README' }
]
const ALL = ['Fix the login redirect', 'Add dark mode to the Settings page', 'Refactor invoice totals', 'Stripe webhook retries', 'Summarise the README']

/** Real Pi session files (one sessions subfolder per project folder), with mtimes in the order above. */
function writeSessions(sessions: string, projects: string): void {
  const now = Date.now() / 1000
  FIXTURES.forEach((f, i) => {
    const cwd = join(projects, f.folder)
    mkdirSync(cwd, { recursive: true })
    const dir = join(sessions, `--${f.folder}--`)
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `2026-12-0${i + 1}T00-00-00-000Z_s${i}.jsonl`)
    const entries: object[] = [
      { type: 'session', version: 3, id: `s${i}`, timestamp: '2026-12-01T00:00:00.000Z', cwd },
      { type: 'message', id: 'm1', parentId: null, message: { role: 'user', content: f.prompt, timestamp: 1 } }
    ]
    if (f.name) entries.push({ type: 'session_info', id: 'm2', parentId: 'm1', name: f.name })
    writeFileSync(file, entries.map((e) => JSON.stringify(e)).join('\n') + '\n')
    const t = now - 600 * (i + 1)
    utimesSync(file, t, t)
  })
}

async function launch(): Promise<{ app: ElectronApplication; win: Page; errors: string[] }> {
  const sessions = temp()
  writeSessions(sessions, temp())
  const app = await electron.launch({
    args: [resolve('out/main/index.js'), `--user-data-dir=${temp()}`],
    env: { ...process.env, OPM_PI_BIN: `node "${resolve('test/fake-pi/fake-pi.mjs')}"`, PI_CODING_AGENT_SESSION_DIR: sessions }
  })
  apps.push(app)
  const win = await app.firstWindow()
  await win.emulateMedia({ colorScheme: null }) // follow nativeTheme, not Playwright's light default
  const errors: string[] = []
  win.on('pageerror', (e) => errors.push(e.message))
  win.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && errors.push(m.text()))
  await size(app, 1400, 900)
  await expect(sidebar(win).getByRole('button', { name: /Summarise the README/ })).toBeVisible()
  return { app, win, errors }
}

const size = (app: ElectronApplication, width: number, height: number): Promise<void> =>
  app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height])
const sidebar = (win: Page): Locator => win.getByRole('complementary', { name: 'Sessions' })
const search = (win: Page): Locator => win.getByRole('searchbox', { name: 'Search sessions' })
/** Visible row titles, top to bottom. */
const titles = (win: Page): Promise<string[]> =>
  sidebar(win).locator('[data-row]').evaluateAll((rows) => rows.map((r) => r.firstElementChild?.textContent ?? ''))
const groups = (win: Page): Promise<(string | null)[]> =>
  sidebar(win).getByRole('region').evaluateAll((g) => g.map((x) => x.getAttribute('aria-label')))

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

test('search filters by name, first prompt or folder; every word must match; × clears', async () => {
  const { win, errors } = await launch()
  await expect.poll(() => titles(win)).toEqual(ALL)
  await expect(search(win)).toHaveAttribute('placeholder', 'Search sessions')

  await search(win).fill('LOGIN') // name and first prompt, any case
  await expect.poll(() => titles(win)).toEqual(['Fix the login redirect'])
  expect(await groups(win)).toEqual(['opm-web'])

  await search(win).fill('billing') // folder path
  await expect.poll(() => titles(win)).toEqual(['Refactor invoice totals', 'Stripe webhook retries'])
  expect(await groups(win)).toEqual(['billing-api'])

  await search(win).fill('settings  DARK') // two words, both in one first prompt
  await expect.poll(() => titles(win)).toEqual(['Add dark mode to the Settings page'])

  await search(win).fill('webhook backoff') // a name word and a first-prompt word of the same session
  await expect.poll(() => titles(win)).toEqual(['Stripe webhook retries'])

  await search(win).fill('webhook readme') // each word matches a session, no session has both
  await expect(sidebar(win).getByText('No sessions match')).toBeVisible()
  expect(await titles(win)).toEqual([])
  expect(await groups(win)).toEqual([])

  await sidebar(win).getByRole('button', { name: 'Clear search' }).click()
  await expect(search(win)).toHaveValue('')
  await expect(search(win)).toBeFocused()
  await expect.poll(() => titles(win)).toEqual(ALL)
  await expect(sidebar(win).getByRole('button', { name: 'Clear search' })).toHaveCount(0)
  expect(errors).toEqual([])
})

test('keyboard: Enter opens the first match, ArrowDown moves into the results, Esc clears then leaves', async () => {
  const { win, errors } = await launch()
  await search(win).click()
  await win.keyboard.type('opm-web') // the temp folders' own names contain 'opm'
  await win.keyboard.press('ArrowDown')
  await expect(sidebar(win).locator('[data-row]').first()).toBeFocused()
  await expect(sidebar(win).locator('[data-row]').first()).toContainText('Fix the login redirect')
  await win.keyboard.press('ArrowDown')
  await expect(sidebar(win).locator('[data-row]').nth(1)).toBeFocused()

  await search(win).click()
  await win.keyboard.press('Escape')
  await expect(search(win)).toHaveValue('')
  await expect(search(win)).toBeFocused()
  await win.keyboard.press('Escape')
  await expect(search(win)).not.toBeFocused()

  await search(win).click()
  await win.keyboard.type('readme')
  await win.keyboard.press('Enter')
  // The session resumes in the built app with the fake Pi: its history shows and its row is the current one.
  await expect(win.getByRole('log').locator('[data-label="You"]')).toHaveText('Summarise the README')
  await expect(sidebar(win).getByRole('button', { name: /Summarise the README/ })).toHaveAttribute('aria-current', 'true')
  expect(errors).toEqual([])
})

test('Ctrl+K focuses the search from the composer, opening the collapsed sidebar or the narrow drawer first', async () => {
  const { app, win, errors } = await launch()
  await win.locator('body').click()
  await win.keyboard.press('ControlOrMeta+b')
  await expect(sidebar(win)).toHaveCount(0)
  await win.keyboard.press('ControlOrMeta+k')
  await expect(search(win)).toBeFocused()

  // Light and dark, desktop and phone, with a query in the field.
  await win.keyboard.type('opm-web') // the temp folders' own names contain 'opm'
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => void (nativeTheme.themeSource = t), theme)
    await expect.poll(() => win.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(theme === 'dark')
    await size(app, 1400, 900)
    await expect.poll(() => win.evaluate(() => innerWidth)).toBe(1400)
    await shot(app, `search-${theme}-desktop`)
  }

  // Phone width: the sidebar is a drawer behind the top-bar toggle; Ctrl+K opens it on the search field.
  await size(app, 390, 844)
  await expect(sidebar(win)).toHaveCount(0)
  await win.getByRole('combobox', { name: 'Message' }).focus()
  await win.keyboard.press('ControlOrMeta+k')
  await expect(win.getByRole('button', { name: 'Hide sessions' })).toHaveAttribute('aria-expanded', 'true')
  await expect(search(win)).toBeFocused()
  await win.keyboard.type('billing')
  await expect.poll(() => titles(win)).toEqual(['Refactor invoice totals', 'Stripe webhook retries'])
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => void (nativeTheme.themeSource = t), theme)
    await expect.poll(() => win.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(theme === 'dark')
    await shot(app, `search-${theme}-phone`)
  }
  await win.keyboard.type(' zzz')
  await expect(sidebar(win).getByText('No sessions match')).toBeVisible()
  await shot(app, 'search-no-match-phone')
  expect(errors).toEqual([])
})
