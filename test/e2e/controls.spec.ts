import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// The model menu against the fake Pi: star a model, pick from More models, resume a session. No effort level
// anywhere, and the app never asks Pi for one or sets one.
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

test('model menu: favorites and More models, no effort level', async () => {
  const folder = temp()
  const agentDir = temp() // its own Pi agent dir: nothing is read from the owner's ~/.pi
  mkdirSync(join(agentDir, 'sessions', 'old'), { recursive: true })
  const entries = [
    { type: 'session', version: 3, id: 'old', timestamp: '2026-12-08T00:00:00.000Z', cwd: folder },
    { type: 'message', id: 'm1', parentId: null, message: { role: 'user', content: 'Earlier work', timestamp: 1 } },
    { type: 'session_info', id: 'm2', parentId: 'm1', name: 'Earlier session' }
  ]
  writeFileSync(join(agentDir, 'sessions', 'old', 'old.jsonl'), entries.map((e) => JSON.stringify(e)).join('\n') + '\n')
  const commandLog = join(temp(), 'commands.log')
  app = await electron.launch({
    args: [resolve('out/main/index.js'), `--user-data-dir=${temp()}`],
    env: {
      ...process.env,
      OPM_PI_BIN: `node "${resolve('test/fake-pi/fake-pi.mjs')}"`,
      PI_CODING_AGENT_DIR: agentDir,
      PI_CODING_AGENT_SESSION_DIR: join(agentDir, 'sessions'),
      FAKE_PI_COMMAND_LOG: commandLog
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

  // The chip is the model name alone, though Pi's get_state reports a thinking level.
  const button = win.getByRole('button', { name: 'Model: Fake Model', exact: true })
  await expect(button).toBeVisible()
  await expect(button).toHaveText('Fake Model')
  await shoot('menu-closed')

  // Favorites: star the current model; it stays at the top, checked, with a filled star.
  await button.click()
  const menu = win.getByRole('menu', { name: 'Models' })
  await menu.getByRole('button', { name: 'Star Fake Model' }).click()
  await expect(menu.getByRole('button', { name: 'Star Fake Model' })).toHaveAttribute('aria-pressed', 'true')
  await expect(menu.getByRole('menuitemradio', { name: /^Fake Model,/ })).toHaveAttribute('aria-checked', 'true')
  await shoot('menu-open')

  // No Effort row: the footer holds More models only.
  await expect(menu.getByRole('menuitem')).toHaveText(['More models'])
  await expect(menu.getByText(/effort/i)).toHaveCount(0)

  // More models flyout: search, then pick.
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
  await expect(win.getByRole('button', { name: 'Model: Fake Model 2', exact: true })).toBeVisible()
  await expect(win.getByRole('menu')).toHaveCount(0)

  // Resume a session from the sidebar: still no effort level.
  await win.getByRole('complementary', { name: 'Sessions' }).getByRole('button', { name: /Earlier session/ }).click()
  await expect(win.locator('main header')).toContainText('Earlier session')
  await expect(win.getByRole('button', { name: /^Model: Fake Model/ })).toHaveText(/^Fake Model( 2)?$/)

  // Pi was asked to open, switch model and resume, and never about thinking levels.
  const sent = (): string[] => readFileSync(commandLog, 'utf8').split('\n')
  await expect.poll(() => sent().filter((t) => t === 'switch_session').length).toBe(1)
  expect(sent()).toContain('set_model')
  expect(sent()).toContain('get_state')
  expect(sent()).not.toContain('set_thinking_level')
  expect(sent()).not.toContain('get_available_thinking_levels')

  expect(await win.evaluate(() => localStorage.getItem('opm.favoriteModels'))).toBe('["fake/fake-model"]')
  expect(errors).toEqual([])
})
