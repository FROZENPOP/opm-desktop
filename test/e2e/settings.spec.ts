import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// Each test gets its own Electron profile and sessions dir, removed afterwards (also when it fails).
const created: string[] = []
const apps: ElectronApplication[] = []
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'opm-desktop-e2e-'))
  created.push(dir)
  return dir
}

async function launch(profile: string, sessions: string): Promise<{ app: ElectronApplication; win: Page; errors: string[] }> {
  const app = await electron.launch({
    args: [resolve('out/main/index.js'), `--user-data-dir=${profile}`],
    env: { ...process.env, OPM_PI_BIN: `node "${resolve('test/fake-pi/fake-pi.mjs')}"`, PI_CODING_AGENT_SESSION_DIR: sessions }
  })
  apps.push(app)
  const win = await app.firstWindow()
  // Playwright emulates a light colour scheme by default; turn that off so the page follows nativeTheme.
  await win.emulateMedia({ colorScheme: null })
  const errors: string[] = []
  win.on('pageerror', (e) => errors.push(e.message))
  win.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && errors.push(m.text()))
  await expect(win.getByRole('heading', { name: 'What should we work on?' })).toBeVisible()
  return { app, win, errors }
}

test.afterEach(async () => {
  for (const app of apps.splice(0)) await app.close().catch(() => {})
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

const DARK_BG = 'rgb(31, 30, 29)' // --bg #1f1e1d
const LIGHT_BG = 'rgb(250, 249, 245)' // --bg #faf9f5

async function looks(win: Page): Promise<{ dark: boolean; bg: string }> {
  return win.evaluate(() => ({
    dark: matchMedia('(prefers-color-scheme: dark)').matches,
    bg: getComputedStyle(document.body).backgroundColor
  }))
}
const windowBg = (app: ElectronApplication): Promise<string> =>
  app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBackgroundColor().toLowerCase())

test('Settings: pick Dark, then Light, then Dark again; the choice survives a relaunch', async () => {
  const profile = temp()
  const sessions = temp()
  // Another key in the settings file must survive the writes.
  writeFileSync(join(profile, 'opm-settings.json'), JSON.stringify({ keep: 1 }))
  let { app, win, errors } = await launch(profile, sessions)
  await win.setViewportSize({ width: 1100, height: 800 })

  // Ctrl+, opens it, Esc closes it and focus goes back.
  await win.getByRole('button', { name: 'Show right pane' }).focus()
  await win.keyboard.press('ControlOrMeta+,')
  const dialog = win.getByRole('dialog', { name: 'Settings' })
  await expect(dialog).toBeVisible()
  await expect(dialog).toBeFocused()
  await win.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(win.getByRole('button', { name: 'Show right pane' })).toBeFocused()

  // The gear opens it; System is checked; Tab cycles inside.
  await win.getByRole('button', { name: 'Settings' }).click()
  await expect(dialog).toBeVisible()
  const radio = (name: string): ReturnType<Page['getByRole']> => dialog.getByRole('radio', { name })
  await expect(radio('System')).toHaveAttribute('aria-checked', 'true')
  for (let i = 0; i < 4; i++) {
    await win.keyboard.press('Tab')
    expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true)
  }

  await radio('Dark').click()
  await expect(radio('Dark')).toHaveAttribute('aria-checked', 'true')
  await expect.poll(() => looks(win)).toEqual({ dark: true, bg: DARK_BG })
  expect(await windowBg(app)).toBe('#1f1e1d')
  await win.screenshot({ path: 'test-results/screens/settings-dark-desktop.png' })
  await win.setViewportSize({ width: 390, height: 800 })
  // Phone: the gear and the pane toggle sit in the top bar with the 4 px gap other chrome buttons have.
  const bar = win.getByTestId('shell-topbar')
  const gearBox = (await bar.getByRole('button', { name: 'Settings' }).boundingBox())!
  const paneBox = (await bar.getByRole('button', { name: /right pane/ }).boundingBox())!
  expect(paneBox.x - (gearBox.x + gearBox.width)).toBeGreaterThanOrEqual(4)
  await win.screenshot({ path: 'test-results/screens/settings-dark-phone.png' })

  // Arrow keys select too: Left from Dark is Light.
  await radio('Dark').focus()
  await win.keyboard.press('ArrowLeft')
  await expect(radio('Light')).toHaveAttribute('aria-checked', 'true')
  await expect(radio('Light')).toBeFocused()
  await expect.poll(() => looks(win)).toEqual({ dark: false, bg: LIGHT_BG })
  expect(await windowBg(app)).toBe('#faf9f5')
  await win.screenshot({ path: 'test-results/screens/settings-light-phone.png' })
  await win.setViewportSize({ width: 1100, height: 800 })
  await win.screenshot({ path: 'test-results/screens/settings-light-desktop.png' })

  // A backdrop click closes it.
  await win.mouse.click(10, 10)
  await expect(dialog).toBeHidden()

  // Dark again, then relaunch with the same profile.
  await win.keyboard.press('ControlOrMeta+,')
  await radio('Dark').click()
  await expect.poll(() => readFileSync(join(profile, 'opm-settings.json'), 'utf8')).toContain('"dark"')
  expect(JSON.parse(readFileSync(join(profile, 'opm-settings.json'), 'utf8'))).toEqual({ keep: 1, theme: 'dark' })
  expect(errors).toEqual([])
  await app.close()

  ;({ app, win, errors } = await launch(profile, sessions))
  expect(await windowBg(app)).toBe('#1f1e1d') // set before the page loads: no light flash
  expect(await looks(win)).toEqual({ dark: true, bg: DARK_BG })
  await win.getByRole('button', { name: 'Settings' }).click()
  await expect(win.getByRole('radio', { name: 'Dark' })).toHaveAttribute('aria-checked', 'true')
  expect(errors).toEqual([])
})

test('a broken settings file means System', async () => {
  const profile = temp()
  writeFileSync(join(profile, 'opm-settings.json'), '{not json')
  const { app, win } = await launch(profile, temp())
  const system = await app.evaluate(({ nativeTheme }) => ({ source: nativeTheme.themeSource, dark: nativeTheme.shouldUseDarkColors }))
  expect(system.source).toBe('system')
  expect((await looks(win)).dark).toBe(system.dark)
  await win.getByRole('button', { name: 'Settings' }).click()
  await expect(win.getByRole('radio', { name: 'System' })).toHaveAttribute('aria-checked', 'true')
})
