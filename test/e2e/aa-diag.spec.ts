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

async function launch(diag: string): Promise<{ trace: string; app: ElectronApplication; win: Page; errors: string[]; sent: () => Sent[] }> {
  const folder = temp()
  const agentDir = temp() // nothing is read from the owner's ~/.pi
  const log = join(temp(), 'messages.log')
  const trace = join(temp(), 'trace.log')
  app = await electron.launch({
    args: [resolve('out/main/index.js'), `--user-data-dir=${temp()}`],
    env: {
      ...process.env,
      OPM_PI_BIN: `node "${resolve('test/fake-pi/fake-pi.mjs')}"`,
      PI_CODING_AGENT_DIR: agentDir,
      PI_CODING_AGENT_SESSION_DIR: agentDir,
      FAKE_PI_MESSAGE_LOG: log,
      DIAG: diag,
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
  return { trace, app, win, errors, sent }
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

for (let n = 0; n < 24; n++) {
  const diag = n % 2 ? 'old' : 'new'
  test(`diag ${n} ${diag}`, async () => {
    const { win, sent, trace } = await launch(diag)
    const box = win.getByRole('combobox', { name: 'Message' })
    await box.fill('busy: build it and look around')
    await box.press('Enter')
    await expect(win.getByRole('button', { name: 'Stop' })).toBeVisible()
    await box.fill('/undo ')
    await expect(win.getByRole('listbox', { name: 'Commands' })).toHaveCount(0)
    await box.press('Enter')
    await expect(win.getByRole('status').filter({ hasText: 'Wait for the run to finish to run /undo' })).toBeVisible()
    await box.fill('/fix-tests')
    await box.press('Escape')
    await box.press('Enter')
    let looks = 0
    await expect.poll(() => (looks++, sent())).toContainEqual({ type: 'steer', message: '/fix-tests' })
    const seen = Date.now()
    await box.fill('/fix-tests')
    await expect(win.getByRole('listbox', { name: 'Commands' })).toBeVisible()
    const send = win.getByRole('button', { name: /^(Send|Steer|Queue)/ })
    const pressed = Date.now()
    await box.press('Alt+Enter')
    const after = Date.now()
    await win.waitForTimeout(1500)
    const ok = sent().some((s) => s.type === 'follow_up')
    const state = `box=${JSON.stringify(await box.inputValue())} send=${await send.count()}`
    const lines = readFileSync(trace, 'utf8').trim().split('\n').slice(-6).map((l) => l.replace(/^\d+/, (d) => String(Number(d) - seen)))
    process.stdout.write(`DIAG ${diag} ${ok ? 'ok' : 'LOST'} looks=${looks} press=${pressed - seen}..${after - seen} ${state} | ${lines.join(' ; ')}\n`)
  })
}
