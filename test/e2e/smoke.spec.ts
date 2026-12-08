import { _electron as electron, expect, test } from '@playwright/test'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

test('prompt streams markdown and tool output, steer while running, then stop', async () => {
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
    win.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && errors.push(m.text()))
    await win.setViewportSize({ width: 1100, height: 800 })

    await expect(win.getByRole('heading', { name: 'What should we work on?' })).toBeVisible()
    await win.screenshot({ path: 'test-results/screens/empty.png' })
    await win.getByRole('button', { name: 'Choose folder' }).click()
    await expect(win.getByTestId('session-folder')).toHaveText(folder)

    const box = win.getByRole('textbox', { name: 'Message' })
    const send = win.getByRole('button', { name: 'Send' })
    const stop = win.getByRole('button', { name: 'Stop' })
    await box.fill('md: show me the plan')
    await box.press('Enter')

    const log = win.getByRole('log')
    await expect(log.locator('[data-label="You"]')).toHaveText('md: show me the plan')
    await expect(stop).toBeVisible()
    await expect(log.getByRole('heading', { name: 'Plan' })).toBeVisible()
    await expect(log.getByRole('table')).toBeVisible()
    await expect(log.getByText('const answer: number = 42')).toBeVisible()
    await expect(log.locator('script, img')).toHaveCount(0)

    const tool = log.getByRole('button', { name: /bash/ })
    await expect(tool).toContainText('npm test')
    await tool.click()
    const output = log.getByTestId('tool-output')
    await expect(output).toContainText('test 1 passed') // streamed before the tool ends
    await expect(output).toContainText('test 60 passed')
    await expect(tool.getByRole('img', { name: 'Done' })).toBeVisible()
    await expect(log.getByText('tests pass.')).toBeVisible()
    await expect(send).toBeVisible()
    await expect(log.getByRole('button', { name: /Thought for/ })).toBeVisible()
    await expect(win.getByTestId('tps')).toBeVisible()
    await expect(win.getByRole('img', { name: /^Context: / })).toBeVisible()

    // Scrolling up stops following; screenshots show the top of the conversation.
    await log.evaluate((el) => el.parentElement?.scrollTo(0, 0))
    const jump = win.getByRole('button', { name: 'Jump to latest' })
    await expect(jump).toBeVisible()
    for (const scheme of ['dark', 'light'] as const) {
      await win.emulateMedia({ colorScheme: scheme })
      await win.screenshot({ path: `test-results/screens/conversation-${scheme}.png` })
    }
    await win.keyboard.press('Control+b') // the shell's sidebar toggle, for the phone-width shot
    await win.setViewportSize({ width: 390, height: 800 })
    await win.screenshot({ path: 'test-results/screens/conversation-phone.png' })
    await win.setViewportSize({ width: 1100, height: 800 })
    await win.keyboard.press('Control+b')
    await jump.click()
    await expect(jump).toBeHidden()
    await expect(log.getByText('tests pass.')).toBeInViewport()

    await box.fill('slow: keep talking')
    await box.press('Enter')
    await expect(stop).toBeVisible()
    await expect(log.locator('[data-label="Pi"]').last()).toContainText('word3')
    await box.fill('turn left')
    await box.press('Enter')
    const chips = win.getByRole('list', { name: 'Queued messages' })
    await expect(chips).toContainText('Steerturn left')
    await win.screenshot({ path: 'test-results/screens/composer-running.png' })
    await win.setViewportSize({ width: 390, height: 800 })
    await win.keyboard.press('Control+b')
    await win.screenshot({ path: 'test-results/screens/composer-running-phone.png' })
    await win.keyboard.press('Control+b')
    await win.setViewportSize({ width: 1100, height: 800 })
    await stop.click()
    await expect(send).toBeVisible()
    await expect(chips).toHaveCount(0)
    await expect(box).toHaveValue('turn left') // the cleared queue comes back into the draft
    await expect(log.locator('[data-label="Pi"]').last()).not.toContainText('word999')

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
