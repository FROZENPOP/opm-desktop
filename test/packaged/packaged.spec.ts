import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { listPackage } from '@electron/asar'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const isMac = process.platform === 'darwin'
const macApp = resolve('dist/mac-arm64/OPM Desktop.app')
const dmg = resolve('dist/OPM-Desktop-mac-arm64.dmg')
const unpacked = resolve('dist/win-unpacked')
const executablePath = isMac ? join(macApp, 'Contents/MacOS/OPM Desktop') : join(unpacked, 'OPM Desktop.exe')
const resources = isMac ? join(macApp, 'Contents/Resources') : join(unpacked, 'resources')
const extensions = join(resources, 'pi-extensions')
// pi-process's EXTENSIONS list.
const ENTRY_FILES = ['opm-permissions.ts', 'opm-subagents/index.ts', 'opm-web.ts', 'opm-context.ts', 'opm-todo.ts', 'opm-undo.ts', 'opm-move.ts']

function walk(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name).slice(dir.length + 1).replaceAll(sep, '/'))
}

/** Real paths, as the app reports them: macOS reaches its temp folder through a link. */
const tempDirs = (count: number): string[] =>
  Array.from({ length: count }, () => realpathSync(mkdtempSync(join(tmpdir(), 'opm-desktop-packaged-'))))

/** Chooses `folder` in the packaged app, sends "hello" and waits for the fake Pi's answer. */
async function chat(app: ElectronApplication, folder: string): Promise<void> {
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
  }, folder)
  const win = await app.firstWindow()
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.isVisible()))).toEqual([false])
  await expect(win.getByRole('complementary', { name: 'Sessions' })).toContainText('No sessions yet')
  await win.getByRole('button', { name: 'Choose folder' }).click()
  const box = win.getByRole('combobox', { name: 'Message' })
  await box.fill('hello')
  await box.press('Enter')
  await expect(win.getByRole('log')).toContainText('Hello from the fake Pi.')
}

test('the Pi extensions ship beside the asar: the six entry files and the agents, no tests or fakes', () => {
  const files = walk(extensions)
  for (const f of ENTRY_FILES) expect(files).toContain(f)
  const agents = readdirSync(resolve('resources/pi-extensions/opm-subagents/agents')).map((a) => `opm-subagents/agents/${a}`)
  expect(agents.length).toBeGreaterThan(0)
  for (const a of agents) expect(files).toContain(a)
  expect(files.filter((f) => f.endsWith('.test.ts') || f.endsWith('fake-child.mjs'))).toEqual([])
})

test('the tray icon ships as resources/icon.ico, the same file as build/icon.ico', () => {
  test.skip(isMac, 'macOS has its own menu bar image, below')
  // src/main/tray reads join(process.resourcesPath, 'icon.ico') when packaged.
  expect(readFileSync(join(resources, 'icon.ico')).equals(readFileSync(resolve('build/icon.ico')))).toBe(true)
})

test('app.asar holds only out/ and package.json', () => {
  const entries = listPackage(join(resources, 'app.asar'), { isPack: false }).map((e) => e.replaceAll(sep, '/').replace(/^\//, ''))
  expect(entries).toContain('package.json')
  expect(entries).toContain('out/main/index.js')
  expect(entries.filter((e) => e !== 'package.json' && e !== 'out' && !e.startsWith('out/'))).toEqual([])
})

test('the packaged app streams an answer from the fake Pi, started with the bundled extensions', async () => {
  const dirs = tempDirs(4)
  const [profile, sessions, folder, scratch] = dirs
  // Records each Pi command line (one JSON line per start), then runs the fake Pi.
  const argvFile = join(scratch, 'argv.json')
  const recorder = join(scratch, 'record-argv.mjs')
  writeFileSync(
    recorder,
    `import { appendFileSync } from 'node:fs'\n` +
      `appendFileSync(${JSON.stringify(argvFile)}, JSON.stringify(process.argv.slice(2)) + '\\n')\n` +
      `await import(${JSON.stringify(pathToFileURL(resolve('test/fake-pi/fake-pi.mjs')).href)})\n`
  )
  const app = await electron.launch({
    executablePath,
    args: [`--user-data-dir=${profile}`],
    env: { ...process.env, OPM_PI_BIN: `node "${recorder}"`, PI_CODING_AGENT_SESSION_DIR: sessions }
  })
  try {
    expect(await app.evaluate(({ app }) => [app.isPackaged, app.getPath('userData')])).toEqual([true, profile])
    await chat(app, folder)

    const starts = readFileSync(argvFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[])
    const argv = starts.find((a) => a.includes('--mode'))
    if (!argv) throw new Error(`no rpc start among ${JSON.stringify(starts)}`)
    const exts = argv.filter((_, i) => argv[i - 1] === '--extension')
    expect(exts).toEqual(ENTRY_FILES.map((f) => join(extensions, f)))
    for (const e of exts) expect(existsSync(e)).toBe(true)
  } finally {
    await app.close().catch(() => {}) // already closed is fine
    for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 })
  }
})

test.describe('on macOS', () => {
  test.skip(!isMac, 'macOS only')

  /** Fails with codesign's own words unless the whole app, nested code included, has a valid signature. */
  const verifySignature = (app: string): void => {
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
  }

  const infoPlist = (app: string): Record<string, unknown> =>
    JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(app, 'Contents/Info.plist')], { encoding: 'utf8' }))

  test('the menu bar images, the app icon, the licenses and English ship, and nothing meant for Windows', () => {
    // src/main/tray reads join(process.resourcesPath, 'trayTemplate.png') when packaged; macOS finds @2x beside it.
    const same = (shipped: string, source: string): boolean => readFileSync(join(resources, shipped)).equals(readFileSync(resolve(source)))
    expect(same('trayTemplate.png', 'build/trayTemplate.png')).toBe(true)
    expect(same('trayTemplate@2x.png', 'build/trayTemplate@2x.png')).toBe(true)
    expect(same('icon.icns', 'build/icon.icns')).toBe(true)
    expect(same('LICENSE.electron.txt', 'node_modules/electron/dist/LICENSE')).toBe(true)
    expect(same('LICENSES.chromium.html', 'node_modules/electron/dist/LICENSES.chromium.html')).toBe(true)
    expect(existsSync(join(resources, 'icon.ico'))).toBe(false)
    const languages = join(macApp, 'Contents/Frameworks/Electron Framework.framework/Resources')
    expect(readdirSync(languages).filter((f) => f.endsWith('.lproj'))).toEqual(['en.lproj'])
    expect(existsSync(join(languages, 'en.lproj/locale.pak'))).toBe(true)
  })

  test('Info.plist: name, ID, version, icon, and only the microphone as a reason to ask', () => {
    const plist = infoPlist(macApp)
    expect(plist).toMatchObject({
      CFBundleName: 'OPM Desktop',
      CFBundleDisplayName: 'OPM Desktop',
      CFBundleIdentifier: 'com.opm-desktop.app',
      CFBundleShortVersionString: (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version,
      CFBundleIconFile: 'icon.icns',
      LSMinimumSystemVersion: '13.0',
      NSMicrophoneUsageDescription: 'OPM Desktop uses the microphone for voice input, which is transcribed on this Mac.'
    })
    expect(Object.keys(plist).filter((k) => k.endsWith('UsageDescription'))).toEqual(['NSMicrophoneUsageDescription'])
  })

  test('the whole app is signed: Apple Silicon refuses a broken signature', () => {
    verifySignature(macApp)
  })

  test('the .dmg holds the signed app beside a link to Applications', () => {
    const mount = mkdtempSync(join(tmpdir(), 'opm-desktop-dmg-'))
    // -nobrowse: no Finder window or desktop icon.
    execFileSync('/usr/bin/hdiutil', ['attach', dmg, '-nobrowse', '-readonly', '-mountpoint', mount], { stdio: 'pipe' })
    try {
      expect(readdirSync(mount).filter((f) => !f.startsWith('.')).sort()).toEqual(['Applications', 'OPM Desktop.app'])
      expect(readlinkSync(join(mount, 'Applications'))).toBe('/Applications')
      const app = join(mount, 'OPM Desktop.app')
      verifySignature(app)
      expect(infoPlist(app)).toEqual(infoPlist(macApp))
    } finally {
      execFileSync('/usr/bin/hdiutil', ['detach', mount, '-force'], { stdio: 'pipe' })
      rmSync(mount, { recursive: true, force: true })
    }
  })

  test('opened with the PATH Finder gives it, the app starts a Pi that only the login shell knows', async () => {
    const bare = '/usr/bin:/bin:/usr/sbin:/sbin'
    for (const dir of bare.split(':')) expect(existsSync(join(dir, 'pi'))).toBe(false)
    const dirs = tempDirs(5)
    const [profile, sessions, folder, zdotdir, bin] = dirs
    // An installed Pi: a script whose first line finds node on PATH, in a folder that only a startup file adds.
    writeFileSync(join(bin, 'pi'), `#!/usr/bin/env node\nimport(${JSON.stringify(pathToFileURL(resolve('test/fake-pi/fake-pi.mjs')).href)})\n`)
    chmodSync(join(bin, 'pi'), 0o755)
    symlinkSync(process.execPath, join(bin, 'node'))
    writeFileSync(join(zdotdir, '.zprofile'), `echo Welcome back\nexport PATH="${bin}:$PATH"\n`)
    const app = await electron.launch({
      executablePath,
      args: [`--user-data-dir=${profile}`],
      env: {
        ...process.env,
        OPM_PI_BIN: '', // the installed `pi`, not a command of ours
        PATH: bare,
        SHELL: '/bin/zsh',
        ZDOTDIR: zdotdir,
        PI_CODING_AGENT_SESSION_DIR: sessions
      }
    })
    try {
      await chat(app, folder)
      expect(await app.evaluate(() => process.env.PATH?.split(':')[0])).toBe(bin)
    } finally {
      await app.close().catch(() => {}) // already closed is fine
      for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 })
    }
  })
})
