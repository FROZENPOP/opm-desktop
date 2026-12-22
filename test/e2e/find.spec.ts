import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// Find in the conversation (Ctrl+F) and Copy reply, in the built app against the fake Pi. Set SHOTS=<dir> to also save
// light and dark screenshots of the find bar.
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

async function launch(): Promise<{ win: Page; errors: string[] }> {
  const agentDir = temp()
  writeFileSync(join(agentDir, 'models.json'), JSON.stringify({ providers: { fake: { baseUrl: 'http://localhost:11434/v1', models: [{ id: 'fake-model' }] } } }))
  app = await electron.launch({
    args: [resolve('out/main/index.js'), `--user-data-dir=${temp()}`],
    env: {
      ...process.env,
      OPM_PI_BIN: `node "${resolve('test/fake-pi/fake-pi.mjs')}"`,
      PI_CODING_AGENT_DIR: agentDir,
      PI_CODING_AGENT_SESSION_DIR: temp(),
      FAKE_PI_DELTA_MS: '5'
    }
  })
  const folder = temp()
  await app.evaluate(({ dialog, clipboard }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
    const g = globalThis as unknown as { copied: string[] }
    g.copied = []
    clipboard.writeText = async (t: string) => void g.copied.push(t) // never the owner's real clipboard
  }, folder)
  const win = await app.firstWindow()
  const errors: string[] = []
  win.on('pageerror', (e) => errors.push(e.message))
  win.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && errors.push(m.text()))
  await win.setViewportSize({ width: 1200, height: 900 })
  await win.getByRole('button', { name: 'Choose folder' }).click()
  await expect(win.getByRole('button', { name: /^Model:/ })).toBeEnabled()
  return { win, errors }
}

const send = async (win: Page, text: string): Promise<void> => {
  const box = win.getByRole('combobox', { name: 'Message' })
  await box.fill(text)
  await box.press('Enter')
}
const bar = (win: Page): Locator => win.getByRole('search', { name: 'Find in conversation' })
const field = (win: Page): Locator => win.getByRole('textbox', { name: 'Find' })
const count = (win: Page): Locator => bar(win).getByRole('status')
const marks = (win: Page): Promise<{ all: string[]; current: string[] }> =>
  win.evaluate(() => {
    const text = (name: string): string[] => [...((CSS.highlights.get(name) ?? []) as Iterable<Range>)].map(String)
    return { all: text('find-match'), current: text('find-current') }
  })

// A reply long enough to scroll: "needle" near its top and bottom, and "foo **bar**" across markup.
const REPLY = ['## Start', '', 'The first needle, with foo **bar**.', '', 'Keep two  spaces\nand a soft wrap.', '', ...Array.from({ length: 40 }, (_, i) => `Filler paragraph ${i}.\n`), 'A needle at the end.'].join('\n')

test('Ctrl+F finds visible text, moves and wraps, stops following; Escape closes it; switching session closes it', async () => {
  const { win, errors } = await launch()
  // No conversation on screen: nothing opens.
  await win.keyboard.press('ControlOrMeta+f')
  await expect(bar(win)).toHaveCount(0)

  await send(win, `find: ${REPLY}`)
  const log = win.getByRole('log')
  await expect(log.getByText('The last needle.')).toBeVisible({ timeout: 30_000 })
  await expect(win.getByRole('button', { name: 'Send' })).toBeVisible()

  await win.keyboard.press('ControlOrMeta+Shift+f')
  await win.keyboard.press('ControlOrMeta+Alt+f')
  await expect(bar(win)).toHaveCount(0)
  await win.keyboard.press('ControlOrMeta+f')
  await expect(field(win)).toBeFocused()

  // The question's two (as typed), the reply's two and the last reply's one; not the thinking or the tool row.
  await field(win).fill('NEEDLE')
  await expect(count(win)).toHaveText(/^\d of 5$/)
  expect((await marks(win)).all).toEqual(['needle', 'needle', 'needle', 'needle', 'needle'])
  const index = async (): Promise<number> => Number((await count(win).textContent())!.split(' ')[0])
  const start = await index()
  for (let i = 0; i < 5; i++) await field(win).press('Enter')
  expect(await index()).toBe(start) // wrapped all the way round
  await field(win).press('Shift+Enter')
  expect(await index()).toBe(start === 1 ? 5 : start - 1)

  // Go to the reply's first needle (the third match): it scrolls into view and following stops.
  while ((await index()) !== 3) await field(win).press('Enter')
  await expect(win.getByRole('button', { name: /Jump to latest/ })).toBeVisible()
  const inView = await win.evaluate(() => {
    const r = [...(CSS.highlights.get('find-current') as Iterable<Range>)][0].getBoundingClientRect()
    const s = document.querySelector('[role="log"]')!.parentElement!.getBoundingClientRect()
    return r.top >= s.top && r.bottom <= s.bottom
  })
  expect(inView).toBe(true)

  // Across inline markup; a rendered reply's "foo **bar**" is "foo bar" (the question shows the asterisks).
  await field(win).fill('foo bar')
  await expect(count(win)).toHaveText('1 of 1')
  await field(win).fill('zzz')
  await expect(count(win)).toHaveText('No matches')
  // Whitespace as shown: the reply collapses "two  spaces" and the soft wrap, the question (pre-wrap) keeps both.
  await field(win).fill('two spaces and a soft')
  await expect(count(win)).toHaveText('1 of 1')
  await field(win).fill('two  spaces')
  await expect(count(win)).toHaveText('1 of 1')

  // Ctrl+F again refocuses and selects the text.
  await win.getByRole('combobox', { name: 'Message' }).focus()
  await win.keyboard.press('ControlOrMeta+f')
  await expect(field(win)).toBeFocused()
  expect(await field(win).evaluate((i: HTMLInputElement) => [i.selectionStart, i.selectionEnd])).toEqual([0, 11])

  // 360 px: the bar fits.
  await win.setViewportSize({ width: 360, height: 700 })
  const box = (await bar(win).boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(360)
  await win.setViewportSize({ width: 1200, height: 900 })

  // Escape from a button in the bar closes it, clears the marks and puts focus back in the composer.
  await field(win).fill('needle')
  await bar(win).getByRole('button', { name: 'Next match' }).focus()
  await win.keyboard.press('Escape')
  await expect(bar(win)).toHaveCount(0)
  expect(await win.evaluate(() => CSS.highlights.size)).toBe(0)
  await expect(win.getByRole('combobox', { name: 'Message' })).toBeFocused()

  // A narrow window with the right pane over the conversation: Ctrl+F opens nothing nobody could see.
  await win.setViewportSize({ width: 600, height: 700 })
  await win.keyboard.press('ControlOrMeta+j')
  await expect(log).toBeHidden()
  await win.keyboard.press('ControlOrMeta+f')
  await expect(bar(win)).toHaveCount(0)
  await win.keyboard.press('ControlOrMeta+j')
  await expect(log).toBeVisible()
  await win.setViewportSize({ width: 1200, height: 900 })

  // A new session (the empty screen) closes it, and Ctrl+F there does nothing.
  await win.keyboard.press('ControlOrMeta+f')
  await expect(bar(win)).toBeVisible()
  await win.keyboard.press('ControlOrMeta+n')
  await expect(win.getByRole('heading', { name: 'What should we work on?' })).toBeVisible()
  await expect(bar(win)).toHaveCount(0)
  await win.keyboard.press('ControlOrMeta+f')
  await expect(bar(win)).toHaveCount(0)
  expect(errors).toEqual([])
})

test('while a reply streams, matches refresh at most four times a second; Escape closes without stopping the run', async () => {
  const { win, errors } = await launch()
  await send(win, 'slow: go')
  const log = win.getByRole('log')
  await expect(log.getByText(/word20 /)).toBeVisible({ timeout: 30_000 })
  await win.keyboard.press('ControlOrMeta+f')
  await field(win).fill('word')
  await expect(count(win)).toHaveText(/of \d+$/)
  // Count how often the count changes over two seconds of streaming.
  const changes = await win.evaluate(async () => {
    const status = document.querySelector('[role="search"] [role="status"]')!
    let n = 0
    const mo = new MutationObserver(() => n++)
    mo.observe(status, { childList: true, characterData: true, subtree: true })
    await new Promise((r) => setTimeout(r, 2000))
    mo.disconnect()
    return n
  })
  expect(changes).toBeGreaterThan(2)
  expect(changes).toBeLessThanOrEqual(9) // 4 a second, plus one window's slack
  await field(win).press('Escape')
  await expect(bar(win)).toHaveCount(0)
  await expect(win.getByRole('button', { name: 'Stop' })).toBeVisible() // still running
  await win.getByRole('button', { name: 'Stop' }).click()
  expect(errors).toEqual([])
})

test('Copy reply shows on hover and focus without moving anything, and copies the reply text only', async () => {
  const { win, errors } = await launch()
  await send(win, 'find: Some **bold** text.')
  const log = win.getByRole('log')
  await expect(log.getByText('The last needle.')).toBeVisible({ timeout: 30_000 })
  const buttons = log.getByRole('button', { name: 'Copy reply' })
  await expect(buttons).toHaveCount(2)
  const first = buttons.first()
  const opacity = (): Promise<string> => first.evaluate((b) => getComputedStyle(b.parentElement!).opacity)
  const before = await first.boundingBox()
  expect(await opacity()).toBe('0')
  await log.getByText('Some bold text.').hover()
  await expect.poll(opacity).toBe('1')
  expect(await first.boundingBox()).toEqual(before)
  await win.getByRole('combobox', { name: 'Message' }).hover()
  await expect.poll(opacity).toBe('0')
  await first.focus()
  await expect.poll(opacity).toBe('1')
  await win.keyboard.press('Enter')
  await expect(first.locator('xpath=..').getByRole('status')).toHaveText('Copied')
  const copied = await app!.evaluate(() => (globalThis as unknown as { copied: string[] }).copied)
  expect(copied).toEqual(['Some **bold** text.'])
  expect(errors).toEqual([])

  const shots = process.env.SHOTS
  if (shots) {
    await send(win, `find: ${REPLY}`)
    await expect(log.getByText('The last needle.').nth(1)).toBeVisible({ timeout: 30_000 })
    await win.keyboard.press('ControlOrMeta+f')
    await field(win).fill('needle')
    await field(win).press('Enter')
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
      writeFileSync(join(shots, `find-${scheme}.png`), Buffer.from(png, 'base64'))
    }
  }
})
