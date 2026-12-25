// Pi's `subagent` calls on the phone. The details come from the real extension (resources/pi-extensions/opm-subagents)
// with a stand-in for the helpers' Pi, so a change of their shape shows here.
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExtensionAPI, ToolDefinition } from '@earendil-works/pi-coding-agent'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import opmSubagents, { MAX_PARALLEL } from '../../../resources/pi-extensions/opm-subagents'
import type { RemoteItem, RemoteOp, RemoteSubagentDetail } from '../../shared/remote'
import { ModelRegistry } from './ids'
import { applyOps, Projection } from './projection'
import { withoutPaths } from './errors'
import { plainLine } from './subagents'

// Each helper does what its task's first word says; "after N" waits N ms first.
const CHILD = `
const task = process.argv.at(-1).replace(/^Task: /, '')
const usage = { input: 3000, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 3005, cost: { total: 0 } }
const say = (content, stopReason = 'stop') => process.stdout.write(JSON.stringify({ type: 'message_end', message: { role: 'assistant', content, usage, model: 'fake', stopReason } }) + '\\n')
const call = (name, args) => {
  say([{ type: 'toolCall', id: 'x', name, arguments: args }], 'toolUse')
  process.stdout.write(JSON.stringify({ type: 'message_end', message: { role: 'toolResult', toolCallId: 'x', toolName: name, content: [{ type: 'text', text: 'y'.repeat(5000) }] } }) + '\\n')
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const after = /after (\\d+)/.exec(task)
if (after) await sleep(Number(after[1]))
switch (task.split(/\\s/)[0]) {
  case 'fail': process.stderr.write('no model\\n'); process.exit(3); break
  case 'error': say([], 'error'); break
  case 'hang': call('read', { path: 'src/cache.test.ts' }); setInterval(() => {}, 1000); break
  case 'many': for (let i = 0; i < 30; i++) call('grep', { pattern: 'p' + i, path: 'src' }); say([{ type: 'text', text: 'done' }]); break
  case 'long': say([{ type: 'text', text: '# Files\\n\\n**src/import.ts** (lines 10-62): ' + task.split(/\\s/)[1] + ' ' + 'z'.repeat(5000) + ' the end' }]); break
  default: call('read', { path: process.cwd() + '/src/hash.ts' }); say([{ type: 'text', text: '## Files\\n\\n- **src/hash.ts** (lines 1-5): \`hash\` of a file' }])
}
`
let dir: string
let tool: ToolDefinition
const argv1 = process.argv[1]
beforeAll(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'opm-remote-sub-')))
  writeFileSync(join(dir, 'child.mjs'), CHILD)
  process.argv[1] = join(dir, 'child.mjs')
  opmSubagents({ registerTool: (t: ToolDefinition) => (tool = t) } as unknown as ExtensionAPI)
})
afterAll(() => {
  process.argv[1] = argv1
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

const models = new ModelRegistry()
const fresh = (messages: unknown[] = []): Projection =>
  new Projection({ cwd: dir, home: '/home', messages, state: {}, modelOf: (m) => models.remote(m), newId: (p) => `${p}1` })

/** A path as this system writes it: the app shows backslashes on Windows. */
const own = (path: string): string => (process.platform === 'win32' ? path.replaceAll('/', '\\') : path)

type ToolItem = Extract<RemoteItem, { kind: 'tool' }>
type Group = NonNullable<ToolItem['subagents']>
const itemOf = (p: Projection): ToolItem => p.items().find((i): i is ToolItem => i.kind === 'tool')!
const states = (g: Group | undefined): string[] | undefined => g?.list.map((s) => s.state)

interface Run {
  p: Projection
  /** The group after every event. */
  groups: (Group | undefined)[]
  activity: (string | undefined)[]
  /** The largest update sent, in bytes, and how many there were for how many of Pi's. */
  largest: number
  updates: number
  events: number
  resumed: Projection
}
/** One call through the extension and the projection, as Pi reports it, checked against the phone's copy each time. */
async function run(args: Record<string, unknown>, stopAt?: (g: Group | undefined) => boolean): Promise<Run> {
  const p = fresh()
  const r: Run = { p, groups: [], activity: [], largest: 0, updates: 0, events: 0, resumed: p }
  let phone: RemoteItem[] = []
  const stop = new AbortController()
  const feed = (e: object): void => {
    const ops: RemoteOp[] = p.apply(e, 1000)
    phone = applyOps(phone, [], ops).items
    expect(phone).toEqual(p.items())
    r.events++
    if (ops.length) r.updates++
    r.largest = Math.max(r.largest, Buffer.byteLength(JSON.stringify(ops)))
    const group = itemOf(p)?.subagents
    r.groups.push(group)
    r.activity.push(p.summary().activity)
    if (stopAt?.(group)) stop.abort()
  }
  const call = { toolCallId: 'c', toolName: 'subagent', args }
  const message = { role: 'assistant', content: [{ type: 'toolCall', id: 'c', name: 'subagent', arguments: args }], stopReason: 'toolUse', timestamp: 1 }
  feed({ type: 'agent_start' })
  feed({ type: 'message_end', message })
  feed({ type: 'tool_execution_start', ...call })
  const execute = tool.execute as unknown as (...a: unknown[]) => Promise<{ content: unknown; details: unknown; isError?: boolean }>
  const result = await execute('c', args, stop.signal, (partialResult: unknown) => feed({ type: 'tool_execution_update', ...call, partialResult: structuredClone(partialResult) }), { cwd: dir, model: { provider: 'ollama', id: 'qwen3:8b' } })
  feed({ type: 'tool_execution_end', ...call, result, isError: result.isError === true, durationMs: 100 })
  r.resumed = fresh([message, { role: 'toolResult', toolCallId: 'c', toolName: 'subagent', content: result.content, details: result.details, isError: result.isError === true }])
  // A session read from its file shows the same.
  expect(itemOf(r.resumed).subagents).toEqual(itemOf(p).subagents)
  return r
}
const detail = (p: Projection, i: number): RemoteSubagentDetail | undefined => p.subagent(itemOf(p).id, i)
const seen = <T>(list: T[]): T[] => list.filter((v, i) => i === 0 || JSON.stringify(v) !== JSON.stringify(list[i - 1]))

describe('live, and from a session opened again', () => {
  it('one helper: starting, its last tool, then the first line of its answer', async () => {
    const r = await run({ agent: 'scout', task: 'Check how duplicates are detected.\nAll of them.' })
    const row = { kind: 'scout', task: 'Check how duplicates are detected.' }
    expect(seen(r.groups)).toEqual([
      undefined, // the call isn't there yet
      { mode: 'single', list: [{ ...row, state: 'running' }] },
      { mode: 'single', list: [{ ...row, state: 'running', line: own('Read src/hash.ts') }] },
      { mode: 'single', list: [{ ...row, state: 'done', line: 'src/hash.ts (lines 1-5): hash of a file' }] }
    ])
    expect(seen(r.activity)).toEqual([undefined, 'subagent: Check how duplicates are detected.', undefined])
    const whole = { kind: 'scout', task: 'Check how duplicates are detected.\nAll of them.', state: 'done', steps: [{ name: 'read', title: own('src/hash.ts') }], result: '## Files\n\n- **src/hash.ts** (lines 1-5): `hash` of a file', turns: 2, tokens: 6000, model: 'qwen3:8b' }
    expect([detail(r.p, 0), detail(r.resumed, 0)]).toEqual([whole, whole])
    expect(itemOf(r.p)).toMatchObject({ state: 'done', seconds: 0.1, startedAt: 1000 })
  })

  it('a row lists every step from the start, and the later ones wait their turn', async () => {
    const r = await run({ chain: [{ agent: 'scout', task: 'look' }, { agent: 'researcher', task: 'read about {previous}' }, { agent: 'scout', task: 'find' }] })
    expect(seen(r.groups.map(states))).toEqual([
      undefined,
      ['running', 'waiting', 'waiting'],
      ['done', 'running', 'waiting'],
      ['done', 'done', 'running'],
      ['done', 'done', 'done']
    ])
    expect(r.groups.at(-1)).toMatchObject({ mode: 'chain', list: [{ kind: 'scout', task: 'look' }, { kind: 'researcher', task: 'read about {previous}' }, { kind: 'scout', task: 'find' }] })
    expect(seen(r.activity)).toEqual([undefined, 'subagent 1 of 3', 'subagent 2 of 3', 'subagent 3 of 3', undefined])
    // What the second one was really asked.
    expect(detail(r.p, 1)?.task).toMatch(/^read about ## Files\n/)
  })

  it('a step that waits shows its whole task', async () => {
    const p = fresh([])
    p.apply({ type: 'tool_execution_start', toolCallId: 'c', toolName: 'subagent', args: { chain: [{ agent: 'scout', task: 'a' }, { agent: 'scout', task: 'b\nmore' }] } }, 1)
    expect(detail(p, 1)).toEqual({ kind: 'scout', task: 'b\nmore', state: 'waiting', steps: [] })
  })

  it('a step that fails ends the row: the rest did not run', async () => {
    const r = await run({ chain: [{ agent: 'scout', task: 'look' }, { agent: 'scout', task: 'fail' }, { agent: 'scout', task: 'find' }] })
    expect(itemOf(r.p)).toMatchObject({ state: 'error', subagents: { list: [{ state: 'done' }, { state: 'failed', line: 'It ended unexpectedly' }, { task: 'find', state: 'notRun' }] } })
    expect(itemOf(r.p).stopped).toBeUndefined()
    expect(detail(r.p, 1)).toEqual({ kind: 'scout', task: 'fail', state: 'failed', steps: [], reason: 'Subagent exited with code 3\n\nno model', model: 'qwen3:8b' })
    expect(detail(r.p, 2)).toEqual({ kind: 'scout', task: 'find', state: 'notRun', steps: [] })
  })

  it('four at once, one of which fails: the others count, and the call is no failure', async () => {
    const r = await run({ tasks: [{ agent: 'scout', task: 'fail after 250' }, { agent: 'scout', task: 'look after 450' }, { agent: 'researcher', task: 'look after 650' }, { agent: 'scout', task: 'look after 850' }] })
    expect(r.groups[2]).toMatchObject({ mode: 'parallel', list: [{ state: 'running' }, { state: 'running' }, { state: 'running' }, { state: 'running' }] })
    expect(itemOf(r.p)).toMatchObject({ state: 'done', subagents: { list: [{ state: 'failed', line: 'It ended unexpectedly' }, { state: 'done' }, { kind: 'researcher', state: 'done' }, { state: 'done' }] } })
    expect(r.activity[2]).toBe('4 subagents')
  })

  it('stopped: the helpers under way are stopped, with their last tool; one that finished keeps its answer', async () => {
    const r = await run({ tasks: [{ agent: 'scout', task: 'look' }, { agent: 'scout', task: 'hang after 300' }] }, (g) => g?.list[1].line !== undefined)
    expect(itemOf(r.p)).toMatchObject({ state: 'error', stopped: true, subagents: { list: [{ state: 'done' }, { state: 'stopped', line: own('Read src/cache.test.ts') }] } })
    const chain = await run({ chain: [{ agent: 'scout', task: 'hang' }, { agent: 'scout', task: 'find' }] }, (g) => g?.list[0].line !== undefined)
    expect(itemOf(chain.p)).toMatchObject({ state: 'error', stopped: true, subagents: { list: [{ state: 'stopped' }, { state: 'notRun' }] } })
  }, 20_000)

  it('a long answer is whole, for one and for each of several; only the last steps are kept, and it says so', async () => {
    const one = await run({ agent: 'scout', task: 'long one' })
    expect(detail(one.p, 0)?.result).toMatch(/^# Files\n\n\*\*src\/import\.ts\*\* \(lines 10-62\): one z{5000} the end$/)
    expect(itemOf(one.p).subagents?.list[0].line).toMatch(/^src\/import\.ts \(lines 10-62\): one z+…$/)
    expect(itemOf(one.p).subagents?.list[0].line).toHaveLength(200)
    const two = await run({ tasks: [{ agent: 'scout', task: 'long first' }, { agent: 'scout', task: 'long second' }] })
    expect(detail(two.resumed, 0)?.result).toMatch(/: first z{5000} the end$/)
    expect(detail(two.resumed, 1)?.result).toMatch(/: second z{5000} the end$/)
    const many = await run({ agent: 'scout', task: 'many' })
    expect(detail(many.p, 0)).toMatchObject({ cut: true, steps: Array.from({ length: 9 }, (_, i) => ({ name: 'grep', title: `p${i + 21} in src` })), turns: 31 })
    expect(detail(one.p, 0)?.cut).toBeUndefined()
  })

  it(`${MAX_PARALLEL} helpers with 20 long messages each keep every update small`, async () => {
    const r = await run({ tasks: Array.from({ length: MAX_PARALLEL }, (_, i) => ({ agent: 'scout', task: `many ${i} ${'t'.repeat(3000)}` })) })
    const biggest = Math.max(...r.groups.map((g) => Buffer.byteLength(JSON.stringify(g ?? null))))
    // Pi's own update carries about 160 KB of details here.
    expect(biggest).toBeLessThan(2500)
    expect(r.largest).toBeLessThan(12_000) // the last one, with the tool's answer (at most 8,000 characters)
    expect(r.events).toBeGreaterThan(100)
  }, 20_000)
})

describe('what is not a call with helpers shows as an ordinary tool', () => {
  const ended = (args: unknown, result: unknown, isError = false): ToolItem => {
    const p = fresh()
    p.apply({ type: 'tool_execution_start', toolCallId: 'c', toolName: 'subagent', args }, 1)
    p.apply({ type: 'tool_execution_end', toolCallId: 'c', toolName: 'subagent', result, isError }, 2)
    expect(p.subagent(itemOf(p).id, 0)).toBeUndefined()
    return itemOf(p)
  }
  const one = { agent: 'scout', task: 'look' }
  const good = { agent: 'scout', task: 'look', status: 'completed', messages: [] }
  const text = (t: string): object => ({ content: [{ type: 'text', text: t }] })

  it('refused by the extension', async () => {
    const r = await run({ agent: 'worker', task: 'x' })
    expect(itemOf(r.p).subagents).toBeUndefined()
    expect(itemOf(r.p)).toMatchObject({ state: 'error', title: 'x', output: expect.stringContaining('Unknown agent: "worker"') })
  })

  it.each<[string, unknown, unknown]>([
    ['denied by the owner', one, undefined],
    ['both modes at once', { ...one, tasks: [one] }, undefined],
    ['no arguments', undefined, undefined],
    ['details of another mode', one, { mode: 'chain', results: [good] }],
    ['a mode this does not know', one, { mode: 'tree', results: [good] }],
    ['no list of results', one, { mode: 'single', results: 'none' }],
    ['more results than helpers', one, { mode: 'single', results: [good, good] }],
    ['a status this does not know', one, { mode: 'single', results: [{ ...good, status: 'paused' }] }],
    ['a result with no messages', one, { mode: 'single', results: [{ ...good, messages: undefined }] }],
    ['a hole among the results', { tasks: [one, one] }, { mode: 'parallel', results: [null, good] }],
    ['details that are no object', one, 'x'],
    ['empty details, before any helper began', one, {}]
  ])('%s', (_what, args, details) => {
    const item = ended(args, { ...text('its answer'), ...(details === undefined ? {} : { details }) }, true)
    expect(item).toMatchObject({ state: 'error', output: 'its answer' })
    expect(item.subagents).toBeUndefined()
  })

  it('while it runs too: its output streams as any tool’s', () => {
    const p = fresh()
    p.apply({ type: 'tool_execution_start', toolCallId: 'c', toolName: 'subagent', args: one }, 1)
    p.apply({ type: 'tool_execution_update', toolCallId: 'c', toolName: 'subagent', args: one, partialResult: { ...text('half'), details: { mode: 'odd' } } }, 2)
    expect(itemOf(p)).toMatchObject({ output: 'half', state: 'running' })
    expect(itemOf(p).subagents).toBeUndefined()
  })

  // Pi gives a tool that throws `details: {}`, whatever it said before.
  it.each([['{}', { details: {} }], ['none', {}]])('a tool that throws once its helpers began keeps their lines; details: %s', (_what, more) => {
    const p = fresh()
    p.apply({ type: 'tool_execution_start', toolCallId: 'c', toolName: 'subagent', args: { tasks: [one, one] } }, 1)
    p.apply({ type: 'tool_execution_update', toolCallId: 'c', toolName: 'subagent', partialResult: { content: [], details: { mode: 'parallel', results: [good, { ...good, status: 'running' }] } } }, 1)
    p.apply({ type: 'tool_execution_end', toolCallId: 'c', toolName: 'subagent', result: { ...text('no space left'), ...more }, isError: true }, 2)
    expect(itemOf(p)).toMatchObject({ state: 'error', output: 'no space left', subagents: { mode: 'parallel', list: [{ state: 'done' }, { state: 'stopped' }] } })
    expect(detailOf(p)).toMatchObject({ state: 'done' })
  })

  it('messages inside the details that are odd are passed over', () => {
    const p = fresh()
    p.apply({ type: 'tool_execution_start', toolCallId: 'c', toolName: 'subagent', args: one }, 1)
    p.apply({ type: 'tool_execution_end', toolCallId: 'c', toolName: 'subagent', result: { ...text('x'), details: { mode: 'single', results: [{ ...good, messages: [7, null, { role: 'assistant' }, { role: 'assistant', content: [3, { type: 'toolCall' }, { type: 'text', text: 5 }] }], usage: 'x', model: 4, stderr: 1 }] } } }, 2)
    expect(itemOf(p).subagents).toEqual({ mode: 'single', list: [{ kind: 'scout', task: 'look', state: 'done' }] })
    expect(detailOf(p)).toEqual({ kind: 'scout', task: 'look', state: 'done', steps: [], result: '' })
  })
  const detailOf = (p: Projection): unknown => p.subagent(itemOf(p).id, 0)
})

it('asks for a helper that is not there, or an item that is something else', () => {
  const p = fresh([{ role: 'user', content: 'hi' }])
  p.apply({ type: 'tool_execution_start', toolCallId: 'c', toolName: 'subagent', args: { agent: 'scout', task: 'look' } }, 1)
  const { id } = itemOf(p)
  expect(p.subagent(id, 0)).toMatchObject({ state: 'running' })
  expect([p.subagent(id, 1), p.subagent(id, -1), p.subagent('i-1', 0), p.subagent('nope', 0)]).toEqual([undefined, undefined, undefined, undefined])
})

it('Pi died while they worked: they are stopped, not failed', async () => {
  const p = fresh()
  p.apply({ type: 'agent_start' }, 1)
  p.apply({ type: 'tool_execution_start', toolCallId: 'c', toolName: 'subagent', args: { agent: 'scout', task: 'look' } }, 1)
  p.apply({ type: 'tool_execution_update', toolCallId: 'c', toolName: 'subagent', partialResult: { content: [], details: { mode: 'single', results: [{ agent: 'scout', task: 'look', status: 'running', messages: [] }] } } }, 1)
  p.exit({ code: 1, stderrTail: '' }, 2)
  expect(itemOf(p)).toMatchObject({ state: 'error', output: 'Pi exited before this finished.', subagents: { list: [{ state: 'stopped' }] } })
})

// A helper repeats what it read, on the web too. Each of these took seconds, or minutes, with a pattern that looks back.
describe('hostile lines take no time', () => {
  const N = 50_000
  const lines: [string, string][] = [
    ['spaces, then text', `${' '.repeat(N)}x`],
    ['text, spaces, text', `x${' '.repeat(N)}x`],
    ['tabs and spaces', `${' \t'.repeat(N)}x`],
    ['blank lines', `${' \n'.repeat(N)}x`],
    ['rules that are none', `${'-'.repeat(N)}x`],
    ['table lines that are none', `${'| :-'.repeat(N)}x`],
    ['headings', `${'# '.repeat(N)}x`],
    ['quotes', `${'> '.repeat(N)}x`],
    ['list marks', `${'- [ ] 1. '.repeat(N)}x`],
    ['open brackets', '['.repeat(N)],
    ['open links', '[a]('.repeat(N)],
    ['stars', `${'*'.repeat(N)}x`],
    ['words with stars', ' *a'.repeat(N)],
    ['backticks', `${'`'.repeat(N)}x`],
    ['backticks with text', '`a'.repeat(N)],
    ['cancelled, then spaces', `Cancelled: ${' '.repeat(N)}x`],
    ['cancelled, spaces, another line', `Cancelled: ${' '.repeat(N)}\nx`],
    ['cancelled many times', 'Cancelled: '.repeat(N)],
    ['cancelled lines', `${'\nCancelled: '.repeat(N)}\n\nx`]
  ]
  it.each(lines)('%s', (_what, text) => {
    const at = performance.now()
    plainLine(text)
    const p = fresh()
    const task = { agent: 'scout', task: text }
    const helper = { ...task, status: 'completed', messages: [{ role: 'assistant', content: [{ type: 'text', text }] }], errorMessage: text, stderr: text, model: text }
    for (const [id, name, args, result] of [
      ['c', 'subagent', { tasks: [task, task] }, { content: [{ type: 'text', text }], details: { mode: 'parallel', results: [helper, { ...helper, status: 'failed' }] } }],
      ['d', 'bash', { command: text }, { content: [{ type: 'text', text }] }]
    ] as const) {
      p.apply({ type: 'tool_execution_start', toolCallId: id, toolName: name, args }, 1)
      p.apply({ type: 'tool_execution_update', toolCallId: id, toolName: name, args, partialResult: result }, 1)
      p.apply({ type: 'extension_ui_request', id: `q${id}`, method: 'select', title: `Allow ${name}: ${text}`, options: ['Allow once', 'Deny'] }, 1)
      p.summary()
      p.dialogAnswered(`q${id}`)
      p.summary()
      p.apply({ type: 'tool_execution_end', toolCallId: id, toolName: name, result, isError: true }, 1)
    }
    p.subagent(itemOf(p).id, 0)
    p.subagent(itemOf(p).id, 1)
    p.apply({ type: 'extension_ui_request', id: 'r', method: 'select', title: `Allow bash: ${' (protected file: '.repeat(N)}`, options: ['Allow once', 'Deny'] }, 1)
    p.summary()
    withoutPaths(text)
    p.exit({ code: 1, stderrTail: text }, 2)
    // It takes some milliseconds; a slow machine may take ten times as long.
    expect(performance.now() - at).toBeLessThan(1500)
  })
})

it.each([
  ['# Files\n\n- **a.ts** (lines 1-2): opens `x`', 'a.ts (lines 1-2): opens x'],
  ['**Summary**\n\nThree files: _cli.ts_ and [the docs](https://x.y)', 'Three files: cli.ts and the docs'],
  ['1. First thing\n2. Second', 'First thing'],
  ['> quoted', 'quoted'],
  ['- [x] ticked', 'ticked'],
  ['```ts\nconst a = 1\n```', 'const a = 1'],
  ['| File | Lines |\n|---|---|', '| File | Lines |'],
  ['# Only a heading', 'Only a heading'],
  ['snake_case_name and 2 * 3 * 4', 'snake_case_name and 2 * 3 * 4'],
  ['', '']
])('the first line of %j', (markdown, line) => {
  expect(plainLine(markdown)).toBe(line)
})
