import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// Everything a test creates is undone in afterEach, also when it fails: its apps are closed, then its temp dirs removed.
const created: string[] = []
const apps: ElectronApplication[] = []
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'opm-desktop-e2e-'))
  created.push(dir)
  return dir
}
let lastProfile = ''

// Each launch gets its own Electron profile and an empty Pi sessions dir (unless the test passes one), so nothing
// is read from or written to the owner's profile or real sessions.
async function launch(env: Record<string, string>): Promise<ElectronApplication> {
  lastProfile = temp()
  const app = await electron.launch({
    args: [resolve('out/main/index.js'), `--user-data-dir=${lastProfile}`],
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
  for (const app of apps.splice(0)) await app.close().catch(() => {}) // already closed is fine
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

test('prompt streams markdown and tool output, steer while running, then stop', async () => {
  const folder = temp()
  const app = await launch({ FAKE_PI_DELTA_MS: '30' })
  try {
    // By real path: on macOS the temp folder is under /var, a link to /private/var.
    expect(realpathSync(await app.evaluate(({ app }) => app.getPath('userData')))).toBe(realpathSync(lastProfile))
    // The native folder dialog can't be driven, so answer it from the main process.
    await app.evaluate(({ dialog }, dir) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
    }, folder)
    const win = await app.firstWindow()
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.isVisible()))).toEqual([false])
    const errors: string[] = []
    win.on('pageerror', (e) => errors.push(e.message))
    win.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && errors.push(m.text()))
    await win.setViewportSize({ width: 1100, height: 800 })

    await expect(win.getByRole('heading', { name: 'What should we work on?' })).toBeVisible()
    // An empty temp sessions dir: real sessions must never show up here.
    await expect(win.getByRole('complementary', { name: 'Sessions' })).toContainText('No sessions yet')
    await win.screenshot({ path: 'test-results/screens/empty.png' })
    await win.getByRole('button', { name: 'Choose folder' }).click()
    await expect(win.getByTestId('session-folder')).toHaveText(folder)

    const box = win.getByRole('combobox', { name: 'Message' })
    const send = win.getByRole('button', { name: 'Send' })
    const stop = win.getByRole('button', { name: 'Stop' })
    await box.fill('md: show me the plan')
    await box.press('Enter')

    const log = win.getByRole('log')
    await expect(log.locator('[data-label="You"]')).toHaveText('md: show me the plan')
    await expect(stop).toBeVisible()
    await expect(log.getByRole('heading', { name: 'Plan' })).toBeVisible()
    await expect(log.getByRole('table')).toBeVisible()
    await expect(log.getByText('const answer: number = 42')).toBeVisible()
    await expect(log.locator('script, img')).toHaveCount(0)

    const tool = log.getByRole('button', { name: /bash/ })
    await expect(tool).toContainText('npm test')
    await tool.click()
    const output = log.getByTestId('tool-output')
    await expect(output).toContainText('test 1 passed') // streamed before the tool ends
    await expect(output).toContainText('test 60 passed')
    await expect(tool.getByRole('img', { name: 'Done' })).toBeVisible()
    await expect(log.getByText('tests pass.')).toBeVisible()
    await expect(send).toBeVisible()
    await expect(log.getByRole('button', { name: /Thought for/ })).toBeVisible()
    await expect(win.getByTestId('tps')).toBeVisible()
    await expect(win.getByRole('img', { name: /^Context: / })).toBeVisible()

    // Scrolling up stops following; screenshots show the top of the conversation.
    await log.evaluate((el) => el.parentElement?.scrollTo(0, 0))
    const jump = win.getByRole('button', { name: 'Jump to latest' })
    await expect(jump).toBeVisible()
    for (const scheme of ['dark', 'light'] as const) {
      await win.emulateMedia({ colorScheme: scheme })
      await win.screenshot({ path: `test-results/screens/conversation-${scheme}.png` })
    }
    await win.keyboard.press('ControlOrMeta+b') // the shell's sidebar toggle, for the phone-width shot
    await win.setViewportSize({ width: 390, height: 800 })
    await win.screenshot({ path: 'test-results/screens/conversation-phone.png' })
    await win.setViewportSize({ width: 1100, height: 800 })
    await win.keyboard.press('ControlOrMeta+b')
    await jump.click()
    await expect(jump).toBeHidden()
    await expect(log.getByText('tests pass.')).toBeInViewport()

    await box.fill('slow: keep talking')
    await box.press('Enter')
    await expect(stop).toBeVisible()
    await expect(log.locator('[data-label="Pi"]').last()).toContainText('word3')
    await box.fill('turn left')
    await box.press('Enter')
    const chips = win.getByRole('list', { name: 'Queued messages' })
    await expect(chips).toContainText('Steerturn left')
    await win.screenshot({ path: 'test-results/screens/composer-running.png' })
    await win.setViewportSize({ width: 390, height: 800 })
    await win.keyboard.press('ControlOrMeta+b')
    await win.screenshot({ path: 'test-results/screens/composer-running-phone.png' })
    await win.keyboard.press('ControlOrMeta+b')
    await win.setViewportSize({ width: 1100, height: 800 })
    await stop.click()
    await expect(send).toBeVisible()
    await expect(chips).toHaveCount(0)
    await expect(box).toHaveValue('turn left') // the cleared queue comes back into the draft
    await expect(log.locator('[data-label="Pi"]').last()).not.toContainText('word999')

    expect(errors).toEqual([])
  } finally {
    await app.close()
  }
})

test('a slow model: Working… counts seconds while nothing streams, then its thought shows live', async () => {
  const folder = temp()
  const app = await launch({ FAKE_PI_DELTA_MS: '20' })
  try {
    await app.evaluate(({ dialog }, dir) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
    }, folder)
    const win = await app.firstWindow()
    const errors: string[] = []
    win.on('pageerror', (e) => errors.push(e.message))
    win.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && errors.push(m.text()))
    await win.setViewportSize({ width: 1100, height: 800 })
    // SHOTS=<dir> saves screenshots, dark and light.
    const shoot = async (name: string): Promise<void> => {
      if (!process.env.SHOTS) return
      for (const scheme of ['dark', 'light'] as const) {
        await win.emulateMedia({ colorScheme: scheme })
        await win.screenshot({ path: join(process.env.SHOTS, `${name}-${scheme}.png`) })
      }
    }
    await win.getByRole('button', { name: 'Choose folder' }).click()
    const box = win.getByRole('combobox', { name: 'Message' })
    await box.fill('ponder: take your time')
    await box.press('Enter')

    // About 3 s with nothing streamed: the Working line, counting.
    const working = win.getByTestId('working')
    await expect(working).toHaveText(/^Working…/)
    await expect(working).toHaveText(/Working… [12]s/)
    await shoot('working')

    // Then the thought streams: the line goes, and its latest lines show under Thinking….
    const live = win.getByTestId('thinking-live')
    await expect(live).toContainText(/Thinking step \d+/)
    await expect(working).toHaveCount(0)
    await shoot('thinking-live')
    await expect(win.getByRole('log')).toContainText('Done pondering.')
    await expect(live).toHaveCount(0)
    await expect(win.getByRole('button', { name: /Thought for/ })).toBeVisible()
    await expect(working).toHaveCount(0)
    expect(errors).toEqual([])
  } finally {
    await app.close()
  }
})

test('attach an image and a text file, send, and the fake Pi reports the image', async () => {
  const folder = temp()
  const files = temp()
  const shot = join(files, 'shot.png')
  // A 16x16 PNG, so the thumbnail and the overlay have something to show.
  writeFileSync(shot, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAJUlEQVR4nGP49fMrHOnnr4UjXOIMg1ADMYqQxQejhkEYrCMxHgACyRmfxCXMuwAAAABJRU5ErkJggg==', 'base64'))
  writeFileSync(join(files, 'notes.md'), '# Notes\n\nRemember the tests.\n')
  writeFileSync(join(files, 'spec.pdf'), '%PDF-1.7\n')
  const app = await launch({})
  try {
    await app.evaluate(({ dialog }, dir) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
    }, folder)
    const win = await app.firstWindow()
    const errors: string[] = []
    win.on('pageerror', (e) => errors.push(e.message))
    win.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && errors.push(m.text()))
    await win.setViewportSize({ width: 1100, height: 800 })
    await win.getByRole('button', { name: 'Choose folder' }).click()
    await expect(win.getByTestId('session-folder')).toHaveText(folder)

    const box = win.getByRole('combobox', { name: 'Message' })
    await win.getByLabel('Attach files').setInputFiles([shot, join(files, 'notes.md'), join(files, 'spec.pdf')])
    const chips = win.getByRole('list', { name: 'Attachments' })
    await expect(chips.getByRole('img', { name: 'shot.png' })).toBeVisible()
    await expect(chips).toContainText('notes.md')
    await expect(win.getByRole('alert')).toContainText('spec.pdf is a PDF')
    await box.fill('What is in this picture?')
    for (const scheme of ['dark', 'light'] as const) {
      await win.emulateMedia({ colorScheme: scheme })
      await win.screenshot({ path: `test-results/screens/attachments-${scheme}.png` })
    }
    await win.keyboard.press('ControlOrMeta+b')
    await win.setViewportSize({ width: 390, height: 800 })
    await win.screenshot({ path: 'test-results/screens/attachments-phone.png' })
    await win.setViewportSize({ width: 1100, height: 800 })
    await win.keyboard.press('ControlOrMeta+b')
    await win.emulateMedia({ colorScheme: 'dark' })

    await box.press('Enter')
    const log = win.getByRole('log')
    await expect(log.locator('[data-label="Pi"]').last()).toHaveText('I received 1 image (image/png, 94 bytes).')
    await expect(chips).toHaveCount(0)
    const bubble = log.locator('[data-label="You"]')
    await expect(bubble).toContainText('What is in this picture?')
    await expect(bubble.getByRole('button', { name: 'notes.md' })).toBeVisible()
    await expect(bubble).not.toContainText('Remember the tests.') // collapsed under its chip
    await win.screenshot({ path: 'test-results/screens/sent-attachments.png' })
    await bubble.getByRole('button', { name: 'View image 1 of 1' }).click()
    const overlay = win.getByRole('dialog', { name: 'Image 1 of 1' })
    await expect(overlay).toBeVisible()
    await win.screenshot({ path: 'test-results/screens/image-overlay.png' })
    await win.keyboard.press('Escape')
    await expect(overlay).toBeHidden()

    // A model without image input: the composer warns and won't send.
    await win.getByRole('button', { name: /^Model: / }).click()
    await win.getByRole('menuitem', { name: 'More models' }).click()
    await win.getByRole('option', { name: /Fake Model 2/ }).click()
    await expect(win.getByRole('button', { name: /^Model: Fake Model 2/ })).toBeVisible()
    await win.getByLabel('Attach files').setInputFiles(shot)
    await expect(win.getByRole('alert')).toContainText("fake-model-2 can't read images")
    await expect(win.getByRole('button', { name: 'Send' })).toBeDisabled()
    await win.screenshot({ path: 'test-results/screens/attachments-blocked.png' })
    expect(errors).toEqual([])
  } finally {
    await app.close()
  }
})

test('Stop with two waiting messages that have photos: both are back in the box, and go out again byte for byte', async () => {
  const files = temp()
  const folder = temp()
  const log = join(files, 'messages.log')
  const photos = [
    'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAJUlEQVR4nGP49fMrHOnnr4UjXOIMg1ADMYqQxQejhkEYrCMxHgACyRmfxCXMuwAAAABJRU5ErkJggg==',
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
  ]
  const paths = photos.map((_, i) => join(files, ['door.png', 'window.png'][i]))
  photos.forEach((p, i) => writeFileSync(paths[i], Buffer.from(p, 'base64')))
  const sent = (): { type: string; message: string; images?: string[] }[] =>
    existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((m) => !m.message.startsWith('/opm-')) : []
  const app = await launch({ FAKE_PI_DELTA_MS: '30', FAKE_PI_MESSAGE_LOG: log })
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
  }, folder)
  const win = await app.firstWindow()
  const errors: string[] = []
  win.on('pageerror', (e) => errors.push(e.message))
  win.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && errors.push(m.text()))
  await win.setViewportSize({ width: 1100, height: 800 })
  await win.getByRole('button', { name: 'Choose folder' }).click()
  await expect(win.getByTestId('session-folder')).toHaveText(folder)

  const box = win.getByRole('combobox', { name: 'Message' })
  const chips = win.getByRole('list', { name: 'Attachments' })
  const queued = win.getByRole('list', { name: 'Queued messages' }).getByRole('listitem')
  await box.fill('slow: keep talking')
  await box.press('Enter')
  await expect(win.getByRole('log').locator('[data-label="Pi"]').last()).toContainText('word3')
  for (const [i, text] of ['paint this door', 'and this window'].entries()) {
    await win.getByLabel('Attach files').setInputFiles(paths[i])
    await expect(chips.getByRole('listitem')).toHaveCount(1)
    await box.fill(text)
    await box.press('Enter')
    await expect(queued).toHaveCount(i + 1)
    await expect(chips).toHaveCount(0)
  }
  await win.getByRole('button', { name: 'Stop' }).click()
  await expect(box).toHaveValue('paint this door\nand this window')
  await expect(queued).toHaveCount(0)
  await expect(chips.getByRole('img')).toHaveCount(2)
  await expect(chips.getByRole('img', { name: 'door.png' })).toBeVisible()
  await expect(chips.getByRole('img', { name: 'window.png' })).toBeVisible()
  await expect(win.getByRole('button', { name: 'Send' })).toBeEnabled()
  const waited = [
    { type: 'steer', message: 'paint this door', images: [photos[0]] },
    { type: 'steer', message: 'and this window', images: [photos[1]] }
  ]
  expect(sent().slice(1)).toEqual(waited) // nothing went out by itself
  await win.screenshot({ path: 'test-results/screens/stopped-with-photos.png' })
  await win.keyboard.press('ControlOrMeta+b')
  await win.setViewportSize({ width: 390, height: 800 })
  await win.screenshot({ path: 'test-results/screens/stopped-with-photos-phone.png' })
  await win.setViewportSize({ width: 1100, height: 800 })
  await win.keyboard.press('ControlOrMeta+b')

  await box.press('Enter')
  await expect(win.getByRole('log').locator('[data-label="Pi"]').last()).toContainText('I received 2 images')
  expect(sent().slice(3)).toEqual([{ type: 'prompt', message: 'paint this door\nand this window', images: photos }])
  expect(errors).toEqual([])
})

test('an approval card answers Pi: allow, deny and Esc, then focus returns to the composer', async () => {
  const folder = temp()
  const app = await launch({})
  try {
    await app.evaluate(({ dialog }, dir) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
    }, folder)
    const win = await app.firstWindow()
    const errors: string[] = []
    win.on('pageerror', (e) => errors.push(e.message))
    win.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && errors.push(m.text()))
    await win.setViewportSize({ width: 1100, height: 800 })
    await win.getByRole('button', { name: 'Choose folder' }).click()
    await expect(win.getByTestId('session-folder')).toHaveText(folder)

    const box = win.getByRole('combobox', { name: 'Message' })
    const log = win.getByRole('log')
    const card = win.getByRole('dialog', { name: 'Allow bash: rm -rf build?' })
    const cases = [
      { answer: () => card.getByRole('button', { name: 'Allow once' }).click(), reply: 'value=Allow once' },
      { answer: () => card.getByRole('button', { name: 'Deny' }).click(), reply: 'value=Deny' },
      { answer: () => win.keyboard.press('Escape'), reply: 'cancelled' }
    ]
    for (const [i, c] of cases.entries()) {
      await box.fill(`select: case ${i}`)
      await box.press('Enter')
      await expect(card).toBeVisible()
      await expect(card).toBeFocused() // the card takes focus, never a button
      await expect(win.getByRole('button', { name: 'Stop' })).toBeVisible()
      if (i === 0) {
        for (const scheme of ['dark', 'light'] as const) {
          await win.emulateMedia({ colorScheme: scheme })
          await win.screenshot({ path: `test-results/screens/approval-${scheme}.png` })
        }
        await win.emulateMedia({ colorScheme: 'dark' })
        await win.setViewportSize({ width: 390, height: 800 })
        await win.screenshot({ path: 'test-results/screens/approval-phone.png' })
        await win.setViewportSize({ width: 1100, height: 800 })
      }
      await c.answer()
      await expect(card).toBeHidden()
      await expect(log.locator('[data-label="Pi"]').last()).toHaveText(`Extension UI answer: ${c.reply}.`)
      await expect(win.getByRole('button', { name: 'Send' })).toBeVisible() // the run ended
      await expect(box).toBeFocused()
    }
    expect(errors).toEqual([])
  } finally {
    await app.close()
  }
})

test('quitting while open is pending shuts the starting Pi down', async () => {
  const dir = temp()
  const pidFile = join(dir, 'pi.pid')
  const app = await launch({ FAKE_PI_HUNG: '1', FAKE_PI_PID_FILE: pidFile })
  await app.evaluate(({ dialog }, d) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [d] })
  }, dir)
  const win = await app.firstWindow()
  await win.getByRole('button', { name: 'Choose folder' }).click()
  await expect(win.getByText('Starting Pi…')).toBeVisible()
  await expect.poll(() => existsSync(pidFile)).toBe(true)
  const pid = Number(readFileSync(pidFile, 'utf8'))
  expect(alive(pid)).toBe(true)

  await app.evaluate(({ app }) => app.quit())
  await app.waitForEvent('close')
  // The hung Pi ignores stdin EOF, so this also covers the 5 s kill.
  await expect.poll(() => alive(pid), { timeout: 10_000 }).toBe(false)
})

test('a resumed session shows its history, including an edit tool row', async () => {
  const folder = temp()
  const sessions = temp()
  const dir = join(sessions, 'resume')
  mkdirSync(dir)
  const file = join(dir, '2026-12-08T00-00-00-000Z_fixture.jsonl')
  const patch = '--- README.md\n+++ README.md\n@@ -1,1 +1,1 @@\n-Hello\n+Hello, world\n'
  const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
  const ai = { api: 'fake', provider: 'fake', model: 'fake-model', usage }
  const entries = [
    { type: 'session', version: 3, id: 'fixture', timestamp: '2026-12-08T00:00:00.000Z', cwd: folder },
    { type: 'message', id: 'm1', parentId: null, message: { role: 'user', content: 'Fix the greeting', timestamp: 1 } },
    {
      type: 'message',
      id: 'm2',
      parentId: 'm1',
      message: {
        ...ai,
        role: 'assistant',
        content: [
          { type: 'text', text: 'Updating **README.md**.' },
          { type: 'toolCall', id: 'call_e', name: 'edit', arguments: { path: 'README.md', edits: [{ oldText: 'Hello', newText: 'Hello, world' }] } }
        ],
        stopReason: 'toolUse',
        timestamp: 2
      }
    },
    {
      type: 'message',
      id: 'm3',
      parentId: 'm2',
      message: {
        role: 'toolResult',
        toolCallId: 'call_e',
        toolName: 'edit',
        content: [{ type: 'text', text: 'Successfully replaced 1 block(s) in README.md.' }],
        details: { diff: patch.split('\n').slice(2).join('\n'), patch },
        isError: false,
        timestamp: 3
      }
    },
    { type: 'message', id: 'm4', parentId: 'm3', message: { ...ai, role: 'assistant', content: [{ type: 'text', text: 'The greeting is fixed.' }], stopReason: 'stop', timestamp: 4 } },
    { type: 'session_info', id: 'm5', parentId: 'm4', name: 'Greeting fix' }
  ]
  const lines = entries.map((e) => JSON.stringify(e))
  lines.splice(2, 0, '{"type":"message", truncated') // a malformed line is skipped, as Pi does
  writeFileSync(file, lines.join('\n') + '\n')
  writeFileSync(join(folder, 'README.md'), 'Hello, world\n')

  const app = await launch({ PI_CODING_AGENT_SESSION_DIR: sessions })
  try {
    const win = await app.firstWindow()
    await win.setViewportSize({ width: 1100, height: 800 }) // wide enough for the sidebar to be open
    const errors: string[] = []
    win.on('pageerror', (e) => errors.push(e.message))
    // Resume from the sidebar.
    await win.getByRole('complementary', { name: 'Sessions' }).getByRole('button', { name: /Greeting fix/ }).click()
    const log = win.getByRole('log')
    await expect(log.locator('[data-label="You"]')).toHaveText('Fix the greeting')
    await expect(log.locator('[data-label="Pi"]').first()).toContainText('Updating README.md.')
    await expect(log.locator('[data-label="Pi"]').last()).toContainText('The greeting is fixed.')
    const edit = log.getByRole('button', { name: /edit/ })
    await expect(edit).toContainText('README.md')
    await expect(edit.getByRole('img', { name: 'Done' })).toBeVisible()
    await expect(win.locator('main header')).toContainText('Greeting fix')

    // Opening the diff pane must not scroll the shell sideways while it slides in. Sampled with setTimeout:
    // requestAnimationFrame barely runs in a hidden (OPM_HEADLESS) window.
    await expect(win.getByRole('complementary', { name: 'Changes' })).toHaveCount(0)
    const samples = await win.evaluate(async () => {
      const row = [...document.querySelectorAll('[role=log] button')].find((b) => /edit/.test(b.textContent ?? '')) as HTMLElement
      row.click()
      const out: number[][] = []
      const t = performance.now()
      while (performance.now() - t < 300) {
        const side = document.querySelector('aside[aria-label=Sessions]')!
        const shell = side.parentElement! // the shell's columns; its parent is the shell root
        out.push([shell.scrollLeft + shell.parentElement!.scrollLeft, Math.round(side.getBoundingClientRect().left)])
        await new Promise((r) => setTimeout(r, 10))
      }
      return out
    })
    await expect(win.getByRole('complementary', { name: 'Changes' })).toBeVisible()
    expect(samples.length).toBeGreaterThan(0)
    expect(samples.filter(([scroll, left]) => scroll !== 0 || left !== 0)).toEqual([])
    expect(errors).toEqual([])
  } finally {
    await app.close()
  }
})

test('a 5,000-line write row stays expanded while text streams, without blocking the main thread', async () => {
  const folder = temp()
  const app = await launch({ FAKE_PI_DELTA_MS: '15' })
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
  }, folder)
  const win = await app.firstWindow()
  await win.setViewportSize({ width: 860, height: 800 }) // conversation under its 760 px max
  await win.getByRole('button', { name: 'Choose folder' }).click()
  const box = win.getByRole('combobox', { name: 'Message' })
  await box.fill('bigwrite: go')
  await box.press('Enter')
  await expect(win.getByRole('log').getByText('Done writing big.txt.')).toBeVisible()
  await win.evaluate(() => {
    const w = window as unknown as { longs: number[] }
    w.longs = []
    new PerformanceObserver((l) => l.getEntries().forEach((e) => w.longs.push(Math.round(e.duration)))).observe({ type: 'longtask' })
  })
  await box.fill('slow: keep talking')
  await box.press('Enter')
  await expect(win.getByRole('button', { name: 'Stop' })).toBeVisible()
  // DOM click: Playwright's actionability checks would wait out a blocked main thread instead of measuring it.
  await win.evaluate(() =>
    ([...document.querySelectorAll('[role=log] button')].find((b) => /write/.test(b.textContent ?? '')) as HTMLElement).click()
  )
  await expect(win.getByTestId('tool-output').last()).toContainText('Successfully wrote to big.txt')
  await win.waitForTimeout(3000) // the slow stream keeps arriving
  await win.evaluate(() => (document.querySelector('[aria-label="Stop"]') as HTMLElement).click()) // the pane may cover it at 860
  // Measured 150 ms here (the click opens the diff pane); before the fix the thread blocked for minutes.
  const longs = await win.evaluate(() => (window as unknown as { longs: number[] }).longs)
  expect(Math.max(0, ...longs)).toBeLessThan(500)
})

test('a Pi that dies mid-tool: the tool row stops spinning and the exit reason shows', async () => {
  const folder = temp()
  const app = await launch({ FAKE_PI_DELTA_MS: '30' })
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
  }, folder)
  const win = await app.firstWindow()
  const errors: string[] = []
  win.on('pageerror', (e) => errors.push(e.message))
  win.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && errors.push(m.text()))
  await win.setViewportSize({ width: 1100, height: 800 })
  await win.getByRole('button', { name: 'Choose folder' }).click()
  const box = win.getByRole('combobox', { name: 'Message' })
  await box.fill('crash: build it')
  await box.press('Enter')

  const log = win.getByRole('log')
  const tool = log.getByRole('button', { name: /bash/ })
  await expect(tool.getByRole('img', { name: 'Running' })).toBeVisible()
  const reason = log.getByRole('alert')
  await expect(reason).toContainText('Pi exited (code 3).')
  await expect(reason).toContainText('fatal: the fake Pi ran out of memory')
  await expect(tool.getByRole('img', { name: 'Error' })).toBeVisible()
  await expect(log.getByRole('img', { name: 'Running' })).toHaveCount(0)
  await tool.click()
  await expect(log.getByTestId('tool-output')).toContainText('build step 5/40') // the output so far stays
  await expect(log.getByTestId('tool-output')).toContainText('Pi exited before this finished')
  await expect(win.getByRole('button', { name: 'Stop' })).toHaveCount(0)
  await expect(box).toBeDisabled()
  for (const scheme of ['dark', 'light'] as const) {
    await win.emulateMedia({ colorScheme: scheme })
    await win.screenshot({ path: `test-results/screens/exited-${scheme}.png` })
  }
  await win.keyboard.press('ControlOrMeta+b')
  await win.setViewportSize({ width: 390, height: 800 })
  await win.screenshot({ path: 'test-results/screens/exited-phone.png' })
  expect(errors).toEqual([])
})

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
