import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// The top-left sessions toggle and the sidebar and right-pane resize handles, in the built app against the fake Pi.
// Set SHOTS=<dir> to also save light and dark screenshots of the wide layout with both columns resized.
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

async function launch(): Promise<{ win: Page; errors: string[] }> {
  const folder = temp()
  writeFileSync(join(folder, 'README.md'), '# Demo\n\nHello\n')
  const agentDir = temp() // its own Pi agent dir: nothing is read from the owner's ~/.pi
  mkdirSync(join(agentDir, 'sessions'))
  writeFileSync(join(agentDir, 'models.json'), JSON.stringify({ providers: { fake: { baseUrl: 'http://localhost:11434/v1', models: [{ id: 'fake-model' }] } } }))
  app = await electron.launch({
    args: [resolve('out/main/index.js'), `--user-data-dir=${temp()}`],
    env: {
      ...process.env,
      OPM_PI_BIN: `node "${resolve('test/fake-pi/fake-pi.mjs')}"`,
      PI_CODING_AGENT_DIR: agentDir,
      PI_CODING_AGENT_SESSION_DIR: join(agentDir, 'sessions'),
      FAKE_PI_DELTA_MS: '20'
    }
  })
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
  }, folder)
  const win = await app.firstWindow()
  const errors: string[] = []
  win.on('pageerror', (e) => errors.push(e.message))
  win.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && errors.push(m.text()))
  await win.setViewportSize({ width: 1400, height: 900 })
  return { win, errors }
}

const sidebar = (win: Page): Locator => win.getByRole('complementary', { name: 'Sessions' })
const pane = (win: Page): Locator => win.getByRole('complementary', { name: 'Details' })
const sidebarHandle = (win: Page): Locator => win.getByRole('separator', { name: 'Resize sessions sidebar' })
const paneHandle = (win: Page): Locator => win.getByRole('separator', { name: 'Resize right pane' })
const width = async (l: Locator): Promise<number> => Math.round((await l.boundingBox())!.width)

/** Drags a handle by dx with the page's own mouse (CDP input into the window, never the desktop's). */
async function drag(win: Page, handle: Locator, dx: number): Promise<void> {
  const box = (await handle.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await win.mouse.move(x, y)
  await win.mouse.down()
  await win.mouse.move(x + dx / 2, y, { steps: 4 })
  await win.mouse.move(x + dx, y, { steps: 4 })
  await win.mouse.up()
}

test('the top-left toggle hides and shows the sidebar, agrees with Ctrl+B, and is remembered', async () => {
  const { win, errors } = await launch()
  const toggle = win.getByRole('button', { name: /^(Hide|Show) sessions$/ })
  await expect(sidebar(win)).toBeVisible()
  await expect(toggle).toHaveCount(1)
  await expect(toggle).toHaveAttribute('aria-label', 'Hide sessions')
  // At the far top left, and it covers nothing in the sidebar.
  const box = (await toggle.boundingBox())!
  expect(box.x).toBeLessThan(10)
  expect(box.y).toBeLessThan(10)
  const first = (await sidebar(win).getByRole('button').first().boundingBox())!
  expect(first.y).toBeGreaterThanOrEqual(box.y + box.height)

  await toggle.click()
  await expect(sidebar(win)).toHaveCount(0)
  await expect(toggle).toHaveAttribute('aria-label', 'Show sessions')
  await expect(toggle).toBeFocused()
  expect(Math.round((await toggle.boundingBox())!.x)).toBe(Math.round(box.x)) // same place, open or closed
  await win.keyboard.press('ControlOrMeta+b')
  await expect(sidebar(win)).toBeVisible()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await win.keyboard.press('ControlOrMeta+b')
  await expect(sidebar(win)).toHaveCount(0)
  await expect(toggle).toHaveAttribute('aria-label', 'Show sessions')

  await win.reload()
  await expect(win.getByRole('main')).toBeVisible()
  await expect(toggle).toHaveAttribute('aria-label', 'Show sessions')
  await expect(sidebar(win)).toHaveCount(0)
  await toggle.click()
  await expect(sidebar(win)).toBeVisible()
  await win.reload()
  await expect(sidebar(win)).toBeVisible()
  expect(errors).toEqual([])
})

test('dragging the sidebar handle resizes it within 200-480, survives a reload, and a double-click resets it', async () => {
  const { win, errors } = await launch()
  const h = sidebarHandle(win)
  await expect(h).toHaveAttribute('aria-orientation', 'vertical')
  await expect(h).toHaveAttribute('aria-valuemin', '200')
  await expect(h).toHaveAttribute('aria-valuemax', '480')
  await expect(h).toHaveAttribute('aria-valuenow', '260')
  expect(await width(sidebar(win))).toBe(260)
  expect(await h.evaluate((el) => getComputedStyle(el).cursor)).toBe('col-resize')

  await drag(win, h, 80)
  await expect(h).toHaveAttribute('aria-valuenow', '340')
  expect(await width(sidebar(win))).toBe(340)
  await drag(win, h, 600)
  await expect(h).toHaveAttribute('aria-valuenow', '480')
  expect(await width(sidebar(win))).toBe(480)

  // Pane closed, window shrinking: the sidebar gives way so the conversation keeps 420, down to 200; the stored
  // width comes back once there is room.
  for (const [w, fits] of [[900, 440], [720, 260], [701, 241]] as const) {
    await win.setViewportSize({ width: w, height: 900 })
    await expect(h).toHaveAttribute('aria-valuenow', String(fits))
    expect(await width(sidebar(win))).toBe(fits)
    expect(await width(win.getByRole('main'))).toBe(420)
  }
  await win.setViewportSize({ width: 1400, height: 900 })
  await expect(h).toHaveAttribute('aria-valuenow', '480')

  // Saved when the drag ends, not on every move.
  const saved = (): Promise<unknown> => win.evaluate(() => JSON.parse(localStorage.getItem('opm.layout') ?? '{}').sidebar)
  expect(await saved()).toBe(480)
  const hb = (await h.boundingBox())!
  await win.mouse.move(hb.x + 4, hb.y + 100)
  await win.mouse.down()
  await win.mouse.move(hb.x + 4 - 100, hb.y + 100, { steps: 4 })
  await expect(h).toHaveAttribute('aria-valuenow', '380')
  expect(await saved()).toBe(480)
  await win.mouse.up()
  await expect.poll(saved).toBe(380)
  await drag(win, h, -600)
  await expect(h).toHaveAttribute('aria-valuenow', '200')
  expect(await width(sidebar(win))).toBe(200)
  await drag(win, h, 120)
  await expect(h).toHaveAttribute('aria-valuenow', '320')
  expect(await win.evaluate(() => getSelection()?.toString())).toBe('') // dragging selects no text

  // Hover and drag show the accent line.
  const accent = await win.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim())
  const line = (): Promise<string> => h.evaluate((el) => getComputedStyle(el, '::after').backgroundColor)
  const rgb = await win.evaluate((c) => {
    const el = document.createElement('i')
    el.style.color = c
    document.body.append(el)
    const out = getComputedStyle(el).color
    el.remove()
    return out
  }, accent)
  await win.mouse.move(800, 400)
  await expect.poll(line).not.toBe(rgb)
  await h.hover()
  await expect.poll(line).toBe(rgb)

  await win.reload()
  await expect(sidebarHandle(win)).toHaveAttribute('aria-valuenow', '320')
  expect(await width(sidebar(win))).toBe(320)
  await sidebarHandle(win).dblclick()
  await expect(sidebarHandle(win)).toHaveAttribute('aria-valuenow', '260')
  expect(await width(sidebar(win))).toBe(260)
  await win.reload()
  await expect(sidebarHandle(win)).toHaveAttribute('aria-valuenow', '260')
  expect(errors).toEqual([])
})

test('dragging the right-pane handle resizes it, the conversation keeps 420 px, and the width survives a reload', async () => {
  const { win, errors } = await launch()
  await expect(paneHandle(win)).toHaveCount(0) // only while the pane is open
  await win.getByRole('button', { name: 'Show right pane' }).click()
  await expect(pane(win)).toBeVisible()
  const h = paneHandle(win)
  // 1400 - rail 40 - sidebar 260 - conversation 420 = 680
  await expect(h).toHaveAttribute('aria-valuemin', '280')
  await expect(h).toHaveAttribute('aria-valuemax', '680')
  await expect(h).toHaveAttribute('aria-valuenow', '420')
  expect(await width(pane(win))).toBe(420)

  await drag(win, h, -100) // left edge moves left: wider
  await expect(h).toHaveAttribute('aria-valuenow', '520')
  expect(await width(pane(win))).toBe(520)
  await drag(win, h, -1000)
  await expect(h).toHaveAttribute('aria-valuenow', '680')
  expect(await width(win.getByRole('main'))).toBe(420)
  await drag(win, h, 1000)
  await expect(h).toHaveAttribute('aria-valuenow', '280')
  expect(await width(pane(win))).toBe(280)
  await drag(win, h, -200)
  await expect(h).toHaveAttribute('aria-valuenow', '480')

  // A wider sidebar or a smaller window clamps the pane; the conversation never goes under 420.
  await drag(win, sidebarHandle(win), 400)
  expect(await width(win.getByRole('main'))).toBeGreaterThanOrEqual(420)
  await sidebarHandle(win).dblclick()
  for (const w of [1300, 1100, 1001]) {
    await win.setViewportSize({ width: w, height: 900 })
    const fits = Math.min(480, w - 40 - 260 - 420)
    await expect.poll(async () => Number(await h.getAttribute('aria-valuenow'))).toBe(fits)
    expect(await width(pane(win))).toBe(fits)
    expect(await width(win.getByRole('main'))).toBeGreaterThanOrEqual(420)
  }
  await win.setViewportSize({ width: 1400, height: 900 })
  await expect(h).toHaveAttribute('aria-valuenow', '480') // the stored width comes back once there is room

  await win.reload()
  await win.getByRole('button', { name: 'Show right pane' }).click()
  await expect(paneHandle(win)).toHaveAttribute('aria-valuenow', '480')
  expect(await width(pane(win))).toBe(480)
  await paneHandle(win).dblclick()
  await expect(paneHandle(win)).toHaveAttribute('aria-valuenow', '420')
  expect(errors).toEqual([])
})

test('arrow keys on a focused handle resize by 16 px; narrow windows keep the overlay with no handles', async () => {
  const { win, errors } = await launch()
  await sidebarHandle(win).focus()
  await win.keyboard.press('ArrowRight')
  await expect(sidebarHandle(win)).toHaveAttribute('aria-valuenow', '276')
  expect(await width(sidebar(win))).toBe(276)
  await win.keyboard.press('ArrowLeft')
  await win.keyboard.press('ArrowLeft')
  await expect(sidebarHandle(win)).toHaveAttribute('aria-valuenow', '244')

  await win.keyboard.press('ControlOrMeta+j')
  await paneHandle(win).focus()
  await win.keyboard.press('ArrowLeft') // the pane's left edge moves left: wider
  await expect(paneHandle(win)).toHaveAttribute('aria-valuenow', '436')
  expect(await width(pane(win))).toBe(436)
  await win.keyboard.press('ArrowRight')
  await win.keyboard.press('ArrowRight')
  await expect(paneHandle(win)).toHaveAttribute('aria-valuenow', '404')
  await win.keyboard.press('ControlOrMeta+j')

  // Narrow: the overlay from the top bar, at the stored width, and no handles.
  await win.setViewportSize({ width: 600, height: 800 })
  await expect(win.getByTestId('shell-topbar')).toBeVisible()
  await expect(win.getByRole('separator')).toHaveCount(0)
  await win.getByTestId('shell-topbar').getByRole('button', { name: 'Show sessions' }).click()
  await expect(sidebar(win)).toBeVisible()
  expect(await width(sidebar(win))).toBe(244)
  await expect(win.getByRole('separator')).toHaveCount(0)
  expect(errors).toEqual([])
})

const shots = process.env.SHOTS
test('screenshots: wide layout with both columns resized, light and dark', async () => {
  test.skip(!shots, 'set SHOTS=<dir> to save screenshots')
  const { win } = await launch()
  await win.getByRole('button', { name: 'Choose folder' }).click()
  const box = win.getByRole('combobox', { name: 'Message' })
  await box.fill('edit: fix the greeting')
  await box.press('Enter')
  await expect(win.getByText('Both files are updated.')).toBeVisible({ timeout: 30_000 })
  await win.getByRole('log').getByRole('button', { name: /edit/ }).first().click()
  await drag(win, sidebarHandle(win), 60)
  await drag(win, paneHandle(win), -80)
  await win.mouse.move(700, 450)
  await expect(sidebarHandle(win)).toHaveAttribute('aria-valuenow', '320')
  await expect(paneHandle(win)).toHaveAttribute('aria-valuenow', '500')
  await expect(paneHandle(win)).not.toHaveAttribute('data-dragging')
  await expect.poll(() => paneHandle(win).evaluate((el) => getComputedStyle(el, '::after').backgroundColor)).toBe('rgba(0, 0, 0, 0)')
  for (const scheme of ['light', 'dark'] as const) {
    await win.emulateMedia({ colorScheme: scheme })
    await win.waitForTimeout(500)
    // Playwright's page.screenshot can hang in a hidden window: capture from the main process.
    const png = await app!.evaluate(async ({ BrowserWindow }) => {
      const wc = BrowserWindow.getAllWindows()[0].webContents
      // A hidden window can hand back its last painted frame: repaint first.
      wc.invalidate()
      await new Promise((r) => setTimeout(r, 300))
      await wc.capturePage()
      const img = await wc.capturePage({ x: 0, y: 0, width: 1400, height: 900 })
      return img.toPNG().toString('base64')
    })
    writeFileSync(join(shots!, `layout-wide-${scheme}.png`), Buffer.from(png, 'base64'))
  }
})
