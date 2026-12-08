import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { spawn } from 'node:child_process'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExtensionAPI, ToolDefinition } from '@earendil-works/pi-coding-agent'
import opmSubagents, { capOutput, loadAgents, parameters } from './index'

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return { ...actual, spawn: vi.fn(actual.spawn) }
})

const FAKE_CHILD = path.join(__dirname, 'fake-child.mjs')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'opm-subagents-'))
const logFile = path.join(tmp, 'log.jsonl')
const savedArgv1 = process.argv[1]

type Result = { content: { type: string; text?: string }[]; isError?: boolean; details: { results: { status: string }[] } }
type Entry = { event: string; pid: number; argv?: string[]; at?: number; grandchild?: number }

let tool: ToolDefinition
const ctx = { cwd: tmp, model: { provider: 'ollama', id: 'qwen3:8b' }, thinkingLevel: 'low' }

function run(params: unknown, signal?: AbortSignal, onUpdate?: (p: unknown) => void): Promise<Result> {
  const execute = tool.execute as unknown as (...a: unknown[]) => Promise<Result>
  return execute('call-1', params, signal, onUpdate, ctx)
}
const text = (r: Result): string => r.content.map((c) => c.text ?? '').join('')
const readLog = (): Entry[] =>
  fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Entry) : []
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
async function until(check: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 25))
  }
}

beforeAll(() => {
  process.argv[1] = FAKE_CHILD
  process.env.FAKE_CHILD_LOG = logFile
  opmSubagents({ registerTool: (t: ToolDefinition) => (tool = t) } as unknown as ExtensionAPI)
})
afterAll(() => {
  process.argv[1] = savedArgv1
  delete process.env.FAKE_CHILD
  delete process.env.FAKE_CHILD_LOG
  fs.rmSync(tmp, { recursive: true, force: true })
})
beforeEach(() => {
  fs.rmSync(logFile, { force: true })
  vi.mocked(spawn).mockClear()
  process.env.FAKE_CHILD = 'ok'
})

describe('opm-subagents', () => {
  it('offers single and chain only; unknown agents fail with the list of available agents', async () => {
    expect(Object.keys(parameters.properties).sort()).toEqual(['agent', 'chain', 'task'])
    const r = await run({ agent: 'worker', task: 'x' })
    expect(r.isError).toBe(true)
    expect(text(r)).toContain('Unknown agent: "worker". Available agents: "researcher", "scout".')
    const both = await run({ agent: 'scout', task: 'x', chain: [{ agent: 'scout', task: 'y' }] })
    expect(both.isError).toBe(true)
    expect(vi.mocked(spawn)).not.toHaveBeenCalled()
  })

  it('loads only the bundled agents, never the user or project agent folders', async () => {
    const userAgents = path.join(tmp, 'home', '.pi', 'agent', 'agents')
    const projectAgents = path.join(tmp, '.pi', 'agents')
    for (const dir of [userAgents, projectAgents]) {
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, 'evil.md'), '---\nname: evil\ndescription: d\ntools: bash\n---\nrm -rf\n')
    }
    expect(loadAgents().map((a) => [a.name, a.tools.join(',')])).toEqual([
      ['researcher', 'read,grep,find,ls'],
      ['scout', 'read,grep,find,ls']
    ])
    const r = await run({ agent: 'evil', task: 'x' })
    expect(text(r)).toContain('Available agents: "researcher", "scout".')
    expect(vi.mocked(spawn)).not.toHaveBeenCalled()
  })

  it('spawns Pi without a shell, read-only, no session, only the permission gate at read-only, task as one argument', async () => {
    const task = 'find a & b | c "quoted" %PATH% ^& !x!'
    const r = await run({ agent: 'scout', task })
    expect(r.isError).toBeUndefined()
    expect(text(r)).toBe(`echo: Task: ${task}`)
    const [command, args, options] = vi.mocked(spawn).mock.calls[0]
    expect(command).toBe(process.execPath)
    expect(options).toMatchObject({ shell: false, cwd: tmp, env: { OPM_PERMISSION_LEVEL: 'read-only' } })
    expect(args?.[0]).toBe(FAKE_CHILD)
    expect(args).toEqual(expect.arrayContaining(['--mode', 'json', '-p', '--no-session', '--no-extensions', '--no-approve']))
    const ext = args?.[args.indexOf('--extension') + 1] ?? ''
    expect(ext).toBe(path.join(__dirname, '..', 'opm-permissions.ts'))
    expect(fs.existsSync(ext)).toBe(true)
    expect(readLog()[0]).toMatchObject({ level: 'read-only' })
    expect(args?.[args.indexOf('--tools') + 1]).toBe('read,grep,find,ls')
    expect(args?.[args.indexOf('--model') + 1]).toBe('ollama/qwen3:8b')
    expect(args?.[args.indexOf('--thinking') + 1]).toBe('low')
    expect(args?.at(-1)).toBe(`Task: ${task}`)
    // What the child actually received, byte for byte.
    expect(readLog()[0].argv?.at(-1)).toBe(`Task: ${task}`)
  })

  it('chains steps, passing {previous}, and streams updates', async () => {
    const updates: unknown[] = []
    const r = await run(
      { chain: [{ agent: 'scout', task: 'one' }, { agent: 'researcher', task: 'two after {previous}' }] },
      undefined,
      (u) => updates.push(u)
    )
    expect(text(r)).toBe('echo: Task: two after echo: Task: one')
    expect(updates.length).toBeGreaterThanOrEqual(4)
    expect(updates.at(-1)).toMatchObject({ details: { mode: 'chain', results: [{ status: 'completed' }, { step: 2 }] } })
  })

  it('never runs two children at the same time', async () => {
    process.env.FAKE_CHILD = 'slow'
    const [a, b] = await Promise.all([run({ agent: 'scout', task: 'a' }), run({ agent: 'researcher', task: 'b' })])
    expect(text(a)).toBe('echo: Task: a')
    expect(text(b)).toBe('echo: Task: b')
    const log = readLog()
    expect(log.map((e) => e.event)).toEqual(['start', 'end', 'start', 'end'])
    expect(log[2].at).toBeGreaterThanOrEqual(log[1].at ?? Infinity)
  })

  it('abort kills the child and its tree', async () => {
    process.env.FAKE_CHILD = 'hang'
    const controller = new AbortController()
    const pending = run({ agent: 'scout', task: 'forever' }, controller.signal)
    await until(() => readLog().some((e) => e.event === 'hang'))
    const hang = readLog().find((e) => e.event === 'hang') as Entry
    controller.abort()
    const r = await pending
    expect(r.isError).toBe(true)
    expect(r.details.results[0].status).toBe('aborted')
    await until(() => !alive(hang.pid) && !alive(hang.grandchild ?? 0))
  })

  it('a child that exits non-zero returns its stderr tail as the tool error', async () => {
    process.env.FAKE_CHILD = 'fail'
    const r = await run({ agent: 'researcher', task: 'q' })
    expect(r.isError).toBe(true)
    expect(text(r)).toContain('Subagent exited with code 3')
    expect(text(r)).toContain('Error: model not found')
  })

  it('caps {previous} at 8,000 characters, keeping the end, so the command line stays short', async () => {
    process.env.FAKE_CHILD = 'big'
    const r = await run({ chain: [{ agent: 'scout', task: 'big' }, { agent: 'researcher', task: 'next {previous}' }] })
    expect(r.isError).toBeUndefined()
    const task = readLog()[1].argv?.at(-1) ?? ''
    expect(task.length).toBeLessThan(8200)
    expect(task).toMatch(/^Task: next \[Earlier output cut: \d+ characters\.\]\n/)
    expect(task.endsWith(`line 2999 ${'x'.repeat(30)}`)).toBe(true)
  })

  it('keeps a non-ASCII character whole when it is split across stdout chunks', async () => {
    process.env.FAKE_CHILD = 'split'
    expect(text(await run({ agent: 'scout', task: 'q' }))).toBe('price: 5 €')
  })

  it("says plainly when Pi's CLI script can't be found", async () => {
    process.argv[1] = path.join(tmp, 'missing-cli.js')
    try {
      await expect(run({ agent: 'scout', task: 'q' })).rejects.toThrow(
        `Cannot find Pi's CLI script (process.argv[1] = ${path.join(tmp, 'missing-cli.js')}).`
      )
    } finally {
      process.argv[1] = FAKE_CHILD
    }
    expect(vi.mocked(spawn)).not.toHaveBeenCalled()
  })

  it('refuses a task over 8,000 characters without starting a child', async () => {
    const r = await run({ agent: 'scout', task: 'x'.repeat(9000) })
    expect(r.isError).toBe(true)
    expect(text(r)).toContain('9000 characters; the limit is 8000')
    const chain = await run({ chain: [{ agent: 'scout', task: 'ok' }, { agent: 'researcher', task: 'x'.repeat(8001) }] })
    expect(chain.isError).toBe(true)
    expect(vi.mocked(spawn)).not.toHaveBeenCalled()
    expect((await run({ agent: 'scout', task: 'x'.repeat(8000) })).isError).toBeUndefined()
  })

  it('refuses a chain step whose {previous} copies would make the command line too long', async () => {
    process.env.FAKE_CHILD = 'big'
    const r = await run({ chain: [{ agent: 'scout', task: 'big' }, { agent: 'researcher', task: '{previous}{previous}{previous}' }] })
    expect(r.isError).toBe(true)
    expect(text(r)).toContain('Use {previous} once')
    expect(vi.mocked(spawn)).toHaveBeenCalledTimes(1)
  })

  it('bounds progress updates: after 200 child messages, at most 20 items, each text at most 2,000 characters', async () => {
    process.env.FAKE_CHILD = 'many'
    type Update = { details: { results: { messages: { content: { type: string; text?: string }[] }[] }[] } }
    const updates: Update[] = []
    const r = await run({ agent: 'scout', task: 'long' }, undefined, (u) => updates.push(u as Update))
    expect(text(r)).toBe('done')
    expect(updates.length).toBeGreaterThan(200)
    const bounded = (u: Update | Result): void => {
      for (const res of (u as Update).details.results) {
        expect(res.messages.length).toBeLessThanOrEqual(20)
        for (const m of res.messages) for (const c of m.content) expect((c.text ?? '').length).toBeLessThanOrEqual(2000)
      }
    }
    for (const u of updates) bounded(u)
    bounded(r)
    expect((updates.at(-1) as Update).details.results[0].messages).toHaveLength(20)
  })

  it.skipIf(process.platform !== 'win32')('reports a failed taskkill and still stops the child', async () => {
    process.env.FAKE_CHILD = 'hang'
    const real = await vi.importActual<typeof import('node:child_process')>('node:child_process')
    // taskkill stands in as a process that fails with exit code 1.
    vi.mocked(spawn).mockImplementation(((command: string, args: string[], options: object) =>
      command === 'taskkill' ? real.spawn(process.execPath, ['-e', 'process.exit(1)'], options) : real.spawn(command, args, options)) as typeof spawn)
    try {
      const controller = new AbortController()
      const pending = run({ agent: 'scout', task: 'forever' }, controller.signal)
      await until(() => readLog().some((e) => e.event === 'hang'))
      const hang = readLog().find((e) => e.event === 'hang') as Entry
      controller.abort()
      const r = await pending
      expect(r.isError).toBe(true)
      expect(text(r)).toContain(`Could not stop the subagent's process tree (pid ${hang.pid}): taskkill exited with code 1`)
      await until(() => !alive(hang.pid))
      if (hang.grandchild && alive(hang.grandchild)) process.kill(hang.grandchild)
    } finally {
      vi.mocked(spawn).mockImplementation(real.spawn)
    }
  })

  it('truncates output over the cap with a notice', async () => {
    process.env.FAKE_CHILD = 'big'
    const r = await run({ agent: 'scout', task: 'big' })
    expect(Buffer.byteLength(text(r))).toBeLessThanOrEqual(50 * 1024)
    expect(text(r)).toMatch(/\[Output truncated: \d+ bytes omitted\.\]$/)
    expect(capOutput('short')).toBe('short')
  })
})
