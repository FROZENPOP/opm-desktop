// The window: remembered bounds and zoom, the zoom keys, the right-click menu, and recovery from a crashed page.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const created: string[] = []
const apps: ElectronApplication[] = []
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'opm-desktop-e2e-'))
  created.push(dir)
  return dir
}

// Own Electron profile, empty Pi sessions dir and the fake Pi: nothing of the owner's is read or written.
async function launch(env: Record<string, string> = {}, profile = temp(), args: string[] = []): Promise<{ app: ElectronApplication; win: Page }> {
  const app = await electron.launch({
    args: [resolve('out/main/index.js'), `--user-data-dir=${profile}`, ...args],
    env: { ...process.env, OPM_PI_BIN: `node "${resolve('test/fake-pi/fake-pi.mjs')}"`, PI_CODING_AGENT_SESSION_DIR: temp(), ...env }
  })
  apps.push(app)
  const win = await app.firstWindow()
  await expect(win.getByRole('heading', { name: 'What should we work on?' })).toBeVisible()
  return { app, win }
}
test.afterEach(async () => {
  for (const app of apps.splice(0)) await app.close().catch(() => {})
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

type Rect = { x: number; y: number; width: number; height: number }
const bounds = (app: ElectronApplication): Promise<Rect> => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds())
/** Within 1 px: at 125% or 175% display scaling some window sizes have no exact physical size. */
const near = (got: Partial<Rect>, want: Partial<Rect>): void => {
  for (const k of Object.keys(want) as (keyof Rect)[]) expect(Math.abs(got[k]! - want[k]!), `${k}: ${got[k]} vs ${want[k]}`).toBeLessThanOrEqual(1)
}
const zoom = (app: ElectronApplication): Promise<number> => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor())
/** The zoom keys' modifier. */
const MOD = process.platform === 'darwin' ? 'meta' : 'control'
/** A key press through Electron's input path (Playwright's keyboard skips before-input-event). */
const key = (app: ElectronApplication, keyCode: string, modifiers: string[] = [MOD]): Promise<void> =>
  app.evaluate(({ BrowserWindow }, [keyCode, modifiers]) => {
    const wc = BrowserWindow.getAllWindows()[0].webContents
    wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers: modifiers as never })
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers: modifiers as never })
  }, [keyCode, modifiers] as const)
const wheel = (app: ElectronApplication, deltaY: number): Promise<void> =>
  app.evaluate(({ BrowserWindow }, deltaY) => {
    BrowserWindow.getAllWindows()[0].webContents.sendInputEvent({ type: 'mouseWheel', x: 400, y: 300, deltaY, wheelTicksY: Math.sign(deltaY), canScroll: true, modifiers: ['control'] })
  }, deltaY)
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

test('size, position and zoom survive a relaunch; a broken file falls back to the default', async () => {
  const file = join(temp(), 'opm-window.json')
  let { app } = await launch({ OPM_WINDOW_FILE: file })
  expect(existsSync(file)).toBe(false)
  const area = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea)
  await app.evaluate(({ BrowserWindow }, b) => BrowserWindow.getAllWindows()[0].setBounds(b), { x: area.x + 40, y: area.y + 30, width: 900, height: 640 })
  // At 125% or 175% scaling a window set to 900 x 640 can report 1-2 px more; what it reports is what is saved.
  const want = await bounds(app)
  near(want, { x: area.x + 40, y: area.y + 30, width: 900, height: 640 })
  await key(app, '=')
  await expect.poll(() => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null)).toEqual({ bounds: want, maximized: false, zoom: 1.1 })
  await app.close()

  ;({ app } = await launch({ OPM_WINDOW_FILE: file }))
  near(await bounds(app), want)
  expect(await zoom(app)).toBeCloseTo(1.1)
  await app.close()

  unlinkSync(file)
  writeFileSync(file, '{"bounds": [')
  ;({ app } = await launch({ OPM_WINDOW_FILE: file }))
  const b = await bounds(app)
  near(b, { width: Math.min(1280, area.width), height: Math.min(820, area.height) })
  expect(await zoom(app)).toBe(1)
})

// Windows at 125% rounded a new window's size up, so before settleSize the remembered size grew ~5 px a launch.
test('at 125% display scaling the remembered size stays put across relaunches', async () => {
  const file = join(temp(), 'opm-window.json')
  writeFileSync(file, JSON.stringify({ bounds: { x: 40, y: 30, width: 900, height: 640 }, maximized: false, zoom: 1 }))
  for (let i = 0; i < 3; i++) {
    const { app } = await launch({ OPM_WINDOW_FILE: file }, temp(), ['--force-device-scale-factor=1.25'])
    near(await bounds(app), { width: 900, height: 640 })
    await app.close()
  }
  near(JSON.parse(readFileSync(file, 'utf8')).bounds, { width: 900, height: 640 })
})

// Chromium drops the page's zoom entry at 100%, and Electron then re-applies the launch zoomFactor on a reload.
test('a remembered zoom reset to 100% stays 100% after a reload', async () => {
  const file = join(temp(), 'opm-window.json')
  writeFileSync(file, JSON.stringify({ bounds: { x: 0, y: 0, width: 900, height: 640 }, maximized: false, zoom: 1.5 }))
  const { app, win } = await launch({ OPM_WINDOW_FILE: file })
  expect(await zoom(app)).toBeCloseTo(1.5)
  await key(app, '0')
  await expect.poll(() => zoom(app)).toBe(1)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.reload())
  await expect(win.getByRole('heading', { name: 'What should we work on?' })).toBeVisible()
  await win.waitForTimeout(500)
  expect(await zoom(app)).toBe(1)
  await expect.poll(() => JSON.parse(readFileSync(file, 'utf8')).zoom).toBe(1)
})

test('headless without its own file neither reads nor writes opm-window.json', async () => {
  const profile = temp()
  writeFileSync(join(profile, 'opm-window.json'), JSON.stringify({ bounds: { x: 5, y: 5, width: 700, height: 500 }, maximized: false, zoom: 2 }))
  const { app } = await launch({ OPM_WINDOW_FILE: '' }, profile)
  near(await bounds(app), { width: 1280 })
  expect(await zoom(app)).toBe(1)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ width: 800, height: 600 }))
  await key(app, '-')
  await expect.poll(() => zoom(app)).toBeCloseTo(0.9)
  await app.close()
  expect(JSON.parse(readFileSync(join(profile, 'opm-window.json'), 'utf8')).zoom).toBe(2)
})

test('zoom keys (and Ctrl+wheel on Windows) zoom, clamped, never reach the page, and survive a reload', async () => {
  const { app, win } = await launch()
  await win.evaluate(() => {
    ;(window as unknown as { keys: string[] }).keys = []
    addEventListener('keydown', (e) => (window as unknown as { keys: string[] }).keys.push(`${e.ctrlKey ? 'Ctrl+' : ''}${e.metaKey ? 'Cmd+' : ''}${e.code}`), true)
  })
  const press = async (code: string, want: number, mods?: string[]): Promise<void> => {
    await key(app, code, mods)
    await expect.poll(() => zoom(app)).toBeCloseTo(want)
  }
  await press('=', 1.1)
  await press('Plus', 1.25, [MOD, 'shift'])
  await press('numadd', 1.5)
  await press('-', 1.25)
  await press('numsub', 1.1)
  await press('0', 1)
  for (let i = 0; i < 12; i++) await key(app, '=')
  await expect.poll(() => zoom(app)).toBe(2)
  for (let i = 0; i < 12; i++) await key(app, '-')
  await expect.poll(() => zoom(app)).toBeCloseTo(0.7)
  await press('0', 1)

  // None of them reached the page; other keys do.
  await key(app, 'B')
  await key(app, '1')
  await key(app, 'A', [])
  const mod = process.platform === 'darwin' ? 'Cmd+' : 'Ctrl+'
  await expect
    .poll(() => win.evaluate(() => (window as unknown as { keys: string[] }).keys.filter((k) => !/Control|Shift|Meta/.test(k))))
    .toEqual([`${mod}KeyB`, `${mod}Digit1`, 'KeyA'])

  // Ctrl+wheel: up zooms in, down zooms out. (sendInputEvent adds a synthetic phase-end event that Electron also
  // reports, so one synthetic notch moves two steps; only the direction is checked.)
  // On macOS it does nothing: the system zooms the whole screen with it.
  await wheel(app, 120)
  if (process.platform === 'darwin') {
    await win.waitForTimeout(500)
    expect(await zoom(app)).toBe(1)
  } else {
    await expect.poll(() => zoom(app)).toBeGreaterThan(1)
    await wheel(app, -120)
    await wheel(app, -120)
    await expect.poll(() => zoom(app)).toBeLessThan(1)
    await press('0', 1)
  }
  await press('=', 1.1)

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.reload())
  await expect(win.getByRole('heading', { name: 'What should we work on?' })).toBeVisible()
  expect(await zoom(app)).toBeCloseTo(1.1)
})

// Headless never pops the menu up (it would open on the owner's screen), so this counts the requests main receives.
test('right-click: a text field asks for a menu; an element with its own right-click (a session row) keeps it', async () => {
  const folder = temp()
  const { app, win } = await launch()
  await app.evaluate(({ BrowserWindow, dialog }, d) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [d] })
    const g = globalThis as unknown as { menus: unknown[] }
    g.menus = []
    BrowserWindow.getAllWindows()[0].webContents.on('context-menu', (_e, p) => g.menus.push(p.isEditable))
  }, folder)
  const menus = (): Promise<unknown[]> => app.evaluate(() => (globalThis as unknown as { menus: unknown[] }).menus)
  await win.getByRole('button', { name: 'Choose folder' }).click()
  await expect(win.getByTestId('session-folder')).toBeVisible()
  await win.getByRole('textbox').first().click({ button: 'right' })
  await expect.poll(menus).toEqual([true])
  // What session-row.tsx does: preventDefault in onContextMenu.
  await win.evaluate(() => {
    const b = document.createElement('button')
    b.id = 'own-menu'
    b.textContent = 'row'
    b.style.cssText = 'position:fixed;left:0;top:0;z-index:9999'
    b.addEventListener('contextmenu', (e) => e.preventDefault())
    document.body.append(b)
  })
  await win.locator('#own-menu').click({ button: 'right' })
  await win.waitForTimeout(500)
  expect(await menus()).toEqual([true])
})

// The spellchecker stays on (English uses Windows' own, no download) while dictionary downloads point nowhere.
// Whether a word gets marked can't be seen here: Blink marks words only in a focused page, and a headless window
// never takes focus.
test('spelling stays on for English with dictionary downloads blocked', async () => {
  const folder = temp()
  const { app, win } = await launch()
  await app.evaluate(({ dialog, session }, d) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [d] })
    const g = globalThis as unknown as { failed: string[] }
    g.failed = []
    session.defaultSession.on('spellcheck-dictionary-download-failure', (_e, lang) => g.failed.push(lang))
  }, folder)
  await win.getByRole('button', { name: 'Choose folder' }).click()
  await expect(win.getByLabel('Message')).toBeVisible()
  const state = await app.evaluate(({ session }) => ({
    enabled: session.defaultSession.isSpellCheckerEnabled(),
    languages: session.defaultSession.getSpellCheckerLanguages()
  }))
  expect(state).toEqual({ enabled: true, languages: expect.arrayContaining(['en-US']) })
  await win.getByLabel('Message').fill('wrold')
  await win.waitForTimeout(1000)
  expect(await app.evaluate(() => (globalThis as unknown as { failed: string[] }).failed)).not.toContain('en-US')
})

test('a crashed page closes its Pis, reloads, and a new session opens', async () => {
  const folder = temp()
  const pidFile = join(temp(), 'pi.pid')
  const { app, win } = await launch({ FAKE_PI_PID_FILE: pidFile })
  await app.evaluate(({ dialog }, d) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [d] })
  }, folder)
  await win.getByRole('button', { name: 'Choose folder' }).click()
  await expect.poll(() => existsSync(pidFile)).toBe(true)
  const pid = Number(readFileSync(pidFile, 'utf8'))
  await expect(win.getByText('Starting Pi…')).toBeHidden()
  unlinkSync(pidFile)

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer())
  await expect.poll(() => alive(pid), { timeout: 10_000 }).toBe(false)
  // Playwright's page object stays crashed, so drive the reloaded page through main.
  const run = (js: string): Promise<unknown> => app.evaluate(({ BrowserWindow }, js) => BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(js), js)
  const button = `[...document.querySelectorAll('button')].find((b) => b.textContent.includes('Choose folder'))`
  await expect.poll(() => run(`!!${button}`).catch(() => false), { timeout: 15_000 }).toBe(true)
  await run(`${button}.click()`)
  await expect.poll(() => existsSync(pidFile)).toBe(true)
  await expect.poll(() => run(`!!document.querySelector('[data-testid="session-folder"]')`)).toBe(true)
  expect(alive(Number(readFileSync(pidFile, 'utf8')))).toBe(true)
})
