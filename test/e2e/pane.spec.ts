import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'

// The right pane as one column of collapsible sections (v7 pane), in the built app against the fake Pi. Set
// SHOTS=<dir> to also save desktop and phone screenshots, light and dark.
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

interface Dirs {
  folder: string
  agentDir: string
  profile: string
}
function dirs(): Dirs {
  const folder = temp()
  writeFileSync(join(folder, 'README.md'), '# Demo\n\nHello\n\nMore text.\n')
  const agentDir = temp() // its own Pi agent dir: nothing is read from the owner's ~/.pi
  mkdirSync(join(agentDir, 'sessions'))
  writeFileSync(join(agentDir, 'models.json'), JSON.stringify({ providers: { fake: { baseUrl: 'http://localhost:11434/v1', models: [{ id: 'fake-model' }] } } }))
  return { folder, agentDir, profile: temp() }
}

async function launch(d: Dirs): Promise<{ win: Page; errors: string[] }> {
  app = await electron.launch({
    args: [resolve('out/main/index.js'), `--user-data-dir=${d.profile}`],
    env: {
      ...process.env,
      OPM_PI_BIN: `node "${resolve('test/fake-pi/fake-pi.mjs')}"`,
      PI_CODING_AGENT_DIR: d.agentDir,
      PI_CODING_AGENT_SESSION_DIR: join(d.agentDir, 'sessions'),
      FAKE_PI_DELTA_MS: '20'
    }
  })
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
  }, d.folder)
  const win = await app.firstWindow()
  const errors: string[] = []
  win.on('pageerror', (e) => errors.push(e.message))
  win.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && errors.push(m.text()))
  await win.setViewportSize({ width: 1400, height: 900 })
  return { win, errors }
}

const pane = (win: Page): Locator => win.getByRole('complementary', { name: 'Details' })
const header = (win: Page, name: string): Locator => pane(win).getByRole('button', { name, exact: true })
const summary = (win: Page, s: string): Locator => win.getByTestId(`summary-${s}`)
const SECTIONS = ['Changes', 'Context', 'Environment', 'Activity']
const expanded = async (win: Page): Promise<(string | null)[]> =>
  Promise.all(SECTIONS.map((s) => header(win, s).getAttribute('aria-expanded')))

async function send(win: Page, text: string): Promise<void> {
  const box = win.getByRole('combobox', { name: 'Message' })
  await box.fill(text)
  await box.press('Enter')
}

test('sections, summaries, opening from an edit row, Ctrl+J and ×, and the open sections after a restart', async () => {
  const d = dirs()
  let { win, errors } = await launch(d)
  await win.getByRole('button', { name: 'Choose folder' }).click()
  await send(win, 'edit: fix the greeting')
  await expect(win.getByText('Both files are updated.')).toBeVisible({ timeout: 30_000 })

  // Ctrl+J opens it: no tab strip, four sections in order, Changes open by default.
  await expect(pane(win)).toBeHidden()
  await win.keyboard.press('ControlOrMeta+j')
  await expect(pane(win)).toBeVisible()
  await expect(win.getByRole('tablist')).toHaveCount(0)
  await expect(pane(win).locator('h2 > button')).toHaveText([/^Changes/, /^Context/, /^Environment/, /^Activity/])
  expect(await expanded(win)).toEqual(['true', 'false', 'false', 'false'])
  for (const s of SECTIONS) {
    const body = win.locator(`#${await header(win, s).getAttribute('aria-controls')}`)
    if (s === 'Changes') await expect(body).toBeVisible()
    else await expect(body).toBeHidden()
  }
  const rotation = async (s: string): Promise<string> =>
    header(win, s).locator('svg').evaluate((el) => getComputedStyle(el).transform)
  expect(await rotation('Changes')).toBe('matrix(0, 1, -1, 0, 0, 0)') // 90°
  expect(await rotation('Context')).toBe('none')
  await header(win, 'Context').click()
  expect(await rotation('Context')).not.toBe('none')

  // Summaries, right-aligned and muted, from the store and from what the panels fetched.
  await expect(summary(win, 'changes')).toHaveText('2 files')
  await expect(summary(win, 'context')).toHaveText(/^\d+%$/)
  await expect(summary(win, 'context').locator('[aria-hidden] > span')).toHaveAttribute('style', /width: \d+%/)
  await expect(summary(win, 'environment')).toHaveText(basename(d.folder))
  await expect(summary(win, 'activity')).toHaveText('Idle')

  // Live: Activity counts the run while it goes.
  await send(win, 'slow: take your time')
  await expect(summary(win, 'activity')).toHaveText('1 running')
  await win.getByRole('button', { name: /Stop/ }).click()
  await expect(summary(win, 'activity')).toHaveText('Idle', { timeout: 15_000 })

  // An edit row opens the pane and Changes, and scrolls the column back up to it.
  for (const s of ['Environment', 'Activity']) await header(win, s).click()
  await header(win, 'Changes').click() // collapsed
  await win.setViewportSize({ width: 1400, height: 500 })
  const column = pane(win).locator('section').first().locator('..')
  await column.evaluate((el) => (el.scrollTop = el.scrollHeight))
  expect(await column.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  await pane(win).getByRole('button', { name: 'Close pane' }).click()
  await expect(pane(win)).toBeHidden()
  await win.getByRole('log').getByRole('button', { name: /edit/ }).first().click()
  await expect(pane(win)).toBeVisible()
  expect((await expanded(win))[0]).toBe('true')
  await expect(pane(win).getByRole('tab', { name: 'README.md' })).toBeVisible() // the diff's file tab
  expect(await column.evaluate((el) => el.scrollTop)).toBe(0)

  // Ctrl+J closes it again; the open sections survive a restart.
  await header(win, 'Activity').click()
  await win.keyboard.press('ControlOrMeta+j')
  await expect(pane(win)).toBeHidden()
  expect(errors).toEqual([])
  await app?.close()
  ;({ win, errors } = await launch(d))
  await expect(win.getByRole('button', { name: 'Show right pane' })).toBeVisible() // rendered: Ctrl+J is listened for
  await win.keyboard.press('ControlOrMeta+j')
  await expect(pane(win)).toBeVisible()
  expect(await expanded(win)).toEqual(['true', 'true', 'true', 'false'])
  expect(errors).toEqual([])
})

test('phone width: the pane takes the window and its sections still open and close', async () => {
  const d = dirs()
  const { win, errors } = await launch(d)
  await win.getByRole('button', { name: 'Choose folder' }).click()
  await send(win, 'edit: fix the greeting')
  await expect(win.getByText('Both files are updated.')).toBeVisible({ timeout: 30_000 })
  await win.setViewportSize({ width: 390, height: 844 })
  await win.getByRole('button', { name: 'Show right pane' }).click()
  await expect(pane(win)).toBeVisible()
  expect((await pane(win).boundingBox())?.width).toBe(390)
  await header(win, 'Context').click()
  await expect(header(win, 'Context')).toHaveAttribute('aria-expanded', 'true')
  await expect(summary(win, 'changes')).toHaveText('2 files')
  await pane(win).getByRole('button', { name: 'Close pane' }).click()
  await expect(pane(win)).toBeHidden()
  await expect(win.getByRole('combobox', { name: 'Message' })).toBeVisible()
  expect(errors).toEqual([])
})

test('screenshots (SHOTS=<dir>)', async () => {
  const shots = process.env.SHOTS
  test.skip(!shots, 'set SHOTS to save screenshots')
  const d = dirs()
  const { win } = await launch(d)
  await win.getByRole('button', { name: 'Choose folder' }).click()
  await send(win, 'edit: fix the greeting')
  await expect(win.getByText('Both files are updated.')).toBeVisible({ timeout: 30_000 })
  await win.getByRole('log').getByRole('button', { name: /edit/ }).first().click()
  await header(win, 'Context').click()
  await expect(summary(win, 'context')).toHaveText(/%$/)
  // Playwright's page.screenshot can hang in a hidden window: capture from the main process at the real window size.
  for (const [name, width, height] of [
    ['desktop', 1400, 900],
    ['phone', 390, 844]
  ] as const) {
    await win.setViewportSize({ width, height })
    for (const scheme of ['light', 'dark'] as const) {
      await win.emulateMedia({ colorScheme: scheme })
      await win.waitForTimeout(300)
      const png = await app!.evaluate(async ({ BrowserWindow }, size) => {
        const w = BrowserWindow.getAllWindows()[0]
        const img = await w.webContents.capturePage({ x: 0, y: 0, width: size.width, height: size.height })
        return img.toPNG().toString('base64')
      }, { width, height })
      writeFileSync(join(shots!, `pane-${name}-${scheme}.png`), Buffer.from(png, 'base64'))
    }
  }
})
