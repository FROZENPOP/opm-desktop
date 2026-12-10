import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// The right pane's Context and Environment sections against the fake Pi: stats after a reply, Pi's commands, a manual
// compact, and Pi's version; the Activity section's todo list. Set SHOTS=<dir> to also save screenshots, dark and light.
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

/** The built app against the fake Pi, in temp folders, with a folder picked for the first session. */
async function launch(): Promise<{
  win: Page
  errors: string[]
  expand: (name: string) => Promise<void>
  panel: (name: string) => Locator
  shoot: (name: string) => Promise<void>
  shots: string | undefined
}> {
  const folder = temp()
  const agentDir = temp() // its own Pi agent dir: nothing is read from the owner's ~/.pi
  mkdirSync(join(agentDir, 'sessions'))
  writeFileSync(
    join(agentDir, 'models.json'),
    JSON.stringify({ providers: { fake: { baseUrl: 'http://localhost:11434/v1', apiKey: 'secret', models: [{ id: 'fake-model' }] } } })
  )
  const shots = process.env.SHOTS
  app = await electron.launch({
    args: [resolve('out/main/index.js'), `--user-data-dir=${temp()}`],
    env: {
      ...process.env,
      OPM_PI_BIN: `node "${resolve('test/fake-pi/fake-pi.mjs')}"`,
      PI_CODING_AGENT_DIR: agentDir,
      PI_CODING_AGENT_SESSION_DIR: join(agentDir, 'sessions'),
      FAKE_PI_COMPACT_MS: '1500',
      FAKE_PI_DELTA_MS: shots ? '300' : '20'
    }
  })
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
  }, folder)
  const win = await app.firstWindow()
  const errors: string[] = []
  win.on('pageerror', (e) => errors.push(e.message))
  win.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && errors.push(m.text()))
  await win.setViewportSize({ width: 1280, height: 800 })
  // Opens a section of the right pane (a no-op when it is already open); panel is its body.
  const expand = async (name: string): Promise<void> => {
    const header = win.getByRole('button', { name, exact: true })
    if ((await header.getAttribute('aria-expanded')) !== 'true') await header.click()
  }
  const panel = (name: string): Locator =>
    win.getByRole('complementary', { name: 'Details' }).getByRole('region', { name, exact: true }).first()
  const shoot = async (name: string): Promise<void> => {
    if (!shots) return
    for (const scheme of ['dark', 'light'] as const) {
      await win.emulateMedia({ colorScheme: scheme })
      await win.screenshot({ path: join(shots, `${name}-${scheme}.png`) })
    }
  }
  await win.getByRole('button', { name: 'Choose folder' }).click()
  return { win, errors, expand, panel, shoot, shots }
}

test('Context shows tokens and compaction, Environment shows Pi and its commands', async () => {
  const { win, errors, expand, panel, shoot, shots } = await launch()
  const box = win.getByRole('combobox', { name: 'Message' })
  if (shots) {
    // A long run with a queued follow-up, for the Activity section.
    await box.fill('busy: build it and look around')
    await box.press('Enter')
    await expect(win.getByRole('button', { name: /Stop/ })).toBeVisible()
    await box.fill('then run the tests')
    await box.press('Alt+Enter')
    await win.getByRole('button', { name: 'Show right pane' }).click()
    await expand('Activity')
    await expect(panel('Activity').getByText('subagent · scout')).toBeVisible({ timeout: 60_000 })
    await shoot('activity')
    await expect(win.getByRole('button', { name: 'Send' })).toBeVisible({ timeout: 60_000 })
  } else {
    await box.fill('hello')
    await box.press('Enter')
    await expect(win.getByRole('button', { name: 'Send' })).toBeVisible()
    await win.getByRole('button', { name: 'Show right pane' }).click()
  }

  // Context: non-zero tokens once the reply has settled.
  await expand('Context')
  const context = panel('Context')
  await expect(context.getByText(/^15\.4k of 32\.8k tokens · \d+%$/)).toBeVisible()
  await expect(context.getByText('12,000')).toBeVisible()
  await expect(context.getByText('3,400')).toBeVisible()
  await expect(context.getByRole('switch', { name: 'Auto-compact' })).toHaveAttribute('aria-checked', 'true')
  await shoot('context')

  // Compact now: "Compacting…" while it runs, then context use is unknown until the next reply.
  await context.getByRole('button', { name: 'Compact now' }).click()
  await expect(context.getByRole('button', { name: 'Compacting…' })).toBeDisabled()
  await expect(context.getByRole('button', { name: 'Compact now' })).toBeEnabled({ timeout: 10_000 })
  await expect(context.getByText('? of 32.8k tokens · known after the next reply')).toBeVisible()
  await expect(context.getByRole('alert')).toHaveCount(0)
  await shoot('context-compacted')

  // Environment: Pi's version from OPM_PI_BIN --version, the endpoint, and the three commands grouped by source.
  await expand('Environment')
  const env = panel('Environment')
  await expect(env.getByText('1.8.0-fake')).toBeVisible()
  await expect(env.getByText('fake/fake-model')).toBeVisible()
  await expect(env.getByText('http://localhost:11434/v1')).toBeVisible()
  await expect(env.getByRole('list', { name: 'Extension commands' })).toContainText('/permissions')
  await expect(env.getByRole('list', { name: 'Extension commands' })).not.toContainText('/opm-')
  await expect(env.getByRole('list', { name: 'Prompts' })).toContainText('/fix-tests')
  await expect(env.getByRole('list', { name: 'Skills' })).toContainText('/skill:review')
  await expect(env.getByText('secret')).toHaveCount(0)
  await shoot('environment')

  await expand('Activity')
  await expect(panel('Activity').getByText('Nothing running.')).toBeVisible()
  await shoot('activity-empty')

  expect(errors).toEqual([])
})

test("Activity shows the session's todo list from the model's todo calls", async () => {
  const { win, errors, expand, panel, shoot } = await launch()
  const box = win.getByRole('combobox', { name: 'Message' })
  await box.fill('todo: plan the fix')
  await box.press('Enter')
  await expect(win.getByText('Two of five done.')).toBeVisible({ timeout: 30_000 })
  await win.getByRole('button', { name: 'Show right pane' }).click()
  await expand('Activity')
  const tasks = panel('Activity').getByRole('region', { name: 'Tasks' })
  await expect(tasks.getByRole('heading', { name: 'Tasks 2/5' })).toBeVisible()
  const items = tasks.getByRole('listitem')
  await expect(items).toHaveCount(5)
  await expect(items.nth(0).getByRole('img', { name: 'Done' })).toBeVisible()
  await expect(items.nth(1).getByRole('img', { name: 'Done' })).toBeVisible()
  await expect(items.nth(2).getByRole('img', { name: 'Not done' })).toBeVisible()
  await expect(items.nth(2)).toHaveText('Fix the failing test')
  await shoot('activity-todo')
  await win.setViewportSize({ width: 390, height: 800 })
  await expect(tasks.getByRole('heading', { name: 'Tasks 2/5' })).toBeVisible()
  await shoot('activity-todo-phone')

  expect(errors).toEqual([])
})
