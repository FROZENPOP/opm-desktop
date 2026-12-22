import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// The new-session screen and the composer row (v7). Set SHOTS=<dir> to also save screenshots, dark and light, at
// desktop and phone width.
const created: string[] = []
const apps: ElectronApplication[] = []
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'opm-desktop-e2e-'))
  created.push(dir)
  return dir
}
test.afterEach(async () => {
  for (const app of apps.splice(0)) await app.close().catch(() => {}) // already closed is fine
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

interface Launched {
  app: ElectronApplication
  win: Page
  errors: string[]
  /** The folder the next "Choose folder" / "Choose another folder…" dialog answers with. */
  answer(dir: string): Promise<void>
}

async function launch(profile: string, sessions: string, env: Record<string, string> = {}): Promise<Launched> {
  const app = await electron.launch({
    args: [resolve('out/main/index.js'), `--user-data-dir=${profile}`],
    env: {
      ...process.env,
      OPM_PI_BIN: `node "${resolve('test/fake-pi/fake-pi.mjs')}"`,
      PI_CODING_AGENT_DIR: sessions, // nothing is read from the owner's ~/.pi
      PI_CODING_AGENT_SESSION_DIR: sessions,
      ...env
    }
  })
  apps.push(app)
  const win = await app.firstWindow()
  const errors: string[] = []
  win.on('pageerror', (e) => errors.push(e.message))
  win.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && errors.push(m.text()))
  await win.setViewportSize({ width: 1400, height: 900 })
  const answer = async (dir: string): Promise<void> =>
    void (await app.evaluate(({ dialog }, d) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [d] })
    }, dir))
  return { app, win, errors, answer }
}

const box = async (l: Locator): Promise<{ x: number; y: number; width: number; height: number }> => {
  const b = await l.boundingBox()
  if (!b) throw new Error('not laid out')
  return b
}

// Playwright's page.screenshot can hang in a hidden window; capturePage doesn't.
async function shoot(app: ElectronApplication, win: Page, name: string): Promise<void> {
  const shots = process.env.SHOTS
  if (!shots) return
  mkdirSync(shots, { recursive: true })
  await win.emulateMedia({ colorScheme: null }) // follow nativeTheme, not Playwright's default light
  for (const scheme of ['dark', 'light'] as const) {
    await app.evaluate(({ nativeTheme }, t) => void (nativeTheme.themeSource = t), scheme)
    await win.waitForFunction((dark) => matchMedia('(prefers-color-scheme: dark)').matches === dark, scheme === 'dark')
    const png = await app.evaluate(async ({ BrowserWindow }) => {
      const wc = BrowserWindow.getAllWindows()[0].webContents
      // A hidden window paints only when asked: the first capture can still hold an old frame.
      wc.invalidate()
      await wc.capturePage()
      await new Promise((r) => setTimeout(r, 300))
      return (await wc.capturePage()).toPNG().toString('base64')
    })
    writeFileSync(join(shots, `${name}-${scheme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => void (nativeTheme.themeSource = 'system'))
}

test('first run: no wordmark, "Choose folder", and the model chip waits for a folder', async () => {
  const { app, win, errors } = await launch(temp(), temp())
  await expect(win.getByRole('heading', { name: 'What should we work on?' })).toBeVisible()
  expect(await win.evaluate(() => document.body.innerText)).not.toMatch(/OPM/)
  await expect(win.getByRole('button', { name: 'Choose folder' })).toBeEnabled()
  const model = win.getByRole('button', { name: /^Model:/ })
  await expect(model).toBeDisabled()
  await expect(model).toHaveAttribute('title', 'Choose a folder first')
  await shoot(app, win, 'first-run-desktop')
  expect(errors).toEqual([])
})

test('a remembered folder: Pi starts at launch, the model menu works before any message, the pick is used', async () => {
  const profile = temp()
  const sessions = temp()
  const folder = temp()
  const first = await launch(profile, sessions)
  await first.answer(folder)
  await first.win.getByRole('button', { name: 'Choose folder' }).click()
  await expect(first.win.getByTestId('session-folder')).toHaveText(folder)
  await first.app.close()

  const { app, win, errors } = await launch(profile, sessions)
  // No click: the session is already running in the last folder.
  await expect(win.getByTestId('session-folder')).toHaveText(folder)
  await expect(win.getByRole('heading', { name: 'What should we work on?' })).toBeVisible()
  // Pi writes nothing before the first message, so the empty session has no sidebar entry.
  await expect(win.getByRole('complementary', { name: 'Sessions' })).toContainText('No sessions yet')
  const model = win.getByRole('button', { name: 'Model: Fake Model · Medium' })
  await expect(model).toBeEnabled()
  await model.click()
  await win.getByRole('menuitem', { name: 'More models' }).click()
  await win.getByRole('option', { name: /^Fake Model 2,/ }).click()
  await expect(win.getByRole('button', { name: /^Model: Fake Model 2/ })).toBeVisible()
  await shoot(app, win, 'remembered-folder-desktop')

  const input = win.getByRole('combobox', { name: 'Message' })
  await input.fill('model: which one?')
  await input.press('Enter')
  await expect(win.getByRole('log')).toContainText('Answered by fake-model-2.')
  expect(errors).toEqual([])
})

test('at most one empty session: moving folders, Ctrl+N and opening a sidebar session leave no extra Pi or file', async () => {
  const sessions = temp()
  const [a, b] = [temp(), temp()]
  // A saved session, so the sidebar has exactly one entry of its own.
  mkdirSync(join(sessions, 'saved'))
  writeFileSync(
    join(sessions, 'saved', '2026-12-08T00-00-00-000Z_saved.jsonl'),
    [
      { type: 'session', version: 3, id: 'saved', timestamp: '2026-12-08T00:00:00.000Z', cwd: a },
      { type: 'message', id: 'm1', parentId: null, message: { role: 'user', content: 'An earlier chat', timestamp: 1 } }
    ]
      .map((e) => JSON.stringify(e))
      .join('\n') + '\n'
  )
  // This fake Pi writes its session file at start, so leftovers would show.
  const { win, errors, answer } = await launch(temp(), sessions, { FAKE_PI_EAGER_SESSION: '1' })
  const eager = (): string[] =>
    existsSync(join(sessions, 'eager')) ? readdirSync(join(sessions, 'eager')).filter((f) => f.startsWith('fake-')) : []
  const folder = win.getByTestId('session-folder')
  const sidebar = win.getByRole('complementary', { name: 'Sessions' })

  await answer(a)
  await win.getByRole('button', { name: 'Choose folder' }).click()
  await expect(folder).toHaveText(a)
  await expect.poll(eager).toHaveLength(1)

  // "Choose another folder…" moves the empty session: its Pi closes, its file goes, one Pi runs in b.
  await answer(b)
  await win.getByRole('button', { name: /^Folder: / }).click()
  await win.getByRole('option', { name: 'Choose another folder…' }).click()
  await expect(folder).toHaveText(b)
  await expect.poll(eager).toHaveLength(1)
  const inB = eager()[0]

  // A recent folder does the same.
  await win.getByRole('button', { name: /^Folder: / }).click()
  await win.getByRole('option', { name: new RegExp(`^${a.split(/[\\/]/).pop()}`) }).click()
  await expect(folder).toHaveText(a)
  await expect.poll(eager).toHaveLength(1)
  expect(eager()).not.toContain(inB)

  // Ctrl+N on the empty session starts no second Pi; the caret goes to the composer.
  const inA = eager()[0]
  await win.locator('body').click({ position: { x: 700, y: 10 } })
  await win.keyboard.press('ControlOrMeta+n')
  await expect(win.getByRole('combobox', { name: 'Message' })).toBeFocused()
  await win.getByRole('button', { name: 'New session' }).click()
  await win.waitForTimeout(300)
  expect(eager()).toEqual([inA])
  await expect(folder).toHaveText(a)

  // Opening the saved session from the sidebar closes the empty one and removes its file; the sidebar keeps only
  // the saved session.
  await sidebar.getByText('An earlier chat').click()
  await expect(win.getByRole('log')).toContainText('An earlier chat')
  await expect.poll(eager).toEqual([])
  await expect(sidebar.locator('[data-row]')).toHaveCount(1)
  expect(errors).toEqual([])
})

test('layout: heading, box, folder chip under it; one toolbar row at 1400 and 390 px; docked after the first message', async () => {
  const { app, win, errors, answer } = await launch(temp(), temp(), { FAKE_PI_LONG_MODEL: '1' })
  const folderDir = temp()
  await answer(folderDir)
  await win.getByRole('button', { name: 'Choose folder' }).click()
  await expect(win.getByTestId('session-folder')).toHaveText(folderDir)

  const heading = win.getByRole('heading', { name: 'What should we work on?' })
  const input = win.getByRole('combobox', { name: 'Message' })
  const chip = win.getByRole('button', { name: /^Folder: / })
  const composer = win.locator('div:has(> textarea[aria-label="Message"])')
  const attach = win.locator('label:has(input[aria-label="Attach files"])')
  const perm = win.getByRole('button', { name: /^Permissions: / })
  const model = win.getByRole('button', { name: /^Model: / })
  const mic = win.getByRole('button', { name: /voice input/ })
  const send = win.getByRole('button', { name: 'Send' })

  // Wait for the shell to switch layouts (the compact top bar shows below 700 px) before measuring.
  const resize = async (width: number, height: number): Promise<void> => {
    await win.setViewportSize({ width, height })
    await expect(win.getByTestId('shell-topbar')).toHaveCount(width <= 700 ? 1 : 0)
  }

  const tps = win.getByTestId('tps')
  const ring = win.getByRole('img', { name: /^Context:/ })

  /**
   * Every toolbar control on one row (vertical centres within 2 px), in v7's order from left to right; with
   * `stats`, tok/s and the context ring too (they show once a reply has come in).
   */
  const oneRow = async (stats = false): Promise<void> => {
    const items = stats ? [attach, perm, model, tps, ring, mic, send] : [attach, perm, model, mic, send]
    const boxes = await Promise.all(items.map(box))
    const centres = boxes.map((b) => b.y + b.height / 2)
    expect(Math.max(...centres) - Math.min(...centres)).toBeLessThanOrEqual(2)
    const xs = boxes.map((b) => b.x)
    expect([...xs].sort((p, q) => p - q)).toEqual(xs)
    for (let i = 1; i < boxes.length; i++) expect(boxes[i].x).toBeGreaterThanOrEqual(boxes[i - 1].x + boxes[i - 1].width)
    const c = await box(composer)
    for (const b of boxes) expect(b.x + b.width).toBeLessThanOrEqual(c.x + c.width)
  }

  // New-session screen: heading, then the box, then the folder chip under its left edge.
  const h = await box(heading)
  const c = await box(composer)
  const f = await box(chip)
  expect(h.y + h.height).toBeLessThanOrEqual(c.y)
  expect(f.y).toBeGreaterThanOrEqual(c.y + c.height)
  expect(Math.abs(f.x - c.x)).toBeLessThanOrEqual(2)
  expect(c.y + c.height / 2).toBeLessThan(900 / 2 + 60) // around or a little above the middle
  await expect(model).toHaveAttribute('aria-label', /^Model: Qwen3 Coder 30B A3B Instruct Q4_K_M 128K Long Context/)
  await oneRow()
  await expect(perm.getByText(/./)).toBeVisible() // the permission name shows at desktop width
  await shoot(app, win, 'new-session-desktop')

  await resize(390, 844)
  await oneRow()
  // Below 480 px the permission chip is its icon; its name stays in aria-label.
  await expect(perm).toHaveAttribute('aria-label', /^Permissions: \S/)
  await expect(perm).toHaveAttribute('title', /^Permissions: \S/)
  await expect(perm.getByText(/./)).toBeHidden()
  expect(await perm.evaluate((el) => el.getBoundingClientRect().width)).toBeLessThanOrEqual(48)
  await shoot(app, win, 'new-session-phone')
  await resize(1400, 900)

  await input.fill('hello')
  await input.press('Enter')
  await expect(win.getByRole('log').locator('[data-label="You"]')).toHaveText('hello')
  await expect(heading).toBeHidden()
  await expect(chip).toBeHidden()
  const docked = await box(composer)
  expect(docked.y + docked.height).toBeGreaterThan(900 - 60) // at the bottom
  await expect(win.getByRole('log')).toContainText('All done')
  await expect(tps).toBeVisible()
  await expect(ring).toBeVisible()
  await oneRow(true)
  await shoot(app, win, 'conversation-desktop')
  await resize(390, 844)
  await oneRow(true)
  // The long model name is cut with an ellipsis, not wrapped.
  expect(await model.evaluate((el) => (el.querySelector('span')?.scrollWidth ?? 0) > (el.querySelector('span')?.clientWidth ?? 0))).toBe(true)
  await shoot(app, win, 'conversation-phone')
  expect(errors).toEqual([])
})
