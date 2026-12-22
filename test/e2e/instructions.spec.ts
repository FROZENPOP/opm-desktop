import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { PiApi } from '../../src/shared/ipc'

declare global {
  interface Window {
    pi: PiApi
  }
}

// Each test gets its own Electron profile, sessions dir and Pi agent dir (never the owner's ~/.pi/agent).
const created: string[] = []
const apps: ElectronApplication[] = []
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'opm-desktop-e2e-'))
  created.push(dir)
  return dir
}

async function launch(agent: string): Promise<{ app: ElectronApplication; win: Page; errors: string[] }> {
  const app = await electron.launch({
    args: [resolve('out/main/index.js'), `--user-data-dir=${temp()}`],
    env: {
      ...process.env,
      OPM_PI_BIN: `node "${resolve('test/fake-pi/fake-pi.mjs')}"`,
      PI_CODING_AGENT_SESSION_DIR: temp(),
      PI_CODING_AGENT_DIR: agent
    }
  })
  apps.push(app)
  const win = await app.firstWindow()
  await win.emulateMedia({ colorScheme: null })
  const errors: string[] = []
  win.on('pageerror', (e) => errors.push(e.message))
  win.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && errors.push(m.text()))
  await expect(win.getByRole('button', { name: 'Settings' }).first()).toBeVisible()
  return { app, win, errors }
}

test.afterEach(async () => {
  for (const app of apps.splice(0)) await app.close().catch(() => {})
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

async function openSettings(win: Page): Promise<ReturnType<Page['getByRole']>> {
  await win.keyboard.press('ControlOrMeta+,')
  const dialog = win.getByRole('dialog', { name: 'Settings' })
  await expect(dialog).toBeVisible()
  return dialog
}

/** The page as the hidden window draws it (Playwright's page.screenshot can hang in a hidden window). */
async function capture(app: ElectronApplication, name: string, width: number, height: number): Promise<void> {
  const png = await app.evaluate(async ({ BrowserWindow }, [w, h]) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setContentSize(w, h)
    await new Promise((r) => setTimeout(r, 300))
    return (await win.webContents.capturePage()).toPNG().toString('base64')
  }, [width, height])
  mkdirSync('test-results/screens', { recursive: true })
  writeFileSync(`test-results/screens/${name}.png`, Buffer.from(png, 'base64'))
}

/**
 * What Pi itself loads as the global (agent-folder) context file, by Pi 1.8's own loader (a devDependency, loaded by
 * the test only; it is ESM, so a dynamic import).
 */
async function piGlobal(agent: string): Promise<{ path: string; content: string } | undefined> {
  const { loadProjectContextFiles } = await import('@earendil-works/pi-coding-agent')
  return loadProjectContextFiles({ cwd: temp(), agentDir: agent }).find((f) => f.path.toLowerCase().startsWith(agent.toLowerCase()))
}

test('no file: empty box and the AGENTS.md path; typing saves it where Pi reads it, on pause, blur and close', async () => {
  const agent = temp()
  const { app, win, errors } = await launch(agent)
  const dialog = await openSettings(win)
  const box = dialog.getByRole('textbox', { name: 'Instructions' })
  await expect(box).toHaveValue('')
  await expect(dialog.getByText(join(agent, 'AGENTS.md'), { exact: true })).toBeVisible()
  await box.click()
  await win.keyboard.press('Tab') // blur with nothing typed
  expect(readdirSync(agent)).toEqual([]) // nothing created until non-empty text is saved

  // Typing, then a pause: saved without leaving the box.
  await box.click()
  await win.keyboard.type('Use tabs.')
  await expect(dialog.getByRole('status')).toHaveText('Saved')
  await expect(box).toBeFocused()
  expect(readFileSync(join(agent, 'AGENTS.md'), 'utf8')).toBe('Use tabs.')
  expect(readdirSync(agent)).toEqual(['AGENTS.md']) // the temp file was renamed, not left behind
  expect(await piGlobal(agent)).toEqual({ path: join(agent, 'AGENTS.md'), content: 'Use tabs.' })

  // Blur saves at once (well inside the 500 ms pause).
  await win.keyboard.press('Enter')
  await win.keyboard.type('Ünïcode ✓')
  await win.keyboard.press('Tab')
  await expect.poll(() => readFileSync(join(agent, 'AGENTS.md'), 'utf8'), { timeout: 400 }).toBe('Use tabs.\nÜnïcode ✓')

  // Closing Settings right after typing saves too.
  await box.click()
  await win.keyboard.press('End')
  await win.keyboard.type(' bye')
  await win.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  // Reopening at once shows the saved text (the read waits for the save), and it is on disk.
  await openSettings(win)
  await expect(box).toHaveValue('Use tabs.\nÜnïcode ✓ bye')
  expect(readFileSync(join(agent, 'AGENTS.md'), 'utf8')).toBe('Use tabs.\nÜnïcode ✓ bye')

  // Screenshots: light and dark, desktop and phone.
  for (const mode of ['light', 'dark'] as const) {
    await dialog.getByRole('radio', { name: mode === 'light' ? 'Light' : 'Dark' }).click()
    await capture(app, `instructions-${mode}-desktop`, 1400, 900)
    await capture(app, `instructions-${mode}-phone`, 390, 844)
  }
  expect(errors).toEqual([])
})

test('an existing CRLF CLAUDE.md is edited in place, keeping CRLF; Load from file… replaces it; cancel and big files change nothing', async () => {
  const agent = temp()
  writeFileSync(join(agent, 'CLAUDE.md'), 'Old rules.\r\n')
  const { app, win, errors } = await launch(agent)
  const dialog = await openSettings(win)
  const box = dialog.getByRole('textbox', { name: 'Instructions' })
  await expect(box).toHaveValue('Old rules.\n')
  await expect(dialog.getByText(join(agent, 'CLAUDE.md'), { exact: true })).toBeVisible()

  const pick = (file: string | null): Promise<void> =>
    app.evaluate(({ dialog: d }, f) => {
      d.showOpenDialog = async () => (f ? { canceled: false, filePaths: [f] } : { canceled: true, filePaths: [] })
    }, file)
  const load = dialog.getByRole('button', { name: 'Load from file…' })

  await pick(null)
  await load.click()
  await expect(box).toHaveValue('Old rules.\n')
  await box.focus()
  await win.keyboard.press('Tab') // a blur with no edit writes nothing
  expect(readFileSync(join(agent, 'CLAUDE.md'), 'utf8')).toBe('Old rules.\r\n')

  const source = join(temp(), 'mine.md')
  writeFileSync(source, '# Mine\n\nAlways run the tests.\n')
  await pick(source)
  await load.click()
  await expect(box).toHaveValue('# Mine\n\nAlways run the tests.\n')
  await expect(dialog.getByRole('status')).toHaveText('Saved')
  const crlf = '# Mine\r\n\r\nAlways run the tests.\r\n' // the file's own line endings
  expect(readFileSync(join(agent, 'CLAUDE.md'), 'utf8')).toBe(crlf)
  expect(readdirSync(agent)).toEqual(['CLAUDE.md']) // not shadowed by a new AGENTS.md
  expect((await piGlobal(agent))?.content).toBe(crlf)

  const big = join(temp(), 'big.txt')
  writeFileSync(big, 'x'.repeat(256 * 1024 + 1))
  await pick(big)
  await load.click()
  await expect(dialog.getByRole('alert')).toHaveText("big.txt is over 256 KB. Pi's instructions must be 256 KB or less.")
  await expect(box).toHaveValue('# Mine\n\nAlways run the tests.\n')
  expect(readFileSync(join(agent, 'CLAUDE.md'), 'utf8')).toBe(crlf)
  expect(errors).toEqual([])
})

test('a CLAUDE.md that is not UTF-8 is shown as an error, the box is disabled, and closing writes nothing', async () => {
  const agent = temp()
  const cp1252 = Buffer.from('Caf\xe9 rules', 'latin1') // Windows-1252 "Café rules"
  writeFileSync(join(agent, 'CLAUDE.md'), cp1252)
  const { win } = await launch(agent)
  const dialog = await openSettings(win)
  await expect(dialog.getByRole('alert')).toContainText(`${join(agent, 'CLAUDE.md')} isn't UTF-8 text`)
  await expect(dialog.getByRole('textbox', { name: 'Instructions' })).toBeDisabled()
  await expect(dialog.getByRole('button', { name: 'Load from file…' })).toBeDisabled()
  await win.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await openSettings(win) // a save on close would have run before this read
  expect(readFileSync(join(agent, 'CLAUDE.md'))).toEqual(cp1252)
  expect(readdirSync(agent)).toEqual(['CLAUDE.md'])
})

test('setInstructions rejects bad input; a failed write shows the error and keeps the text', async () => {
  const agent = temp()
  const file = join(agent, 'AGENTS.md')
  writeFileSync(file, 'locked')
  const { win } = await launch(agent)
  const reject = (v: unknown): Promise<string> =>
    win.evaluate((x) => window.pi.setInstructions!(x as string).then(() => 'resolved', (e: Error) => e.message), v)
  expect(await reject(42)).toContain('The instructions must be text.')
  expect(await reject('x'.repeat(256 * 1024 + 1))).toContain('over 256 KB')
  expect(readFileSync(file, 'utf8')).toBe('locked')

  const dialog = await openSettings(win)
  const box = dialog.getByRole('textbox', { name: 'Instructions' })
  await expect(box).toHaveValue('locked')
  // The save must fail: on Windows the rename onto a read-only file does; on macOS it goes by the folder's permissions.
  const [locked, unlocked] = process.platform === 'win32' ? [0o444, 0o644] : [0o555, 0o755]
  const target = process.platform === 'win32' ? file : agent
  chmodSync(target, locked)
  try {
    await box.fill('my edit')
    await win.keyboard.press('Tab')
    await expect(dialog.getByRole('alert')).toContainText(`Couldn't save ${file}`)
    await expect(box).toHaveValue('my edit')
    expect(readFileSync(file, 'utf8')).toBe('locked')
    expect(readdirSync(agent)).toEqual(['AGENTS.md'])
  } finally {
    chmodSync(target, unlocked)
  }
  // Once it can be written, the next blur saves.
  await box.focus()
  await win.keyboard.press('Tab')
  await expect(dialog.getByRole('status')).toHaveText('Saved')
  expect(readFileSync(file, 'utf8')).toBe('my edit')
  expect(existsSync(join(agent, 'CLAUDE.md'))).toBe(false)
})
