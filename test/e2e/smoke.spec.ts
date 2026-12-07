import { _electron as electron, expect, test } from '@playwright/test'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

test('prompt streams from the fake Pi, and Stop ends a run', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'opm-desktop-e2e-'))
  const app = await electron.launch({
    args: [resolve('out/main/index.js')],
    env: { ...process.env, OPM_PI_BIN: `node "${resolve('test/fake-pi/fake-pi.mjs')}"`, FAKE_PI_DELTA_MS: '30' }
  })
  try {
    // The native folder dialog can't be driven, so answer it from the main process.
    await app.evaluate(({ dialog }, dir) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
    }, folder)
    const win = await app.firstWindow()
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.isVisible()))).toEqual([false])
    const errors: string[] = []
    win.on('pageerror', (e) => errors.push(e.message))
    win.on('console', (m) => m.type() === 'error' && errors.push(m.text()))

    await win.getByRole('button', { name: 'Choose folder' }).click()
    await expect(win.getByTestId('folder')).toHaveText(folder)
    const status = win.getByTestId('status')
    await expect(status).toHaveText('idle')

    const box = win.getByRole('textbox', { name: 'Message' })
    await box.fill('Say hello')
    await box.press('Enter')

    const log = win.getByRole('log')
    await expect(log.locator('[data-label="You"]')).toHaveText('You: Say hello')
    await expect(status).toHaveText('running')
    await expect(log.locator('[data-label="Pi"]').first()).toContainText('Hello from the fake Pi.')
    await expect(log.locator('[data-label="Tool"]')).toContainText('bash {"command":"ls"}')
    await expect(log.locator('[data-label="Pi"]').last()).toContainText('All done')
    await expect(status).toHaveText('idle')
    await expect(log.locator('[data-label="Tool"]')).toContainText('(done)')

    await box.fill('slow: keep talking')
    await box.press('Enter')
    await expect(status).toHaveText('running')
    await expect(log.locator('[data-label="Pi"]').last()).toContainText('word3')
    await win.getByRole('button', { name: 'Stop' }).click()
    await expect(status).toHaveText('idle')
    await expect(log.locator('[data-label="Pi"]').last()).not.toContainText('word199')

    expect(errors).toEqual([])
  } finally {
    await app.close()
  }
})

test('quitting while open is pending shuts the starting Pi down', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opm-desktop-e2e-'))
  const pidFile = join(dir, 'pi.pid')
  const app = await electron.launch({
    args: [resolve('out/main/index.js')],
    env: {
      ...process.env,
      OPM_PI_BIN: `node "${resolve('test/fake-pi/fake-pi.mjs')}"`,
      FAKE_PI_HUNG: '1',
      FAKE_PI_PID_FILE: pidFile
    }
  })
  await app.evaluate(({ dialog }, d) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [d] })
  }, dir)
  const win = await app.firstWindow()
  await win.getByRole('button', { name: 'Choose folder' }).click()
  await expect(win.getByText('Starting Pi…')).toBeVisible()
  await expect.poll(() => existsSync(pidFile)).toBe(true)
  const pid = Number(readFileSync(pidFile, 'utf8'))
  expect(alive(pid)).toBe(true)

  await app.evaluate(({ app }) => app.quit())
  await app.waitForEvent('close')
  // The hung Pi ignores stdin EOF, so this also covers the 5 s kill.
  await expect.poll(() => alive(pid), { timeout: 10_000 }).toBe(false)
})

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
