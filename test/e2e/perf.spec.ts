import { _electron as electron, expect, test } from '@playwright/test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

// Renderer cost of one streamed reply: a long markdown reply with code (fake Pi's perf scenario) into a resumed
// conversation of 120 finished messages. Prints the renderer's script, layout, style and
// task time over the reply, from CDP Performance.getMetrics. Run with OPM_PERF=1.

const created: string[] = []
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'opm-desktop-perf-'))
  created.push(dir)
  return dir
}
test.afterAll(() => {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

/** A resumed session of `pairs` questions and markdown answers with a code block each. */
function fixture(sessions: string, folder: string, pairs: number): void {
  const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
  const ai = { api: 'fake', provider: 'fake', model: 'fake-model', usage, stopReason: 'stop' }
  const answer = (n: number): string =>
    [`Answer ${n}, with **bold**, \`code\` and a list:`, '', '- one', '- two', '', '```ts', `const n = ${n}`, 'console.info(n)', '```'].join('\n')
  const entries: unknown[] = [{ type: 'session', version: 3, id: 'perf', timestamp: '2026-12-19T00:00:00.000Z', cwd: folder }]
  let parent: string | null = null
  for (let n = 1; n <= pairs; n++) {
    const u = `u${n}`
    const a = `a${n}`
    entries.push({ type: 'message', id: u, parentId: parent, message: { role: 'user', content: `Question ${n}`, timestamp: n * 2 } })
    entries.push({ type: 'message', id: a, parentId: u, message: { ...ai, role: 'assistant', content: [{ type: 'text', text: answer(n) }], timestamp: n * 2 + 1 } })
    parent = a
  }
  entries.push({ type: 'session_info', id: 'info', parentId: parent, name: 'Perf fixture' })
  mkdirSync(join(sessions, 'resume'), { recursive: true })
  writeFileSync(join(sessions, 'resume', '2026-12-19T00-00-00-000Z_perf.jsonl'), entries.map((e) => JSON.stringify(e)).join('\n') + '\n')
}

test('the startup chunks hold no shiki code (it loads by dynamic import the first time code is shown)', () => {
  const html = readFileSync(resolve('out/renderer/index.html'), 'utf8')
  const scripts = [...html.matchAll(/(?:src|href)="\.\/(assets\/[^"]+\.js)"/g)].map((m) => m[1])
  expect(scripts.length).toBeGreaterThan(0)
  for (const file of scripts) {
    const code = readFileSync(join(dirname(resolve('out/renderer/index.html')), file), 'utf8')
    for (const marker of ['ShikiError', 'createHighlighterCore', 'codeToTokensBase']) expect(code.includes(marker), `${file} has ${marker}`).toBe(false)
  }
})

test('renderer cost of streaming a long reply', async () => {
  test.skip(process.env.OPM_PERF !== '1', 'set OPM_PERF=1 to measure')
  test.setTimeout(180_000)
  const sessions = temp()
  const folder = temp()
  fixture(sessions, folder, 60)
  const agentDir = temp()
  writeFileSync(join(agentDir, 'models.json'), JSON.stringify({ providers: { fake: { baseUrl: 'http://localhost:11434/v1', models: [{ id: 'fake-model' }] } } }))
  const app = await electron.launch({
    args: [resolve('out/main/index.js'), `--user-data-dir=${temp()}`],
    env: {
      ...process.env,
      OPM_PI_BIN: `node "${resolve('test/fake-pi/fake-pi.mjs')}"`,
      PI_CODING_AGENT_DIR: agentDir,
      PI_CODING_AGENT_SESSION_DIR: sessions,
      FAKE_PI_DELTA_MS: '5'
    }
  })
  try {
    const win = await app.firstWindow()
    await win.setViewportSize({ width: 1400, height: 900 })
    const open = Date.now()
    await win.getByRole('complementary', { name: 'Sessions' }).getByRole('button', { name: /Perf fixture/ }).click()
    const log = win.getByRole('log')
    await expect(log).toContainText('Answer 60')
    const openMs = Date.now() - open
    await win.waitForTimeout(1000) // let highlighting and layout settle

    const cdp = await win.context().newCDPSession(win)
    await cdp.send('Performance.enable')
    const metrics = async (): Promise<Record<string, number>> =>
      Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]))
    const box = win.getByRole('combobox', { name: 'Message' })
    await box.fill('perf: go')
    const before = await metrics()
    const start = Date.now()
    await box.press('Enter')
    await expect(win.getByRole('button', { name: 'Stop' })).toBeVisible()
    await expect(win.getByRole('button', { name: 'Stop' })).toHaveCount(0, { timeout: 150_000 })
    const wallMs = Date.now() - start
    const after = await metrics()
    await expect(log).toContainText("const value11 = compute(11, 'part 12')")
    await win.waitForTimeout(500) // highlighting lands
    await expect(win.getByRole('button', { name: 'Jump to latest' })).toHaveCount(0) // still following

    const ms = (name: string): number => Math.round((after[name] - before[name]) * 1000)
    const result = {
      wallMs,
      taskMs: ms('TaskDuration'),
      scriptMs: ms('ScriptDuration'),
      layoutMs: ms('LayoutDuration'),
      styleMs: ms('RecalcStyleDuration'),
      openMs
    }
    process.stdout.write(`OPM_PERF ${JSON.stringify(result)}\n`)

    // SHOTS=<dir>: light and dark screenshots of the finished reply.
    const shots = process.env.SHOTS
    for (const scheme of shots ? (['light', 'dark'] as const) : []) {
      await win.emulateMedia({ colorScheme: scheme })
      await win.waitForTimeout(500)
      const png = await app.evaluate(async ({ BrowserWindow }) => {
        const wc = BrowserWindow.getAllWindows()[0].webContents
        wc.invalidate()
        await new Promise((r) => setTimeout(r, 300))
        await wc.capturePage() // the first capture of a hidden window can be a stale frame
        return (await wc.capturePage()).toPNG().toString('base64')
      })
      writeFileSync(join(shots!, `stream-${scheme}.png`), Buffer.from(png, 'base64'))
    }
  } finally {
    await app.close().catch(() => {})
  }
})
