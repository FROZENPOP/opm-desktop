import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { afterAll, describe, expect, it, vi, type Mock } from 'vitest'
import type { ExtensionAPI, ToolCallEvent, ToolCallEventResult } from '@earendil-works/pi-coding-agent'
import opmPermissions, { ALLOW_ONCE, DENY, allowForSession, isInside, resolveToolPath } from './opm-permissions'

const root = mkdtempSync(join(tmpdir(), 'opm-perm-'))
const cwd = join(root, 'project')
const outside = join(root, 'outside')
mkdirSync(join(cwd, 'sub'), { recursive: true })
mkdirSync(outside)
// A real .git folder, and a worktree's .git gitdir file.
mkdirSync(join(cwd, '.git', 'hooks'), { recursive: true })
mkdirSync(join(cwd, 'wt'))
writeFileSync(join(cwd, 'wt', '.git'), 'gitdir: ../.git/worktrees/wt')
// Junctions need no admin rights on Windows; elsewhere they are plain directory symlinks.
symlinkSync(outside, join(cwd, 'escape'), 'junction')
symlinkSync(cwd, join(outside, 'back-in'), 'junction')
afterAll(() => rmSync(root, { recursive: true, force: true }))

type Handler = (event: ToolCallEvent, ctx: unknown) => Promise<ToolCallEventResult | undefined>
type CommandHandler = (args: string, ctx: unknown) => Promise<void>
type Select = (title: string, options: string[]) => Promise<string | undefined>
interface Ext {
  call(toolName: string, input?: Record<string, unknown>): Promise<ToolCallEventResult | undefined>
  setLevel(args: string): Promise<void>
  ui: { select: Mock<Select>; notify: Mock<(message: string, type?: string) => void> }
  transcript: Record<string, Mock>
}

function load(select: Select = async () => DENY): Ext {
  let toolCall: Handler | undefined
  let command: CommandHandler | undefined
  const transcript = { sendMessage: vi.fn(), sendUserMessage: vi.fn(), appendEntry: vi.fn() }
  const pi = {
    ...transcript,
    on: (name: string, h: Handler) => {
      if (name === 'tool_call') toolCall = h
    },
    registerCommand: (name: string, o: { handler: CommandHandler }) => {
      if (name === 'opm-permissions') command = o.handler
    }
  }
  opmPermissions(pi as unknown as ExtensionAPI)
  const ui = { select: vi.fn(select), notify: vi.fn<(message: string, type?: string) => void>() }
  const ctx = { cwd, ui, hasUI: true }
  const call = (toolName: string, input: Record<string, unknown> = {}): Promise<ToolCallEventResult | undefined> =>
    toolCall!({ type: 'tool_call', toolCallId: 't', toolName, input } as ToolCallEvent, ctx)
  const setLevel = (args: string): Promise<void> => command!(args, ctx)
  return { call, setLevel, ui, transcript }
}

/** run / ask / block, observed from the outside: ask shows a select (answered Deny here). */
async function outcome(level: string, tool: string, input: Record<string, unknown> = {}): Promise<string> {
  const ext = load()
  await ext.setLevel(level)
  const r = await ext.call(tool, input)
  if (ext.ui.select.mock.calls.length) return 'ask'
  return r?.block ? 'block' : 'run'
}

const IN = { path: 'sub/a.ts', content: '' }
const OUT = { path: join(outside, 'a.ts'), content: '' }

describe('opm-permissions levels', () => {
  const table: [string, string, Record<string, unknown>, Record<string, string>][] = [
    ['read', 'read', { path: '../x' }, { 'read-only': 'run', ask: 'run', 'auto-edit': 'run', full: 'run' }],
    ['grep', 'grep', { pattern: 'x' }, { 'read-only': 'run', ask: 'run', 'auto-edit': 'run', full: 'run' }],
    ['find', 'find', { pattern: 'x' }, { 'read-only': 'run', ask: 'run', 'auto-edit': 'run', full: 'run' }],
    ['ls', 'ls', {}, { 'read-only': 'run', ask: 'run', 'auto-edit': 'run', full: 'run' }],
    ['subagent', 'subagent', { agent: 'scout', task: 'x' }, { 'read-only': 'run', ask: 'run', 'auto-edit': 'run', full: 'run' }],
    ['web_search', 'web_search', { query: 'x' }, { 'read-only': 'ask', ask: 'ask', 'auto-edit': 'ask', full: 'run' }],
    ['web_fetch', 'web_fetch', { url: 'https://x' }, { 'read-only': 'ask', ask: 'ask', 'auto-edit': 'ask', full: 'run' }],
    ['edit inside', 'edit', IN, { 'read-only': 'block', ask: 'ask', 'auto-edit': 'run', full: 'run' }],
    ['write inside', 'write', IN, { 'read-only': 'block', ask: 'ask', 'auto-edit': 'run', full: 'run' }],
    ['edit outside', 'edit', OUT, { 'read-only': 'block', ask: 'ask', 'auto-edit': 'ask', full: 'run' }],
    ['write outside', 'write', OUT, { 'read-only': 'block', ask: 'ask', 'auto-edit': 'ask', full: 'run' }],
    ['bash', 'bash', { command: 'ls' }, { 'read-only': 'block', ask: 'ask', 'auto-edit': 'ask', full: 'run' }],
    ['powershell', 'powershell', { command: 'dir' }, { 'read-only': 'block', ask: 'ask', 'auto-edit': 'ask', full: 'run' }],
    ['custom tool', 'my_tool', {}, { 'read-only': 'block', ask: 'ask', 'auto-edit': 'ask', full: 'run' }]
  ]
  for (const [name, tool, input, want] of table) {
    for (const [level, expected] of Object.entries(want)) {
      it(`${level}: ${name} -> ${expected}`, async () => {
        expect(await outcome(level, tool, input)).toBe(expected)
      })
    }
  }

  it('blocks with a reason the model can read at read-only', async () => {
    const ext = load()
    await ext.setLevel('read-only')
    expect(await ext.call('bash', { command: 'ls' })).toEqual({ block: true, reason: expect.stringMatching(/bash.*read-only/) })
  })
})

describe('inside cwd is decided on real paths', () => {
  const inside = (p: string): boolean => isInside(cwd, resolveToolPath(p, cwd))
  it('resolves relative paths and traversal', () => {
    expect(inside('a.ts')).toBe(true)
    expect(inside('sub/../a.ts')).toBe(true)
    expect(inside('sub/../../outside/a.ts')).toBe(false)
    expect(inside('..')).toBe(false)
    expect(inside('..foo')).toBe(true) // a name starting with two dots is still inside
    expect(inside(join(cwd, 'new-dir', 'x.ts'))).toBe(true)
  })
  it('treats another drive or root as outside', () => {
    const other = process.platform === 'win32' ? `${parse(cwd).root[0] === 'Z' ? 'Y' : 'Z'}:\\x\\a.ts` : '/elsewhere/a.ts'
    expect(inside(other)).toBe(false)
  })
  it('follows junctions in both directions, including for files that do not exist yet', () => {
    expect(inside('escape/new.ts')).toBe(false)
    expect(inside(join(outside, 'back-in', 'new.ts'))).toBe(true)
    expect(isInside(join(outside, 'back-in'), join(cwd, 'sub', 'a.ts'))).toBe(true)
  })
  it('applies to auto-edit: a write through a junction out of cwd asks', async () => {
    expect(await outcome('auto-edit', 'write', { path: 'escape/new.ts', content: '' })).toBe('ask')
  })
  if (process.platform === 'win32') {
    it('reads Git Bash drive paths and ignores case', () => {
      const drive = parse(cwd).root[0].toLowerCase()
      expect(inside(`/${drive}/${cwd.slice(3).replaceAll('\\', '/')}/a.ts`)).toBe(true)
      expect(inside(cwd.toUpperCase() + '\\a.ts')).toBe(true)
    })
  }
})

describe('.git paths count as outside cwd', () => {
  const git = ['.git/config', '.GIT/hooks/pre-commit', '.Git/new-dir/x', 'sub/.git/config', 'src/../.git/config', 'wt/.git']
  if (process.platform === 'win32') git.push('.git./config', '.git /config', '.git::$INDEX_ALLOCATION/config')
  for (const tool of ['edit', 'write']) {
    for (const path of git) {
      it(`auto-edit: ${tool} ${path} asks`, async () => {
        expect(await outcome('auto-edit', tool, { path, content: '' })).toBe('ask')
      })
    }
    for (const path of ['.github/workflows/x.yml', 'notes.git.md', 'my.git.txt', '.gitignore']) {
      it(`auto-edit: ${tool} ${path} runs`, async () => {
        expect(await outcome('auto-edit', tool, { path, content: '' })).toBe('run')
      })
    }
    it(`read-only blocks and full runs a ${tool} to .git/config`, async () => {
      expect(await outcome('read-only', tool, { path: '.git/config', content: '' })).toBe('block')
      expect(await outcome('full', tool, { path: '.git/config', content: '' })).toBe('run')
    })
  }
})

describe('approval', () => {
  it('shows the tool and a short argument summary', async () => {
    const ext = load()
    await ext.call('bash', { command: 'x'.repeat(300) })
    const [title, options] = ext.ui.select.mock.calls[0]
    expect(title).toBe(`Allow bash: ${'x'.repeat(200)}…`)
    expect(options).toEqual([ALLOW_ONCE, allowForSession('bash'), DENY])
    await ext.call('write', { path: 'sub/a.ts', content: '' })
    expect(ext.ui.select.mock.calls[1][0]).toBe(`Allow write: ${join(cwd, 'sub', 'a.ts')}`)
    await ext.call('web_fetch', { url: 'https://example.com/a' })
    expect(ext.ui.select.mock.calls[2][0]).toBe('Allow web_fetch: https://example.com/a')
  })

  it('"Allow once" runs that call only', async () => {
    const ext = load(async () => ALLOW_ONCE)
    expect(await ext.call('bash', { command: 'ls' })).toBeUndefined()
    expect(await ext.call('bash', { command: 'ls' })).toBeUndefined()
    expect(ext.ui.select).toHaveBeenCalledTimes(2)
  })

  it('"Allow <tool> for this session" stops asking for that tool only', async () => {
    const ext = load(async (_t, options) => options[1])
    expect(await ext.call('bash', { command: 'ls' })).toBeUndefined()
    expect(await ext.call('bash', { command: 'rm x' })).toBeUndefined()
    expect(ext.ui.select).toHaveBeenCalledTimes(1)
    await ext.call('write', IN)
    expect(ext.ui.select).toHaveBeenCalledTimes(2)
  })

  it('"Allow edit for this session" never covers .git paths', async () => {
    const ext = load(async (_t, options) => options[1])
    await ext.setLevel('auto-edit')
    expect(await ext.call('edit', OUT)).toBeUndefined()
    expect(ext.ui.select).toHaveBeenCalledTimes(1)
    await ext.call('edit', { path: '.git/config' })
    expect(ext.ui.select).toHaveBeenCalledTimes(2)
    await ext.call('edit', { path: '.git/config' })
    expect(ext.ui.select).toHaveBeenCalledTimes(3)
    expect(await ext.call('edit', { path: join(outside, 'b.ts') })).toBeUndefined()
    expect(ext.ui.select).toHaveBeenCalledTimes(3)
  })

  it('Deny and cancel block with a reason the model can read', async () => {
    const denied = load(async () => DENY)
    expect(await denied.call('bash', { command: 'ls' })).toEqual({ block: true, reason: 'The user denied this bash call.' })
    const cancelled = load(async () => undefined)
    expect(await cancelled.call('edit', IN)).toEqual({ block: true, reason: 'The user denied this edit call.' })
  })
})

describe('/opm-permissions', () => {
  it('defaults to ask', async () => {
    const ext = load()
    await ext.call('bash', { command: 'ls' })
    expect(ext.ui.select).toHaveBeenCalledTimes(1)
  })

  it('a valid level changes it, and adds nothing to the transcript', async () => {
    const ext = load()
    await ext.setLevel('full')
    expect(await ext.call('bash', { command: 'ls' })).toBeUndefined()
    expect(ext.ui.select).not.toHaveBeenCalled()
    expect(ext.ui.notify).not.toHaveBeenCalled()
    for (const f of Object.values(ext.transcript)) expect(f).not.toHaveBeenCalled()
  })

  it('an invalid level notifies and keeps the old level', async () => {
    const ext = load()
    await ext.setLevel('full')
    await ext.setLevel('yolo')
    expect(ext.ui.notify).toHaveBeenCalledWith(expect.stringContaining('yolo'), 'error')
    expect(await ext.call('bash', { command: 'ls' })).toBeUndefined()
    expect(ext.ui.select).not.toHaveBeenCalled()
  })
})
