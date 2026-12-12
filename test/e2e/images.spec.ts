import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

// Images the model produces: thumbnails of image blocks in tool rows, and local images in replies read through
// readImage, in the built app against the fake Pi. Set SHOTS=<dir> to also save light and dark screenshots.
const created: string[] = []
let app: ElectronApplication | undefined
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'opm-desktop-e2e-'))
  created.push(dir)
  return dir
}
test.afterEach(async () => {
  await app?.close().catch(() => {})
  app = undefined
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

const OUTSIDE = 'That path is outside the session folder.'

/** A session folder with a real PNG chart, and next to it files the replies must never read. */
function folders(): { base: string; folder: string } {
  const base = temp()
  const folder = join(base, 'project')
  mkdirSync(folder)
  mkdirSync(join(base, 'out'))
  writeFileSync(join(base, 'outside.png'), Buffer.from('89504e470d0a1a0a', 'hex'))
  writeFileSync(join(base, 'out', 'outside.png'), Buffer.from('89504e470d0a1a0a', 'hex'))
  symlinkSync(join(base, 'out'), join(folder, 'link'), 'junction')
  writeFileSync(join(folder, 'fake.png'), 'just text\n')
  writeFileSync(join(folder, 'big.png'), Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(10 * 1024 * 1024)]))
  return { base, folder }
}

async function launch(sessions: string, folder: string): Promise<{ win: Page; errors: string[]; requests: string[] }> {
  const agentDir = temp()
  writeFileSync(join(agentDir, 'models.json'), JSON.stringify({ providers: { fake: { baseUrl: 'http://localhost:11434/v1', models: [{ id: 'fake-model' }] } } }))
  app = await electron.launch({
    args: [resolve('out/main/index.js'), `--user-data-dir=${temp()}`],
    env: {
      ...process.env,
      OPM_PI_BIN: `node "${resolve('test/fake-pi/fake-pi.mjs')}"`,
      PI_CODING_AGENT_DIR: agentDir,
      PI_CODING_AGENT_SESSION_DIR: sessions,
      FAKE_PI_DELTA_MS: '5'
    }
  })
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
  }, folder)
  const win = await app.firstWindow()
  const errors: string[] = []
  const requests: string[] = []
  win.on('pageerror', (e) => errors.push(e.message))
  win.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && errors.push(m.text()))
  win.on('request', (r) => requests.push(r.url()))
  await win.setViewportSize({ width: 1200, height: 900 })
  // A real PNG: a small bar chart drawn as BGRA and encoded by Electron.
  const png = await app.evaluate(({ nativeImage }) => {
    const w = 240
    const h = 140
    const buf = Buffer.alloc(w * h * 4, 0xff)
    const bars = [60, 100, 40, 120]
    for (let x = 0; x < w; x++) {
      for (let y = 0; y < h; y++) {
        const bar = Math.floor((x - 20) / 50)
        const inBar = x >= 20 && bar < bars.length && (x - 20) % 50 < 36 && h - 10 - y < bars[bar] && y < h - 10
        if (inBar) buf.set([0xad, 0x6f, 0x2f, 0xff], (y * w + x) * 4)
        else if (y === h - 10) buf.set([0x60, 0x60, 0x60, 0xff], (y * w + x) * 4)
      }
    }
    return nativeImage.createFromBitmap(buf, { width: w, height: h }).toPNG().toString('base64')
  })
  writeFileSync(join(folder, 'chart.png'), Buffer.from(png, 'base64'))
  return { win, errors, requests }
}

/** The reply: one image that shows per local form, and one per case that must show its alt text. */
function reply(base: string, folder: string): { md: string; refused: [string, string | null][] } {
  const chart = join(folder, 'chart.png')
  const refused: [string, string | null][] = [
    ['outside', OUTSIDE],
    ['absout', OUTSIDE],
    ['junction', OUTSIDE],
    ['unc', OUTSIDE],
    ['hosturl', OUTSIDE],
    ['missing', 'nope.png does not exist.'],
    ['nope2.png', 'nope2.png does not exist.'], // empty alt: the file name
    ['fake', "fake.png isn't a PNG, JPEG, GIF or WebP image."],
    ['big', 'big.png is too large to show (over 10 MB).'],
    ['web', null],
    ['inline', null]
  ]
  const md = [
    '![chart](chart.png)',
    `![abs](<${chart.replace(/\\/g, '/')}>)`,
    `![url](${pathToFileURL(chart).href})`,
    '![outside](../outside.png)',
    `![absout](<${join(base, 'outside.png').replace(/\\/g, '/')}>)`,
    '![junction](link/outside.png)',
    '![unc](\\\\\\\\opm-no-such-host.invalid\\share\\x.png)',
    '![hosturl](file://opm-no-such-host.invalid/share/x.png)',
    '![missing](nope.png)',
    '![](nope2.png)',
    '![fake](fake.png)',
    '![big](big.png)',
    '![web](https://opm-no-such-host.invalid/a.png)',
    '![inline](data:image/png;base64,iVBORw0KGgo=)'
  ].join(' ')
  return { md, refused }
}

async function checkReply(log: Locator, refused: [string, string | null][]): Promise<void> {
  for (const name of ['chart', 'abs', 'url']) {
    const button = log.getByRole('button', { name: `View image ${name}` })
    await expect(button).toBeVisible()
    await expect.poll(() => button.locator('img').evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(240)
  }
  for (const [label, title] of refused) {
    const span = log.locator('span', { hasText: new RegExp(`^${label.replace('.', '\\.')}$`) })
    await expect(span).toBeVisible()
    if (title) await expect(span).toHaveAttribute('title', title)
    else await expect(span).not.toHaveAttribute('title')
  }
}

async function checkToolThumb(win: Page, log: Locator): Promise<void> {
  const row = log.locator('[data-kind="tool"]')
  await expect(row.getByRole('button', { name: /read/ })).toHaveAttribute('aria-expanded', 'false')
  const thumb = row.getByRole('button', { name: 'View image 1 of 1' })
  await expect(thumb).toBeVisible()
  await expect.poll(() => thumb.locator('img').evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(240)
  await thumb.click()
  const dialog = win.getByRole('dialog', { name: 'Image 1 of 1' })
  await expect(dialog).toBeVisible()
  await win.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
}

test('a tool result image and local reply images show live; refused srcs show their alt text and reason', async () => {
  const { base, folder } = folders()
  const { win, errors, requests } = await launch(temp(), folder)
  await win.getByRole('button', { name: 'Choose folder' }).click()
  const { md, refused } = reply(base, folder)
  const box = win.getByRole('combobox', { name: 'Message' })
  await box.fill(`images: ${md}`)
  await box.press('Enter')
  const log = win.getByRole('log')
  await expect(log.getByRole('button', { name: 'View image chart' })).toBeVisible({ timeout: 30_000 })
  await checkToolThumb(win, log)
  await checkReply(log, refused)
  // The reply image opens the overlay too.
  await log.getByRole('button', { name: 'View image chart' }).click()
  await expect(win.getByRole('dialog', { name: 'chart' })).toBeVisible()
  await win.keyboard.press('Escape')
  await expect(win.getByRole('dialog')).toHaveCount(0)
  expect(requests.filter((u) => /opm-no-such-host|^data:/.test(u))).toEqual([])
  expect(errors).toEqual([])

  const shots = process.env.SHOTS
  if (shots) {
    for (const scheme of ['light', 'dark'] as const) {
      await win.emulateMedia({ colorScheme: scheme })
      await win.waitForTimeout(500)
      const png = await app!.evaluate(async ({ BrowserWindow }) => {
        const wc = BrowserWindow.getAllWindows()[0].webContents
        wc.invalidate()
        await new Promise((r) => setTimeout(r, 300))
        await wc.capturePage()
        return (await wc.capturePage({ x: 0, y: 0, width: 1200, height: 900 })).toPNG().toString('base64')
      })
      writeFileSync(join(shots, `images-${scheme}.png`), Buffer.from(png, 'base64'))
    }
  }
})

test('a resumed session shows the tool result thumbnail and the reply image', async () => {
  const { base, folder } = folders()
  const sessions = temp()
  mkdirSync(join(sessions, 'resume'))
  const { win, errors } = await launch(sessions, folder)
  const { md, refused } = reply(base, folder)
  const data = readFileSync(join(folder, 'chart.png')).toString('base64')
  const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
  const ai = { api: 'fake', provider: 'fake', model: 'fake-model', usage }
  const entries = [
    { type: 'session', version: 3, id: 'fixture', timestamp: '2026-12-12T00:00:00.000Z', cwd: folder },
    { type: 'message', id: 'm1', parentId: null, message: { role: 'user', content: 'Show the chart', timestamp: 1 } },
    {
      type: 'message',
      id: 'm2',
      parentId: 'm1',
      message: { ...ai, role: 'assistant', content: [{ type: 'toolCall', id: 'call_r', name: 'read', arguments: { path: 'chart.png' } }], stopReason: 'toolUse', timestamp: 2 }
    },
    {
      type: 'message',
      id: 'm3',
      parentId: 'm2',
      message: {
        role: 'toolResult',
        toolCallId: 'call_r',
        toolName: 'read',
        content: [{ type: 'text', text: 'Read image file [image/png]' }, { type: 'image', data, mimeType: 'image/png' }],
        isError: false,
        timestamp: 3
      }
    },
    { type: 'message', id: 'm4', parentId: 'm3', message: { ...ai, role: 'assistant', content: [{ type: 'text', text: md }], stopReason: 'stop', timestamp: 4 } },
    { type: 'session_info', id: 'm5', parentId: 'm4', name: 'Chart' }
  ]
  writeFileSync(join(sessions, 'resume', '2026-12-12T00-00-00-000Z_fixture.jsonl'), entries.map((e) => JSON.stringify(e)).join('\n') + '\n')
  await win.reload() // the sidebar lists the fixture written after launch
  await win.getByRole('complementary', { name: 'Sessions' }).getByRole('button', { name: /Chart/ }).click()
  const log = win.getByRole('log')
  await checkToolThumb(win, log)
  await checkReply(log, refused)
  expect(errors).toEqual([])
})
