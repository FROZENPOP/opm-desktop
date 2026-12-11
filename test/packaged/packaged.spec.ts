import { _electron as electron, expect, test } from '@playwright/test'
import { listPackage } from '@electron/asar'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const unpacked = resolve('dist/win-unpacked')
const resources = join(unpacked, 'resources')
const extensions = join(resources, 'pi-extensions')
// pi-process's EXTENSIONS list.
const ENTRY_FILES = ['opm-permissions.ts', 'opm-subagents/index.ts', 'opm-web.ts', 'opm-context.ts', 'opm-todo.ts', 'opm-undo.ts', 'opm-move.ts']

function walk(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name).slice(dir.length + 1).replaceAll(sep, '/'))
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
  const dirs = [0, 1, 2, 3].map(() => mkdtempSync(join(tmpdir(), 'opm-desktop-packaged-')))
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
    executablePath: join(unpacked, 'OPM Desktop.exe'),
    args: [`--user-data-dir=${profile}`],
    env: { ...process.env, OPM_PI_BIN: `node "${recorder}"`, PI_CODING_AGENT_SESSION_DIR: sessions }
  })
  try {
    expect(await app.evaluate(({ app }) => [app.isPackaged, app.getPath('userData')])).toEqual([true, profile])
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
