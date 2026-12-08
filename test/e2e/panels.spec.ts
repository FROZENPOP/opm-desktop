import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// The right pane's Context and Environment tabs against the fake Pi: stats after a reply, Pi's commands, a manual
// compact, and Pi's version. Set SHOTS=<dir> to also save screenshots of the three tabs, dark and light.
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

test('Context shows tokens and compaction, Environment shows Pi and its commands', async () => {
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
  const tab = (name: string): ReturnType<typeof win.getByRole> => win.getByRole('tab', { name })
  const panel = (name: string): ReturnType<typeof win.getByRole> => win.getByRole('tabpanel', { name })
  const shoot = async (name: string): Promise<void> => {
    if (!shots) return
    for (const scheme of ['dark', 'light'] as const) {
      await win.emulateMedia({ colorScheme: scheme })
      await win.screenshot({ path: join(shots, `${name}-${scheme}.png`) })
    }
  }

  await win.getByRole('button', { name: 'Choose folder' }).click()
  const box = win.getByRole('textbox', { name: 'Message' })
  if (shots) {
    // A long run with a queued follow-up, for the Activity tab.
    await box.fill('busy: build it and look around')
    await box.press('Enter')
    await expect(win.getByRole('button', { name: /Stop/ })).toBeVisible()
    await box.fill('then run the tests')
    await box.press('Alt+Enter')
    await win.getByRole('button', { name: 'Show right pane' }).click()
    await tab('Activity').click()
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
  await tab('Context').click()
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
  await tab('Environment').click()
  const env = panel('Environment')
  await expect(env.getByText('1.8.0-fake')).toBeVisible()
  await expect(env.getByText('fake/fake-model')).toBeVisible()
  await expect(env.getByText('http://localhost:11434/v1')).toBeVisible()
  await expect(env.getByRole('list', { name: 'Extension commands' })).toContainText('/opm-permissions')
  await expect(env.getByRole('list', { name: 'Prompts' })).toContainText('/fix-tests')
  await expect(env.getByRole('list', { name: 'Skills' })).toContainText('/skill:review')
  await expect(env.getByText('secret')).toHaveCount(0)
  await shoot('environment')

  await tab('Activity').click()
  await expect(panel('Activity').getByText('Nothing running.')).toBeVisible()
  await shoot('activity-empty')

  expect(errors).toEqual([])
})
