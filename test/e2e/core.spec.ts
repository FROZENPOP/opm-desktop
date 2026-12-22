// Main process: the application menu (none on Windows), quitting, and a renderer that reloads or crashes leaves no Pi running.
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const created: string[] = []
const apps: ElectronApplication[] = []
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'opm-desktop-e2e-'))
  created.push(dir)
  return dir
}

// Own Electron profile, empty Pi sessions dir and the fake Pi: nothing of the owner's is read or written.
async function launch(env: Record<string, string> = {}): Promise<ElectronApplication> {
  const app = await electron.launch({
    args: [resolve('out/main/index.js'), `--user-data-dir=${temp()}`],
    env: {
      ...process.env,
      OPM_PI_BIN: `node "${resolve('test/fake-pi/fake-pi.mjs')}"`,
      PI_CODING_AGENT_SESSION_DIR: temp(),
      ...env
    }
  })
  apps.push(app)
  return app
}
test.afterEach(async () => {
  for (const app of apps.splice(0)) await app.close().catch(() => {})
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** Launch, open a session in a temp folder and return the app and the fake Pi's pid once it has answered. */
async function openSession(): Promise<{ app: ElectronApplication; pid: number }> {
  const folder = temp()
  const pidFile = join(temp(), 'pi.pid')
  const app = await launch({ FAKE_PI_PID_FILE: pidFile })
  await app.evaluate(({ dialog }, d) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [d] })
  }, folder)
  const win = await app.firstWindow()
  await win.getByRole('button', { name: 'Choose folder' }).click()
  await expect.poll(() => existsSync(pidFile)).toBe(true)
  await expect(win.getByTestId('session-folder')).toBeVisible()
  await expect(win.getByText('Starting Pi…')).toBeHidden()
  const pid = Number(readFileSync(pidFile, 'utf8'))
  expect(alive(pid)).toBe(true)
  return { app, pid }
}

test('the app has no application menu', async () => {
  test.skip(process.platform === 'darwin', 'macOS has a menu')
  const app = await launch()
  await app.firstWindow()
  expect(await app.evaluate(({ Menu }) => Menu.getApplicationMenu() === null)).toBe(true)
})

test('on macOS the menu has the Edit roles, Quit, Hide, Minimize and Close, and takes no key of the page or zoom', async () => {
  test.skip(process.platform !== 'darwin', 'macOS only')
  const app = await launch()
  await app.firstWindow()
  const items = await app.evaluate(({ Menu }) => {
    const walk = (menu: Electron.Menu): Electron.MenuItem[] => menu.items.flatMap((i) => [i, ...(i.submenu ? walk(i.submenu) : [])])
    return walk(Menu.getApplicationMenu()!).map((i) => ({
      label: i.label,
      role: String(i.role ?? '').toLowerCase(),
      keys: String(i.accelerator ?? (i as unknown as { getDefaultRoleAccelerator(): string | undefined }).getDefaultRoleAccelerator() ?? '')
        .replace(/CommandOrControl|CmdOrCtrl|Command/g, 'Cmd')
        .split('+')
        .sort()
        .join('+')
    }))
  })
  const keys = Object.fromEntries(items.filter((i) => i.role).map((i) => [i.role, i.keys]))
  expect(keys).toMatchObject({
    undo: 'Cmd+Z', cut: 'Cmd+X', copy: 'C+Cmd', paste: 'Cmd+V', selectall: 'A+Cmd', quit: 'Cmd+Q', hide: 'Cmd+H', minimize: 'Cmd+M', close: 'Cmd+W'
  })
  expect(items.map((i) => i.label)).toEqual(expect.arrayContaining(['About OPM Desktop', 'Hide OPM Desktop', 'Quit OPM Desktop']))
  expect(items.filter((i) => /reload|devtools|zoomin|zoomout|resetzoom/.test(i.role))).toEqual([])
  const reserved = ['N', 'F', 'K', 'B', 'J', ',', '=', '+', 'Plus', '-', '0'].map((k) => ['Cmd', k].sort().join('+'))
  expect(items.filter((i) => reserved.includes(i.keys))).toEqual([])
})

// Cmd+Q is the menu's Quit, which sends AppKit's own terminate: action. The Pi here ignores its stdin ending, so only
// the kill after 5 s ends it.
test("Cmd+Q's action ends the app and a Pi that ignores being asked", async () => {
  test.skip(process.platform !== 'darwin', 'macOS only')
  const folder = temp()
  const pidFile = join(temp(), 'pi.pid')
  const app = await launch({ FAKE_PI_PID_FILE: pidFile, FAKE_PI_HUNG: '1' })
  await app.evaluate(({ dialog }, d) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [d] })
  }, folder)
  await (await app.firstWindow()).getByRole('button', { name: 'Choose folder' }).click()
  await expect.poll(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8')).toMatch(/^\d+$/)
  const pid = Number(readFileSync(pidFile, 'utf8'))
  const closed = app.waitForEvent('close', { timeout: 20_000 })
  await app.evaluate(({ Menu }) => {
    setTimeout(() => Menu.sendActionToFirstResponder('terminate:'), 0) // after this evaluate has answered
  })
  await closed
  expect(alive(pid)).toBe(false)
})

// A blocked navigation (what a file dropped outside the composer does) must not count as a reset.
test('a navigation that will-navigate blocks leaves every Pi running', async () => {
  const { app, pid } = await openSession()
  const win = await app.firstWindow()
  const url = win.url()
  await win.evaluate(() => {
    location.href = 'file:///C:/Windows/win.ini'
  })
  await win.waitForTimeout(1500) // long enough for a close to have reached the fake Pi
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getURL())).toBe(url)
  expect(alive(pid)).toBe(true)
  // Playwright's locators wait on the cancelled navigation, so read the page directly.
  const page = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(
      `({ folder: !!document.querySelector('[data-testid="session-folder"]'), exited: document.body.innerText.includes('Pi exited') })`
    )
  )
  expect(page).toEqual({ folder: true, exited: false })
})

// The app has let go of the session, but its Pi ignores stdin ending and lives until the kill 5 s later.
for (const how of ['closing its session', 'a renderer crash'] as const) {
  test(`quitting right after ${how} still ends a Pi that ignores being asked`, async () => {
    const dir = temp()
    const pidFile = join(dir, 'pi.pid')
    const stubborn = join(dir, 'stubborn.mjs')
    const fake = pathToFileURL(resolve('test/fake-pi/fake-pi.mjs')).href
    writeFileSync(
      stubborn,
      `if (!process.argv.includes('--version')) {\n  process.exit = () => {}\n  setInterval(() => {}, 1 << 30)\n}\nawait import(${JSON.stringify(fake)})\n`
    )
    const app = await launch({ FAKE_PI_PID_FILE: pidFile, OPM_PI_BIN: `node "${stubborn}"` })
    const win = await app.firstWindow()
    const key = await win.evaluate(async (cwd) => (await window.pi.open({ cwd })).key, dir)
    const pid = Number(readFileSync(pidFile, 'utf8'))
    expect(alive(pid)).toBe(true)
    if (how === 'closing its session') await win.evaluate((k) => void window.pi.close(k), key)
    else {
      await app.evaluate(({ BrowserWindow }) => {
        const wc = BrowserWindow.getAllWindows()[0].webContents
        return new Promise<void>((done) => {
          wc.once('render-process-gone', () => done())
          wc.forcefullyCrashRenderer()
        })
      })
    }
    expect(alive(pid)).toBe(true)
    const closed = app.waitForEvent('close', { timeout: 20_000 })
    await app.evaluate(({ app }) => void setTimeout(() => app.quit(), 0))
    await closed
    await expect.poll(() => alive(pid), { timeout: 2000 }).toBe(false)
  })
}

test('a reload closes every Pi', async () => {
  const { app, pid } = await openSession()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.reload())
  await expect.poll(() => alive(pid), { timeout: 10_000 }).toBe(false)
})

test('a renderer crash closes every Pi', async () => {
  const { app, pid } = await openSession()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer())
  await expect.poll(() => alive(pid), { timeout: 10_000 }).toBe(false)
})
