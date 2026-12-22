import { describe, expect, it, vi, type Mock } from 'vitest'
import type { ExtensionAPI, ToolResultEvent, ToolResultEventResult } from '@earendil-works/pi-coding-agent'
import opmContext, { COMPACT_AT, OUTPUT_CAP } from './opm-context'

type Handler = (event: unknown, ctx: unknown) => unknown

/** Loads the extension into a fake ExtensionAPI and returns its handlers by event name. */
function load(settings: () => unknown = () => ({})): Record<string, Handler> {
  const handlers: Record<string, Handler> = {}
  const pi = { on: (name: string, h: Handler) => void (handlers[name] = h), getSettings: settings }
  opmContext(pi as unknown as ExtensionAPI)
  return handlers
}

type Part = ToolResultEvent['content'][number]
interface ResultInit {
  input?: Record<string, unknown>
  content?: Part[]
  details?: unknown
  isError?: boolean
  structuredContent?: ToolResultEvent['structuredContent']
}

async function toolResult(toolName: string, text: string, init: ResultInit = {}): Promise<ToolResultEventResult | undefined> {
  const event = {
    type: 'tool_result',
    toolCallId: 't1',
    toolName,
    input: init.input ?? {},
    content: init.content ?? [{ type: 'text', text }],
    details: init.details,
    isError: init.isError ?? false,
    ...(init.structuredContent === undefined ? {} : { structuredContent: init.structuredContent })
  }
  return (await load().tool_result(event, {})) as ToolResultEventResult | undefined
}

function textOf(r: ToolResultEventResult | undefined): string {
  expect(r?.content).toHaveLength(1)
  const part = r!.content![0]
  if (part.type !== 'text') throw new Error('expected a text part')
  return part.text
}

/** `n` lines of 99 characters plus a newline each: line k reads "line k ...". */
const fileLines = (n: number, from = 1): string =>
  Array.from({ length: n }, (_, i) => `line ${from + i} `.padEnd(99, 'x')).join('\n')

describe('tool output cap', () => {
  it('cuts a 50,000-character read to the cap plus one hint line naming the next offset', async () => {
    const text = fileLines(500) + '\n'
    expect(text.length).toBe(50_000)
    const out = textOf(await toolResult('read', text, { input: { path: 'big.txt' } }))
    const lines = out.split('\n')
    const hint = lines.pop()!
    const kept = lines.join('\n')
    expect(kept.length).toBeLessThanOrEqual(OUTPUT_CAP)
    expect(text.startsWith(kept)).toBe(true)
    // 80 whole lines of 100 characters fit in 8,000; the last newline sits at index 7,999.
    expect(lines).toHaveLength(80)
    expect(hint).toMatch(/^\[opm-context: cut [\d,]+ of [\d,]+ characters\. Showing lines 1-80\. To read on, call read with offset=81 and limit=80\.\]$/)
  })

  it('counts the next read offset from the offset the read started at', async () => {
    const out = textOf(await toolResult('read', fileLines(200, 301), { input: { path: 'big.txt', offset: 301 } }))
    expect(out.split('\n').at(-2)).toMatch(/^line 380 /)
    expect(out).toMatch(/Showing lines 301-380\. To read on, call read with offset=381 and limit=80\.\]$/)
  })

  it("leaves a read alone when only Pi's own trailing note crosses the cap", async () => {
    // offset=81 limit=80 of 99-char lines: 7,999 characters of file, then Pi's note.
    for (const note of [
      '\n\n[420 more lines in file. Use offset=161 to continue.]',
      '\n\n[Showing lines 81-160 of 500. Use offset=161 to continue.]',
      '\n\n[Showing lines 81-160 of 500 (50KB limit). Use offset=161 to continue.]'
    ]) {
      const text = fileLines(80, 81) + note
      expect(text.length).toBeGreaterThan(OUTPUT_CAP)
      expect(await toolResult('read', text, { input: { path: 'big.txt', offset: 81, limit: 80 } })).toBeUndefined()
    }
  })

  it("does not count Pi's read note as a file line when the file text itself is over the cap", async () => {
    const text = fileLines(100) + '\n\n[Showing lines 1-100 of 500. Use offset=101 to continue.]'
    const out = textOf(await toolResult('read', text, { input: { path: 'big.txt' } }))
    expect(out).not.toContain('Use offset=101')
    expect(out.split('\n').at(-2)).toMatch(/^line 80 /)
    expect(out).toMatch(/Showing lines 1-80\. To read on, call read with offset=81 and limit=80\.\]$/)
  })

  it('cuts a single read line longer than the cap and points past it', async () => {
    const out = textOf(await toolResult('read', 'y'.repeat(20_000) + '\nnext', { input: { offset: 7 } }))
    expect(out.startsWith('y'.repeat(OUTPUT_CAP) + '\n')).toBe(true)
    expect(out).toMatch(/Line 7 alone is longer than that\. To read on, call read with offset=8\.\]$/)
  })

  it('keeps the last 8,000 characters of bash output and names the full-output file', async () => {
    const text = 'a'.repeat(30_000) + 'b'.repeat(20_000)
    const details = { fullOutputPath: 'C:\\Temp\\pi-bash-1.log', truncation: { truncated: true } }
    const out = textOf(await toolResult('bash', text, { details }))
    const [hint, kept] = [out.slice(0, out.indexOf('\n')), out.slice(out.indexOf('\n') + 1)]
    expect(kept).toBe(text.slice(-OUTPUT_CAP))
    expect(hint).toBe(
      '[opm-context: cut 42,000 of 50,000 characters. Showing the end. The full output is in C:\\Temp\\pi-bash-1.log; read it with read (offset and limit) or search it with grep.]'
    )
  })

  it('without a full-output file, bash says to pipe through head, tail or findstr (grep on macOS)', async () => {
    const out = textOf(await toolResult('bash', 'z'.repeat(12_000)))
    const advice = process.platform === 'darwin' ? /piped through head, tail or grep\.\]$/ : /piped through head, tail or findstr\.\]$/
    expect(out.split('\n')[0]).toMatch(/run the command again piped through /)
    expect(out.split('\n')[0]).toMatch(advice)
    expect(out.split('\n')[1]).toBe('z'.repeat(OUTPUT_CAP))
  })

  it('caps powershell like bash, with PowerShell pipes when there is no full-output file', async () => {
    const text = 'p'.repeat(5_000) + 'q'.repeat(OUTPUT_CAP)
    const out = textOf(await toolResult('powershell', text))
    expect(out.split('\n')[1]).toBe('q'.repeat(OUTPUT_CAP))
    expect(out.split('\n')[0]).toMatch(/piped through Select-Object -First, Select-Object -Last or Select-String\.\]$/)
    const saved = textOf(await toolResult('powershell', text, { details: { fullOutputPath: 'C:\\Temp\\ps.log' } }))
    expect(saved.split('\n')[0]).toMatch(/The full output is in C:\\Temp\\ps\.log;/)
  })

  it('keeps the start of grep, find and ls output with a hint to narrow it', async () => {
    const text = Array.from({ length: 2000 }, (_, i) => `src/file-${i}.ts:1: match`).join('\n')
    const hints: Record<string, RegExp> = {
      grep: /To see more, search a smaller path, add a glob, or use a more specific pattern\.\]$/,
      find: /To see more, search a smaller path or use a more specific pattern\.\]$/,
      ls: /To see more, list a subfolder\.\]$/
    }
    for (const [tool, hint] of Object.entries(hints)) {
      const out = textOf(await toolResult(tool, text))
      const kept = out.slice(0, out.lastIndexOf('\n'))
      expect(kept.length).toBeLessThanOrEqual(OUTPUT_CAP)
      expect(text.startsWith(kept + '\n')).toBe(true)
      expect(out.slice(out.lastIndexOf('\n') + 1)).toMatch(hint)
    }
  })

  it('keeps details and structuredContent intact', async () => {
    const details = { fullOutputPath: 'C:\\Temp\\out.log' }
    const structuredContent = { output: 'x', truncated: true, exit_code: 0, wall_time_seconds: 1 }
    const r = await toolResult('bash', 'q'.repeat(9_000), { details, structuredContent })
    expect(r).not.toHaveProperty('details')
    expect(r?.structuredContent).toEqual(structuredContent)
    const plain = await toolResult('read', 'q\n'.repeat(9_000))
    expect(plain).not.toHaveProperty('details')
    expect(plain).not.toHaveProperty('structuredContent')
  })

  it('leaves results under the cap, images, errors and other tools unchanged', async () => {
    const big = 'w'.repeat(50_000)
    expect(await toolResult('read', 'w'.repeat(OUTPUT_CAP))).toBeUndefined()
    expect(await toolResult('bash', 'short')).toBeUndefined()
    const image: Part[] = [
      { type: 'text', text: big },
      { type: 'image', data: 'AAAA', mimeType: 'image/png' }
    ]
    expect(await toolResult('read', big, { content: image })).toBeUndefined()
    expect(await toolResult('bash', big, { isError: true })).toBeUndefined()
    for (const tool of ['web_fetch', 'web_search', 'subagent', 'edit', 'write', 'todo', 'constructor', 'toString']) {
      expect(await toolResult(tool, big)).toBeUndefined()
    }
  })
})

describe('early compaction', () => {
  interface Compact {
    customInstructions?: string
    onComplete?: (result: unknown) => void
    onError?: (error: Error) => void
  }

  interface Session {
    settle(share: number | null, aborted?: boolean): Promise<void>
    finish(error?: Error): void
    compact: Mock<(options?: Compact) => void>
    notify: Mock<(message: string, type?: string) => void>
  }

  /** A loaded extension and a fake ctx whose context use the test sets, as a share of a 32k window. */
  function session(settings: () => unknown = () => ({})): Session {
    const handlers = load(settings)
    let tokens: number | null = 0
    const compact = vi.fn<(options?: Compact) => void>()
    const notify = vi.fn<(message: string, type?: string) => void>()
    const ctx = {
      getContextUsage: () => ({ tokens, contextWindow: 32_000, percent: tokens === null ? null : (tokens / 32_000) * 100 }),
      compact,
      ui: { notify }
    }
    /** A run settles with context use at `share` of the window (null: unknown). */
    const settle = async (share: number | null, aborted = false): Promise<void> => {
      tokens = share === null ? null : Math.round(share * 32_000)
      await handlers.agent_settled({ type: 'agent_settled', aborted }, ctx)
    }
    /** Ends the latest compaction. */
    const finish = (error?: Error): void => {
      const options = compact.mock.lastCall![0]
      if (error) options?.onError?.(error)
      else options?.onComplete?.({})
    }
    return { settle, finish, compact, notify }
  }

  it("compacts once when usage crosses 70%, with Pi's own format", async () => {
    const s = session()
    await s.settle(0.5)
    await s.settle(COMPACT_AT)
    expect(s.compact).not.toHaveBeenCalled()
    await s.settle(0.71)
    expect(s.compact).toHaveBeenCalledTimes(1)
    expect(s.compact.mock.lastCall![0]?.customInstructions).toBeUndefined()
  })

  it('does not compact again while usage stays above, and does after it drops below and crosses again', async () => {
    const s = session()
    await s.settle(0.8)
    s.finish()
    await s.settle(null) // right after a compaction Pi doesn't know the usage yet
    await s.settle(0.75)
    await s.settle(0.9)
    expect(s.compact).toHaveBeenCalledTimes(1)
    await s.settle(0.3)
    await s.settle(0.72)
    expect(s.compact).toHaveBeenCalledTimes(2)
  })

  it('does not trigger while its compaction runs', async () => {
    const s = session()
    await s.settle(0.8)
    await s.settle(0.2) // would re-arm, but a compaction is still running
    await s.settle(0.8)
    expect(s.compact).toHaveBeenCalledTimes(1)
    s.finish()
    await s.settle(0.2)
    await s.settle(0.8)
    expect(s.compact).toHaveBeenCalledTimes(2)
  })

  it('does nothing when auto-compaction is off, and picks up the switch live', async () => {
    let enabled = false
    const s = session(() => ({ compaction: { enabled } }))
    await s.settle(0.9)
    expect(s.compact).not.toHaveBeenCalled()
    enabled = true
    await s.settle(0.9)
    expect(s.compact).toHaveBeenCalledTimes(1)
  })

  it('skips a run that was aborted', async () => {
    const s = session()
    await s.settle(0.9, true)
    expect(s.compact).not.toHaveBeenCalled()
    await s.settle(0.9)
    expect(s.compact).toHaveBeenCalledTimes(1)
  })

  it('notifies a compaction error', async () => {
    const s = session()
    await s.settle(0.9)
    s.finish(new Error('Nothing to compact (session too small)'))
    expect(s.notify).toHaveBeenCalledWith('Early compaction failed: Nothing to compact (session too small)', 'error')
    // A failure ends the running compaction; it waits for a new crossing like a success.
    await s.settle(0.9)
    expect(s.compact).toHaveBeenCalledTimes(1)
    await s.settle(0.1)
    await s.settle(0.9)
    expect(s.compact).toHaveBeenCalledTimes(2)
  })
})
