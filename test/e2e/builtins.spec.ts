import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { APP_COMMANDS } from '../../src/renderer/src/features/chat/builtins'

// The app's own slash commands (ARCHITECTURE.md "builtins") against the fake Pi, which forks, clones, exports and
// answers get_tree like Pi. Set SHOTS=<dir> to also save screenshots, dark and light.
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
interface Launched {
  app: ElectronApplication
  win: Page
  errors: string[]
  sent: () => Sent[]
  folder: string
  sessions: string
}

async function launch(env: Record<string, string> = {}): Promise<Launched> {
  const folder = temp()
  const sessions = temp()
  const log = join(temp(), 'messages.log')
  app = await electron.launch({
    args: [resolve('out/main/index.js'), `--user-data-dir=${temp()}`],
    env: {
      ...process.env,
      OPM_PI_BIN: `node "${resolve('test/fake-pi/fake-pi.mjs')}"`,
      PI_CODING_AGENT_SESSION_DIR: sessions,
      FAKE_PI_MESSAGE_LOG: log,
      FAKE_PI_COMPACT_MS: '300',
      ...env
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
  const sent = (): Sent[] =>
    existsSync(log)
      ? readFileSync(log, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l) as Sent)
      : []
  return { app, win, errors, sent, folder, sessions }
}

/** A fresh session in the (mocked) chosen folder. */
async function start(win: Page): Promise<void> {
  await win.getByRole('button', { name: 'Choose folder' }).click()
  await expect(win.getByRole('button', { name: /^Model:/ })).toBeEnabled() // Pi has started
}

/**
 * A saved session: "Plan the parser" → "Plan ready." → "Write the tests" → "Tests written.", plus an abandoned branch
 * after the first reply ("An abandoned idea" → "Dropped."). The current leaf is "Tests written.".
 */
function seed(folder: string, sessions: string): string {
  const dir = join(sessions, 'seeded')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, '2026-12-09T10-00-00-000Z_seeded.jsonl')
  const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
  const ai = { api: 'fake', provider: 'fake', model: 'fake-model', usage, stopReason: 'stop' }
  const at = (min: number): string => `2026-12-09T10:${String(min).padStart(2, '0')}:00.000Z`
  const msg = (id: string, parentId: string | null, min: number, message: object): object => ({ type: 'message', id, parentId, timestamp: at(min), message })
  const entries = [
    { type: 'session', version: 3, id: 'seeded', timestamp: at(0), cwd: folder },
    msg('u1', null, 1, { role: 'user', content: 'Plan the parser', timestamp: 1 }),
    msg('a1', 'u1', 2, { ...ai, role: 'assistant', content: [{ type: 'text', text: 'Plan ready.' }], timestamp: 2 }),
    msg('u3', 'a1', 3, { role: 'user', content: 'An abandoned idea', timestamp: 3 }),
    msg('a3', 'u3', 4, { ...ai, role: 'assistant', content: [{ type: 'text', text: 'Dropped.' }], timestamp: 4 }),
    msg('u2', 'a1', 5, { role: 'user', content: 'Write the tests', timestamp: 5 }),
    msg('a2', 'u2', 6, { ...ai, role: 'assistant', content: [{ type: 'text', text: 'Tests written.' }], timestamp: 6 })
  ]
  writeFileSync(file, entries.map((e) => JSON.stringify(e)).join('\n') + '\n')
  return file
}

const sidebar = (win: Page): ReturnType<Page['getByRole']> => win.getByRole('complementary', { name: 'Sessions' })
const rows = (win: Page, name: RegExp): ReturnType<Page['getByRole']> => sidebar(win).getByRole('button', { name })

async function resumeSeeded(win: Page): Promise<void> {
  await rows(win, /Plan the parser/).click()
  await expect(win.getByRole('log').getByText('Tests written.')).toBeVisible()
}

const box = (win: Page): ReturnType<Page['getByRole']> => win.getByRole('combobox', { name: 'Message' })
async function command(win: Page, text: string): Promise<void> {
  await box(win).fill(text)
  await box(win).press('Enter')
}
const notice = (win: Page, text: string): ReturnType<Page['getByText']> => win.getByText(text, { exact: true })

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

test('the slash list shows the app commands first; /help lists them and the shortcuts; none reaches Pi', async () => {
  const { app: a, win, errors, sent } = await launch()
  await start(win)
  await box(win).press('/')
  const list = win.getByRole('listbox', { name: 'Commands' })
  await expect(list.getByRole('option')).toHaveCount(APP_COMMANDS.length + 4)
  const app = [...APP_COMMANDS].sort((x, y) => x.name.localeCompare(y.name))
  await expect(list.getByRole('option').first()).toHaveText(`/${app[0].name}${app[0].description}`)
  await expect(list.getByRole('option').nth(APP_COMMANDS.length)).toHaveText(/^\/fix-tests/)
  await shoot(a, win, 'builtins-slash-list')

  await box(win).fill('/help')
  await box(win).press('Enter')
  const help = win.getByRole('dialog', { name: 'Commands and shortcuts' })
  await expect(help).toBeVisible()
  for (const c of APP_COMMANDS) await expect(help.getByText(`/${c.name}`, { exact: true })).toBeVisible()
  const keys =
    process.platform === 'darwin'
      ? ['Enter', 'Shift+Enter', 'Option+Enter', 'Esc', '⌘N', '⌘F', '⌘K', '⌘B', '⌘J', '⌘,', '⌘= / ⌘-', '⌘0']
      : ['Enter', 'Shift+Enter', 'Alt+Enter', 'Esc', 'Ctrl+N', 'Ctrl+F', 'Ctrl+K', 'Ctrl+B', 'Ctrl+J', 'Ctrl+,', 'Ctrl+= / Ctrl+-', 'Ctrl+0']
  for (const k of keys) await expect(help.getByText(k, { exact: true })).toBeVisible()
  await shoot(a, win, 'builtins-help')
  await help.press('Escape')
  await expect(help).toHaveCount(0)
  await command(win, '/hotkeys')
  await expect(win.getByRole('dialog', { name: 'Commands and shortcuts' })).toBeVisible()
  await win.getByRole('button', { name: 'Close' }).click()

  expect(sent()).toEqual([{ type: 'prompt', message: '/opm-permissions ask' }]) // only the level every Pi gets at start
  expect(errors).toEqual([])
})

test('/help scrolls to its last shortcut in a short window; /tree and the quit question stay whole and centred', async () => {
  const { app: a, win, errors, folder, sessions } = await launch({ FAKE_PI_DELTA_MS: '100' })
  seed(folder, sessions)
  await resumeSeeded(win)
  const sizes = [
    { name: 'desktop', width: 1100, height: 600 },
    { name: 'phone', width: 390, height: 600 }
  ]
  /** The dialog's edges, all inside the window with the backdrop's 16 px around it, and the same space on both sides. */
  const inside = async (dialog: ReturnType<Page['getByRole']>, size: { width: number; height: number }): Promise<void> => {
    const b = (await dialog.boundingBox())!
    expect(b.x).toBeGreaterThanOrEqual(16)
    expect(b.y).toBeGreaterThanOrEqual(16)
    expect(Math.abs(b.x * 2 + b.width - size.width)).toBeLessThanOrEqual(1)
    expect(Math.abs(b.y * 2 + b.height - size.height)).toBeLessThanOrEqual(1)
  }

  const help = win.getByRole('dialog', { name: 'Commands and shortcuts' })
  const last = help.getByText('Reset zoom')
  await command(win, '/help')
  for (const size of sizes) {
    await win.setViewportSize(size)
    await help.getByText('Rename this session').first().scrollIntoViewIfNeeded()
    await expect(last).not.toBeInViewport()
    await help.hover()
    await win.mouse.wheel(0, 5000)
    await expect(last).toBeInViewport({ ratio: 1 })
    await expect(help.getByRole('button', { name: 'Close' })).toBeInViewport({ ratio: 1 }) // the header stays put
    await inside(help, size)
    await shoot(a, win, `help-end-${size.name}`)
  }
  await help.press('Escape')

  const tree = win.getByRole('dialog', { name: 'Session tree' })
  await command(win, '/tree')
  await expect(tree.getByText('Write the tests')).toBeVisible()
  for (const size of sizes) {
    await win.setViewportSize(size)
    await inside(tree, size)
    await shoot(a, win, `tree-${size.name}`)
  }
  await tree.press('Escape')

  await command(win, 'busy: build it')
  await expect(win.getByRole('button', { name: 'Stop' })).toBeVisible()
  await command(win, '/quit')
  const quit = win.getByRole('alertdialog', { name: 'Quit OPM Desktop?' })
  for (const size of sizes) {
    await win.setViewportSize(size)
    await inside(quit, size)
    await shoot(a, win, `quit-${size.name}`)
  }
  await quit.getByRole('button', { name: 'Cancel' }).click()
  expect(errors).toEqual([])
})

test('rename: header title matches the sidebar; /rename, /name, a header click and a row double-click all rename', async () => {
  const { win, errors, folder, sessions } = await launch()
  seed(folder, sessions)
  await resumeSeeded(win)
  const header = win.getByRole('main').getByRole('textbox', { name: 'Session name' })
  await expect(header).toHaveValue('Plan the parser')
  await expect(header).toHaveAttribute('title', 'Rename')
  await expect(rows(win, /Plan the parser/)).toHaveAttribute('title', 'Plan the parser')

  await command(win, '/rename Parser work')
  await expect(header).toHaveValue('Parser work')
  await expect(rows(win, /Parser work/)).toHaveCount(1)
  await command(win, '/name Named twice')
  await expect(header).toHaveValue('Named twice')
  await expect(rows(win, /Named twice/)).toHaveCount(1)

  await command(win, '/rename')
  await expect(header).toBeFocused()
  await win.keyboard.type('From the header') // the old name is selected, so typing replaces it
  await win.keyboard.press('Enter')
  await expect(rows(win, /From the header/)).toHaveCount(1)

  await header.click()
  await header.fill('Clicked')
  await header.press('Escape')
  await expect(header).toHaveValue('From the header')

  await rows(win, /From the header/).dblclick()
  const rowInput = sidebar(win).getByRole('textbox', { name: 'Session name' })
  await rowInput.fill('From the sidebar')
  await rowInput.press('Enter')
  await expect(header).toHaveValue('From the sidebar')
  await expect(rows(win, /From the sidebar/)).toHaveCount(1)
  expect(errors).toEqual([])
})

test('a double-click on a closed row opens it and keeps the rename field until the user ends it', async () => {
  const { win, errors, folder, sessions } = await launch()
  seed(folder, sessions)
  await rows(win, /Plan the parser/).dblclick()
  await expect(win.getByRole('log').getByText('Tests written.')).toBeVisible() // the open has settled
  const rowInput = sidebar(win).getByRole('textbox', { name: 'Session name' })
  await expect(rowInput).toBeFocused()
  await win.keyboard.type('Renamed while opening')
  await win.keyboard.press('Enter')
  await expect(win.getByRole('main').getByRole('textbox', { name: 'Session name' })).toHaveValue('Renamed while opening')
  await expect(rows(win, /Renamed while opening/)).toHaveCount(1)
  expect(errors).toEqual([])
})

test('/compact passes its instructions and shows the result line; session commands wait for a run to finish', async () => {
  const { win, errors, sent } = await launch({ FAKE_PI_DELTA_MS: '60' })
  await start(win)
  await command(win, 'hello')
  await expect(win.getByRole('log').getByText(/All done/)).toBeVisible()
  await expect(win.getByRole('button', { name: 'Send' })).toBeVisible() // the run has settled
  await command(win, '/compact keep the API notes')
  await expect(win.getByTestId('compacted')).toHaveText('Compacted: 15K → 3.2K tokens')
  expect(sent()).toContainEqual({ type: 'compact', message: 'keep the API notes' })

  await command(win, 'busy: build it')
  await expect(win.getByRole('button', { name: 'Stop' })).toBeVisible()
  for (const name of ['compact', 'fork', 'clone', 'reload']) {
    await command(win, `/${name}`)
    await expect(win.getByRole('status').filter({ hasText: `Wait for the run to finish to run /${name}` })).toBeVisible()
    await expect(box(win)).toHaveValue(`/${name}`)
  }
  expect(sent().filter((s) => s.type === 'steer')).toEqual([])
  await box(win).fill('')
  await win.getByRole('button', { name: 'Stop' }).click()
  expect(errors).toEqual([])
})

test('/fork continues in a new file from the picked message; /clone copies; /reload restarts Pi; the original stays', async () => {
  const { app: a, win, errors, folder, sessions } = await launch()
  const original = seed(folder, sessions)
  const before = readFileSync(original, 'utf8')
  await resumeSeeded(win)

  await command(win, '/reload')
  await expect(notice(win, 'Pi restarted')).toBeVisible()
  await expect(win.getByRole('log').getByText('Tests written.')).toBeVisible() // the conversation stays

  await command(win, '/fork')
  const picker = win.getByRole('listbox', { name: 'Fork from a message' })
  await expect(picker).toBeFocused()
  await expect(picker.getByRole('option')).toHaveText(['Write the tests', 'Plan the parser']) // newest first
  await shoot(a, win, 'builtins-fork-picker')
  await picker.getByRole('option', { name: 'Write the tests' }).click()
  await expect(box(win)).toHaveValue('Write the tests')
  await expect(win.getByRole('log').getByText('Tests written.')).toHaveCount(0)
  await expect(win.getByRole('log').getByText('Plan ready.')).toBeVisible()
  // The original file is untouched and still listed; the fork is a second row, the active one.
  await expect(rows(win, /Plan the parser/)).toHaveCount(2)
  await expect(sidebar(win).locator('[aria-current="true"]')).toHaveCount(1)
  expect(readFileSync(original, 'utf8')).toBe(before)
  const files = (): string[] => readdirSync(join(sessions, 'seeded'))
  expect(files().filter((f) => f.includes('_fork-'))).toHaveLength(1)

  // The session goes on in the fork: the picked text sends from there.
  await box(win).press('Enter')
  await expect(win.getByRole('log').getByText(/All done/)).toBeVisible()

  await command(win, '/clone')
  await expect(notice(win, 'Cloned. The original is still in the sidebar.')).toBeVisible()
  await expect(rows(win, /Plan the parser/)).toHaveCount(3)
  expect(files().filter((f) => f.includes('_clone-'))).toHaveLength(1)
  expect(readFileSync(original, 'utf8')).toBe(before)
  expect(errors).toEqual([])
})

test('a fork or clone an extension cancels says so and changes nothing', async () => {
  const { win, errors, folder, sessions } = await launch({ FAKE_PI_CANCEL_FORK: '1' })
  seed(folder, sessions)
  await resumeSeeded(win)
  await command(win, '/fork')
  await win.getByRole('listbox', { name: 'Fork from a message' }).getByRole('option', { name: 'Plan the parser' }).click()
  await expect(notice(win, 'Fork was cancelled')).toBeVisible()
  await expect(box(win)).toHaveValue('')
  await command(win, '/clone')
  await expect(notice(win, 'Clone was cancelled')).toBeVisible()
  await expect(win.getByRole('log').getByText('Tests written.')).toBeVisible()
  await expect(rows(win, /Plan the parser/)).toHaveCount(1)
  expect(errors).toEqual([])
})

test('/tree shows the branches, the current point and Fork from here on current-branch user messages', async () => {
  const { app: a, win, errors, folder, sessions } = await launch()
  seed(folder, sessions)
  await resumeSeeded(win)
  await command(win, '/tree')
  const tree = win.getByRole('dialog', { name: 'Session tree' })
  const items = tree.getByRole('listitem')
  await expect(items).toHaveCount(6)
  await expect(items).toContainText(['Plan the parser', 'Plan ready.', 'An abandoned idea', 'Dropped.', 'Write the tests', 'Tests written.'])
  // The branch after "Plan ready." is indented; the abandoned one is muted; the leaf is marked.
  const pad = (i: number): Promise<number> => items.nth(i).evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft))
  expect(await pad(2)).toBeGreaterThan(await pad(1))
  expect(await pad(4)).toBe(await pad(2))
  await expect(items.nth(2)).toHaveAttribute('data-off', 'true')
  await expect(items.nth(3)).toHaveAttribute('data-off', 'true')
  await expect(items.nth(4)).not.toHaveAttribute('data-off')
  await expect(items.nth(5)).toHaveAttribute('aria-current', 'step')
  await expect(tree.getByRole('button', { name: 'Fork from here' })).toHaveCount(2)
  await expect(items.nth(2).getByRole('button', { name: 'Fork from here' })).toHaveCount(0)
  await shoot(a, win, 'builtins-tree')

  await items.nth(4).getByRole('button', { name: 'Fork from here' }).click()
  await expect(tree).toHaveCount(0)
  await expect(box(win)).toHaveValue('Write the tests')
  await expect(rows(win, /Plan the parser/)).toHaveCount(2)
  expect(errors).toEqual([])
})

test('/export saves through the Save dialog and offers Show in folder; cancel does nothing; /copy copies the last reply', async () => {
  const { app: a, win, errors } = await launch()
  const out = join(temp(), 'exported.html')
  await a.evaluate(({ clipboard, dialog, shell }, file) => {
    const g = globalThis as unknown as { saves: unknown[]; shown: string[]; copied: string[]; cancel: boolean }
    g.saves = []
    g.shown = []
    g.copied = []
    g.cancel = false
    dialog.showSaveDialog = (async (...args: unknown[]) => {
      g.saves.push(args.at(-1))
      return g.cancel ? { canceled: true } : { canceled: false, filePath: file }
    }) as typeof dialog.showSaveDialog
    shell.showItemInFolder = (p: string) => void g.shown.push(p)
    clipboard.writeText = async (t: string) => void g.copied.push(t)
  }, out)
  const host = <T>(key: 'saves' | 'shown' | 'copied'): Promise<T> =>
    a.evaluate((_e, k) => (globalThis as unknown as Record<string, unknown>)[k], key) as Promise<T>

  await start(win)
  await command(win, '/copy')
  await expect(notice(win, 'No reply to copy yet')).toBeVisible()
  expect(await host<string[]>('copied')).toEqual([])

  await command(win, 'hello')
  await expect(win.getByRole('log').getByText(/All done/)).toBeVisible()
  await command(win, '/copy')
  await expect(notice(win, 'Copied the last reply')).toBeVisible()
  expect(await host<string[]>('copied')).toEqual([expect.stringContaining('All done')])

  await command(win, '/rename Release notes')
  await command(win, '/export')
  await expect(notice(win, 'Exported')).toBeVisible()
  const [opts] = await host<{ defaultPath: string; filters: unknown }[]>('saves')
  expect(opts.defaultPath).toMatch(/[\\/]Release notes\.html$/)
  expect(opts.filters).toEqual([{ name: 'HTML', extensions: ['html'] }])
  expect(readFileSync(out, 'utf8')).toContain('hello')
  await win.getByRole('button', { name: 'Show in folder' }).click()
  expect(await host<string[]>('shown')).toEqual([out])

  rmSync(out)
  await a.evaluate(() => void ((globalThis as unknown as { cancel: boolean }).cancel = true))
  await win.getByRole('button', { name: 'Dismiss notification' }).first().click().catch(() => {})
  await command(win, '/export')
  await expect.poll(() => host<unknown[]>('saves').then((s) => s.length)).toBe(2)
  await win.waitForTimeout(300)
  expect(existsSync(out)).toBe(false)
  await expect(notice(win, 'Exported')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('/new, /model, /resume, /session, /settings, /instructions and /theme do what the shell does', async () => {
  const { app: a, win, errors } = await launch()
  await start(win)
  await command(win, '/model')
  await expect(win.getByRole('menu', { name: 'Models' })).toBeVisible()
  await win.keyboard.press('Escape')
  await expect(win.getByRole('menu', { name: 'Models' })).toHaveCount(0)

  await command(win, '/resume')
  await expect(win.getByRole('searchbox', { name: 'Search sessions' })).toBeFocused()

  await command(win, '/session')
  const pane = win.getByRole('complementary', { name: 'Details' })
  await expect(pane.getByRole('button', { name: /^Context/ })).toHaveAttribute('aria-expanded', 'true')
  await expect(pane.getByRole('button', { name: /^Environment/ })).toHaveAttribute('aria-expanded', 'true')

  await command(win, '/settings')
  await expect(win.getByRole('dialog', { name: 'Settings' })).toBeVisible()
  await win.keyboard.press('Escape')
  await command(win, '/instructions')
  await expect(win.getByRole('textbox', { name: 'Instructions' })).toBeFocused()
  await win.keyboard.press('Escape')

  await command(win, '/theme dark')
  await expect.poll(() => a.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('dark')
  await command(win, '/theme light')
  await expect.poll(() => a.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('light')
  await command(win, '/theme blue')
  await expect(win.getByRole('status').filter({ hasText: 'Use system, light or dark.' })).toBeVisible()
  await command(win, '/theme')
  await expect(win.getByRole('dialog', { name: 'Settings' })).toBeVisible()
  await win.keyboard.press('Escape')

  await command(win, 'hello')
  await expect(win.getByRole('log').getByText(/All done/)).toBeVisible()
  await command(win, '/new')
  await expect(win.getByRole('heading', { name: 'What should we work on?' })).toBeVisible()
  await command(win, 'again')
  await expect(win.getByRole('log').getByText(/All done/)).toBeVisible()
  await command(win, '/clear')
  await expect(win.getByRole('heading', { name: 'What should we work on?' })).toBeVisible()
  expect(errors).toEqual([])
})

test('/quit asks first while Pi works (Cancel keeps the app), then quits through the tray path', async () => {
  const { app: a, win, errors } = await launch({ FAKE_PI_DELTA_MS: '100' })
  await start(win)
  await command(win, 'busy: build it')
  await expect(win.getByRole('button', { name: 'Stop' })).toBeVisible()
  await command(win, '/quit')
  const confirm = win.getByRole('alertdialog', { name: 'Quit OPM Desktop?' })
  await expect(confirm).toContainText('Pi is still working in 1 session. Quit anyway?')
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  await expect(confirm).toHaveCount(0)
  await expect(win.getByRole('button', { name: 'Stop' })).toBeVisible()
  expect(errors).toEqual([])

  await command(win, '/exit')
  const closed = a.waitForEvent('close')
  await win.getByRole('alertdialog', { name: 'Quit OPM Desktop?' }).getByRole('button', { name: 'Quit' }).click()
  await closed
  app = undefined
})

test.describe('macOS keys', () => {
  test.skip(process.platform !== 'darwin', 'macOS only')

  test('Ctrl keeps its text-field keys in the composer, and nothing on screen says Ctrl', async () => {
    const { app: a, win, errors, folder, sessions } = await launch()
    seed(folder, sessions)
    await resumeSeeded(win)
    const caret = (): Promise<number> => box(win).evaluate((t: HTMLTextAreaElement) => t.selectionStart)
    await box(win).fill('hello world')
    await box(win).evaluate((t: HTMLTextAreaElement) => t.setSelectionRange(4, 4))
    await win.keyboard.press('Control+f')
    expect(await caret()).toBe(5)
    await win.keyboard.press('Control+b')
    expect(await caret()).toBe(4)
    await win.keyboard.press('Control+k')
    await expect(box(win)).toHaveValue('hell')
    await expect(box(win)).toBeFocused()
    await expect(win.getByRole('search', { name: 'Find in conversation' })).toHaveCount(0)
    await expect(sidebar(win)).toBeVisible()
    await box(win).fill('')

    await win.keyboard.press('Meta+j')
    await expect(win.getByRole('button', { name: 'Close pane' })).toHaveAttribute('title', 'Close pane (⌘J)')
    const seen = (): Promise<string[]> =>
      win.evaluate(() => [
        document.body.innerText,
        ...[...document.querySelectorAll('*')].flatMap((e) => ['title', 'placeholder', 'aria-label'].flatMap((n) => e.getAttribute(n) ?? []))
      ])
    expect((await seen()).filter((t) => /Ctrl|Alt\+|Windows|Recycle/.test(t))).toEqual([])
    await win.keyboard.press('Meta+j')
    await shoot(a, win, 'mac-window')
    await command(win, '/help')
    await expect(win.getByRole('dialog', { name: 'Commands and shortcuts' })).toBeVisible()
    expect((await seen()).filter((t) => /Ctrl|Alt\+|Windows|Recycle/.test(t))).toEqual([])
    await win.getByText('Reset zoom').scrollIntoViewIfNeeded()
    await shoot(a, win, 'mac-help')
    expect(errors).toEqual([])
  })

  test('holding Option+Space in the composer starts voice input and types no non-breaking space', async () => {
    // No whisper: voice input says why instead of opening the microphone.
    const { app: a, win } = await launch({ OPM_WHISPER_BIN: join(temp(), 'none') })
    await start(win)
    // What macOS sends for Option+Space: a key press, then the non-breaking space it types unless the page prevents it.
    // (Playwright's own keyboard never types with Option held, so it would prove nothing.)
    const optionSpace = (): Promise<void> =>
      a.evaluate(({ BrowserWindow }) => {
        const wc = BrowserWindow.getAllWindows()[0].webContents
        wc.sendInputEvent({ type: 'rawKeyDown', keyCode: 'Space', modifiers: ['alt'] })
        wc.sendInputEvent({ type: 'char', keyCode: '\u00a0', modifiers: ['alt'] })
        wc.sendInputEvent({ type: 'keyUp', keyCode: 'Space', modifiers: ['alt'] })
      })
    const search = win.getByRole('searchbox', { name: 'Search sessions' })
    await search.focus()
    await optionSpace()
    await expect(search).toHaveValue('\u00a0') // any other field still types it
    await expect(win.getByRole('alert')).toHaveCount(0)

    await search.fill('')
    await box(win).focus()
    await optionSpace()
    await expect(win.getByRole('alert')).toContainText(/whisper/i)
    await expect(box(win)).toHaveValue('')
  })
})
