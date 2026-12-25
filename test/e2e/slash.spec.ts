import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { APP_COMMANDS } from '../../src/renderer/src/features/chat/builtins'

// The composer's slash-command list against the fake Pi, whose get_commands lists permissions/undo with their opm-
// aliases, a prompt template and a skill. Set SHOTS=<dir> to also save screenshots, dark and light.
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

interface Sent {
  type: string
  message: string
}

let trace = ''
async function launch(): Promise<{ app: ElectronApplication; win: Page; errors: string[]; sent: () => Sent[] }> {
  const folder = temp()
  const agentDir = temp() // nothing is read from the owner's ~/.pi
  const log = join(temp(), 'messages.log')
  trace = join(temp(), 'trace.log')
  app = await electron.launch({
    args: [resolve('out/main/index.js'), `--user-data-dir=${temp()}`],
    env: {
      ...process.env,
      OPM_PI_BIN: `node "${resolve('test/fake-pi/fake-pi.mjs')}"`,
      PI_CODING_AGENT_DIR: agentDir,
      PI_CODING_AGENT_SESSION_DIR: agentDir,
      FAKE_PI_MESSAGE_LOG: log,
      DIAG_LOG: trace,
      FAKE_PI_DELTA_MS: '100' // a `busy:` run lasts several seconds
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
  await win.getByRole('button', { name: 'Choose folder' }).click()
  await expect(win.getByRole('button', { name: /^Model:/ })).toBeEnabled() // Pi has started
  const sent = (): Sent[] =>
    existsSync(log)
      ? readFileSync(log, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l) as Sent)
      : []
  return { app, win, errors, sent }
}

// Playwright's page.screenshot can hang in a hidden window; capturePage doesn't.
async function shoot(a: ElectronApplication, win: Page, name: string): Promise<void> {
  const shots = process.env.SHOTS
  if (!shots) return
  mkdirSync(shots, { recursive: true })
  await win.emulateMedia({ colorScheme: null }) // follow nativeTheme
  for (const scheme of ['dark', 'light'] as const) {
    await a.evaluate(({ nativeTheme }, t) => void (nativeTheme.themeSource = t), scheme)
    await win.waitForFunction((dark) => matchMedia('(prefers-color-scheme: dark)').matches === dark, scheme === 'dark')
    const png = await a.evaluate(async ({ BrowserWindow }) => {
      const wc = BrowserWindow.getAllWindows()[0].webContents
      wc.invalidate()
      await wc.capturePage()
      await new Promise((r) => setTimeout(r, 300))
      return (await wc.capturePage()).toPNG().toString('base64')
    })
    writeFileSync(join(shots, `${name}-${scheme}.png`), Buffer.from(png, 'base64'))
  }
  await a.evaluate(({ nativeTheme }) => void (nativeTheme.themeSource = 'system'))
}

test('on the new-session screen, / lists the commands without opm- names; keys pick one without sending', async () => {
  const { app: a, win, errors, sent } = await launch()
  await expect(win.getByRole('heading', { name: 'What should we work on?' })).toBeVisible()
  const box = win.getByRole('combobox', { name: 'Message' })
  await box.press('/')
  const list = win.getByRole('listbox', { name: 'Commands' })
  // The app's own commands come first (builtins), then Pi's.
  await expect(list.getByRole('option')).toHaveCount(APP_COMMANDS.length + 4)
  await expect(list.getByRole('option').first()).toHaveText(/^\/clearStart a new session/)
  await expect(list.getByRole('option').locator('nth=-4')).toHaveText(/^\/fix-testsFix failing tests/)
  await expect(list.getByRole('option').locator('nth=-3')).toHaveText(/^\/permissionsSet the permission level/)
  await expect(list.getByRole('option').locator('nth=-2')).toHaveText(/^\/skill:reviewReview a diff/)
  await expect(list.getByRole('option').locator('nth=-1')).toHaveText(/^\/undoPut back/)
  await expect(box).toHaveAttribute('aria-expanded', 'true')
  await box.press('ArrowUp') // wraps to /undo
  await box.press('ArrowUp')
  await box.press('ArrowUp')
  await expect(list.getByRole('option', { selected: true })).toContainText('/permissions')
  await shoot(a, win, 'slash-list-desktop')
  await win.setViewportSize({ width: 390, height: 844 })
  await shoot(a, win, 'slash-list-phone')
  await win.setViewportSize({ width: 1400, height: 900 })

  await box.press('Enter')
  await expect(box).toHaveValue('/permissions ')
  await expect(list).toHaveCount(0)
  await box.pressSequentially('und')
  await expect(box).toHaveValue('/permissions und') // a space closed the list: arguments are typed freely
  await expect(list).toHaveCount(0)

  await box.fill('')
  await box.press('/')
  await box.pressSequentially('ki')
  await expect(list.getByRole('option')).toHaveText([/^\/skill:review/])
  await box.press('Escape')
  await expect(list).toHaveCount(0)
  await expect(box).toHaveValue('/ki')
  expect(sent()).toEqual([{ type: 'prompt', message: '/opm-permissions ask' }]) // only the level every Pi gets at start
  expect(errors).toEqual([])
})

test('/permissions full moves the chip and sends the internal command; an invalid level goes as typed', async () => {
  const { win, errors, sent } = await launch()
  const box = win.getByRole('combobox', { name: 'Message' })
  await box.fill('/permissions full')
  await box.press('Enter')
  await expect(win.getByRole('button', { name: 'Permissions: Full access' })).toBeVisible()
  await expect.poll(() => sent()).toContainEqual({ type: 'prompt', message: '/opm-permissions full' })
  expect(sent().map((s) => s.message)).not.toContain('/permissions full')
  await expect(box).toHaveValue('')

  await box.fill('/permissions yolo')
  await box.press('Enter')
  await expect.poll(() => sent()).toContainEqual({ type: 'prompt', message: '/permissions yolo' })
  await expect(win.getByRole('button', { name: 'Permissions: Full access' })).toBeVisible()
  expect(errors).toEqual([])
})

test('during a run an extension command shows a note and is not sent; a prompt template steers', async () => {
  const { win, errors, sent } = await launch()
  const box = win.getByRole('combobox', { name: 'Message' })
  await box.fill('busy: build it and look around')
  await box.press('Enter')
  await expect(win.getByRole('button', { name: 'Stop' })).toBeVisible()

  // Pasted with a trailing space: the slash list never opens, so this composer never loaded Pi's commands.
  await box.fill('/undo ')
  await expect(win.getByRole('listbox', { name: 'Commands' })).toHaveCount(0)
  await box.press('Enter')
  await expect(win.getByRole('status').filter({ hasText: 'Wait for the run to finish to run /undo' })).toBeVisible()
  expect(sent().map((s) => s.message)).not.toContain('/undo')

  await box.fill('/fix-tests')
  await box.press('Escape')
  await box.press('Enter')
  await expect.poll(() => sent()).toContainEqual({ type: 'steer', message: '/fix-tests' })

  // Alt+Enter with the list open queues a follow-up instead of inserting the name.
  await box.fill('/fix-tests')
  await expect(win.getByRole('listbox', { name: 'Commands' })).toBeVisible()
  await box.press('Alt+Enter')
  const pressed = Date.now()
  await win.waitForTimeout(1500)
  const lines = readFileSync(trace, 'utf8').trim().split('\n').map((l) => l.replace(/^\d+/, (d) => String(Number(d) - pressed)).slice(0, 130))
  process.stdout.write(`DIAG box=${JSON.stringify(await box.inputValue())} list=${await win.getByRole('listbox').count()}\n${lines.map((l) => `DIAG ${l}`).join('\n')}\n`)
  process.stdout.write((await win.locator('body').innerText()).split('\n').map((l) => `DIAG page ${l}`).join('\n') + '\n')
  await expect.poll(() => sent()).toContainEqual({ type: 'follow_up', message: '/fix-tests' })
  expect(errors).toEqual([])
})
