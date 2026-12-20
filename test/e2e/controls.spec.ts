import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// The model and effort menu against the fake Pi: star a model, set the effort, pick from More models.
// Set SHOTS=<dir> to also save screenshots, dark and light, at desktop and phone width.
const created: string[] = []
let app: ElectronApplication | undefined
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'opm-desktop-e2e-'))
  created.push(dir)
  return dir
}
test.afterEach(async () => {
  await app?.close().catch(() => {}) // already closed is fine
  app = undefined
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

test('model menu: favorites, Thinking and More models', async () => {
  const folder = temp()
  const agentDir = temp() // its own Pi agent dir: nothing is read from the owner's ~/.pi
  mkdirSync(join(agentDir, 'sessions'))
  app = await electron.launch({
    args: [resolve('out/main/index.js'), `--user-data-dir=${temp()}`],
    env: {
      ...process.env,
      OPM_PI_BIN: `node "${resolve('test/fake-pi/fake-pi.mjs')}"`,
      PI_CODING_AGENT_DIR: agentDir,
      PI_CODING_AGENT_SESSION_DIR: join(agentDir, 'sessions')
    }
  })
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
  }, folder)
  const win = await app.firstWindow()
  const errors: string[] = []
  win.on('pageerror', (e) => errors.push(e.message))
  win.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && errors.push(m.text()))
  const shots = process.env.SHOTS
  const shoot = async (name: string): Promise<void> => {
    if (!shots) return
    for (const scheme of ['dark', 'light'] as const) {
      await win.emulateMedia({ colorScheme: scheme })
      await win.screenshot({ path: join(shots, `${name}-${scheme}.png`) })
    }
  }
  await win.setViewportSize({ width: 1280, height: 800 })
  await win.getByRole('button', { name: 'Choose folder' }).click()

  const button = win.getByRole('button', { name: 'Model: Fake Model · Medium' })
  await expect(button).toBeVisible()
  await shoot('menu-closed')

  // Favorites: star the current model; it stays at the top, checked, with a filled star.
  await button.click()
  const menu = win.getByRole('menu', { name: 'Models' })
  await menu.getByRole('button', { name: 'Star Fake Model' }).click()
  await expect(menu.getByRole('button', { name: 'Star Fake Model' })).toHaveAttribute('aria-pressed', 'true')
  await expect(menu.getByRole('menuitemradio', { name: /^Fake Model,/ })).toHaveAttribute('aria-checked', 'true')
  await shoot('menu-open')

  // Thinking flyout.
  await win.getByRole('menuitem', { name: 'Thinking: Medium' }).click()
  await expect(win.getByRole('menu', { name: 'Thinking' })).toBeVisible()
  await shoot('menu-effort')
  await win.getByRole('menuitemradio', { name: 'High' }).click()
  await expect(win.getByRole('button', { name: 'Model: Fake Model · High' })).toBeVisible()
  expect(await win.evaluate(() => localStorage.getItem('opm.thinkingLevels'))).toBe('{"fake/fake-model":"high"}')

  // More models flyout: search, then pick.
  await win.getByRole('button', { name: /^Model:/ }).click()
  await win.getByRole('menuitem', { name: 'More models' }).click()
  const search = win.getByRole('combobox', { name: 'Search models' })
  await search.fill('model 2')
  await expect(win.getByRole('option', { name: /^Fake Model 2,/ })).toBeVisible()
  await shoot('menu-more')
  if (shots) {
    // Phone width: a flyout that fits on neither side opens over the menu.
    await win.setViewportSize({ width: 390, height: 800 })
    await win.evaluate(() => window.dispatchEvent(new Event('resize')))
    await shoot('menu-more-phone')
    await search.press('Home')
    await search.press('ArrowLeft')
    await shoot('menu-open-phone')
    await win.setViewportSize({ width: 1280, height: 800 })
    await win.getByRole('menuitem', { name: 'More models' }).click()
  }
  await win.getByRole('option', { name: /^Fake Model 2,/ }).click()
  await expect(win.getByRole('button', { name: /^Model: Fake Model 2/ })).toBeVisible()
  await expect(win.getByRole('menu')).toHaveCount(0)

  expect(await win.evaluate(() => localStorage.getItem('opm.favoriteModels'))).toBe('["fake/fake-model"]')
  expect(errors).toEqual([])
})
