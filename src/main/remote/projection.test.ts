// Recorded fake-Pi runs through the projection: the right items, ops that rebuild every step exactly, and resumed
// sessions that project like live ones.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { PiEvent } from '../../shared/ipc'
import type { RemoteDialog, RemoteItem, RemoteState } from '../../shared/remote'
import { PiProcess } from '../pi/pi-process'
import { Feed } from './feed'
import { ModelRegistry } from './ids'
import { applyOps, displayPath, Projection, toolTitle } from './projection'

const FAKE_PI = resolve('test/fake-pi/fake-pi.mjs')
const HOME = '/Users/owner'
const dirs: string[] = []
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

interface Recording {
  cwd: string
  events: { e: PiEvent; t: number }[]
  exit?: { code: number | null; stderrTail: string }
  /** get_messages after the run, as a resumed session would start. */
  messages: unknown[]
}

/** Runs the fake Pi in a temp folder, drives it with `drive`, and records every event with its arrival time. */
async function record(drive: (pi: PiProcess, until: (match: (e: PiEvent) => boolean) => Promise<PiEvent>) => Promise<void>, env: Record<string, string> = {}): Promise<Recording> {
  const cwd = mkdtempSync(join(tmpdir(), 'opm-remote-proj-'))
  dirs.push(cwd)
  writeFileSync(join(cwd, 'README.md'), '# Demo\n\nHello\n\nMore text.\n')
  writeFileSync(join(cwd, 'chart.png'), Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'))
  const child = spawn(process.execPath, [FAKE_PI], { cwd, env: { ...process.env, FAKE_PI_DELTA_MS: '1', FAKE_PI_COMPACT_MS: '20', ...env }, stdio: 'pipe' })
  const pi = new PiProcess(child)
  const rec: Recording = { cwd, events: [], messages: [] }
  const waiters = new Set<{ match: (e: PiEvent) => boolean; resolve: (e: PiEvent) => void; from: number }>()
  pi.on('event', (e) => {
    rec.events.push({ e, t: Date.now() })
    for (const w of waiters)
      if (w.match(e)) {
        waiters.delete(w)
        w.resolve(e)
      }
  })
  const until = (match: (e: PiEvent) => boolean): Promise<PiEvent> => new Promise((r) => waiters.add({ match, resolve: r, from: rec.events.length }))
  let closing = false
  const exited = new Promise<void>((r) =>
    pi.on('exit', (info) => {
      // Our own close at the end is not part of the run; a death mid-run is, and wakes whatever waits.
      if (!closing) rec.exit = info
      for (const w of waiters) w.resolve({ type: 'exit' } as PiEvent)
      waiters.clear()
      r()
    })
  )
  await pi.send({ type: 'get_state' })
  await drive(pi, until)
  if (!rec.exit) {
    closing = true
    const r = await pi.send<{ messages: unknown[] }>({ type: 'get_messages' })
    rec.messages = r.ok ? r.data.messages : []
    await pi.close()
    await exited
  } else {
    await exited
  }
  return rec
}

const settled = (e: PiEvent): boolean => e.type === 'agent_settled'
const prompt = (text: string) => async (pi: PiProcess, until: (m: (e: PiEvent) => boolean) => Promise<PiEvent>) => {
  const done = until(settled)
  await pi.send({ type: 'prompt', message: text }).catch(() => undefined)
  await done
}

const models = new ModelRegistry()
/** Ids in the order they are asked for, so a run's items compare; the app gives random ones. */
const counting = (): ((prefix: string) => string) => {
  const next: Record<string, number> = {}
  return (prefix) => `${prefix}${(next[prefix] = (next[prefix] ?? 0) + 1)}`
}
const fresh = (cwd: string, messages: unknown[] = [], state: unknown = {}): Projection =>
  new Projection({ cwd, home: HOME, messages, state, modelOf: (m) => models.remote(m), newId: counting() })

/**
 * Replays a recording. At every step the ops turn the phone's copy into exactly the projection's state; and through a
 * feed that joins appends, every update turns the copy at the previous update into the state at this one, so an
 * earlier snapshot plus the updates after it always equals a fresh snapshot.
 */
function replay(rec: Recording, flushEvery = 7): Projection {
  const p = fresh(rec.cwd)
  let phone: { items: RemoteItem[]; dialogs: RemoteDialog[]; state: RemoteState } = { items: [], dialogs: [], state: p.state() }
  const timers: (() => void)[] = []
  const snapshots: { seq: number; items: RemoteItem[]; dialogs: RemoteDialog[]; state: RemoteState }[] = [{ seq: 0, ...structuredClone(phone) }]
  const updates: { seq: number; ops: Parameters<typeof applyOps>[2] }[] = []
  let fed = { items: [] as RemoteItem[], dialogs: [] as RemoteDialog[], state: p.state() }
  const feed = new Feed({
    session: 's-1',
    epoch: 'e-1',
    emit: (json, seq) => {
      const u = JSON.parse(json) as { ops: Parameters<typeof applyOps>[2] }
      updates.push({ seq, ops: u.ops })
      const next = applyOps(fed.items, fed.dialogs, u.ops)
      fed = { items: next.items, dialogs: next.dialogs, state: next.state ?? fed.state }
      // Each update leaves the phone exactly where the projection is (pending appends are all in it).
      expect(fed.items).toEqual(p.items())
      expect(fed.dialogs).toEqual(p.openDialogs())
      expect(fed.state).toEqual(p.state())
      snapshots.push({ seq, ...structuredClone({ items: p.items(), dialogs: p.openDialogs(), state: p.state() }) })
    },
    setTimer: (fn) => timers.push(fn),
    clearTimer: () => timers.splice(0)
  })
  rec.events.forEach(({ e, t }, i) => {
    const ops = p.apply(e, t)
    const next = applyOps(phone.items, phone.dialogs, ops)
    phone = { items: next.items, dialogs: next.dialogs, state: next.state ?? phone.state }
    expect(phone.items, `step ${i}: ${e.type}`).toEqual(p.items())
    expect(phone.dialogs, `step ${i}: ${e.type}`).toEqual(p.openDialogs())
    expect(phone.state, `step ${i}: ${e.type}`).toEqual(p.state())
    feed.push(ops)
    if (i % flushEvery === 0) timers.splice(0).forEach((fn) => fn())
  })
  if (rec.exit) {
    const ops = p.exit(rec.exit, rec.events.at(-1)?.t ?? 0)
    phone = { ...phone, ...applyOps(phone.items, phone.dialogs, ops) }
    expect(phone.items).toEqual(p.items())
    feed.push(ops)
  }
  feed.flush()
  // From any earlier snapshot, the updates after it give the final state.
  const final = { items: p.items(), dialogs: p.openDialogs(), state: p.state() }
  for (const s of snapshots) {
    let cur = { items: s.items, dialogs: s.dialogs, state: s.state }
    for (const u of updates.filter((x) => x.seq > s.seq)) {
      const n = applyOps(cur.items, cur.dialogs, u.ops)
      cur = { items: n.items, dialogs: n.dialogs, state: n.state ?? cur.state }
    }
    expect(cur).toEqual(final)
  }
  // A limited snapshot is the tail of the whole list.
  const snap = p.snapshot(3)
  expect(snap.items).toEqual(final.items.slice(-3))
  expect(snap.more).toBe(final.items.length > 3)
  return p
}

/** Items without what only a live run knows (ids are compared by position instead; durations aren't in the file). */
/** A path as this system writes it: the app shows backslashes on Windows. */
const own = (path: string): string => (process.platform === 'win32' ? path.replaceAll('/', '\\') : path)

const shape = (items: RemoteItem[]): unknown[] =>
  items.map((i) => {
    const rest: Record<string, unknown> = { ...i }
    delete rest.id
    delete rest.seconds
    delete rest.startedAt // only a live run knows
    return rest
  })

function expectResumedSame(rec: Recording, live: Projection): void {
  const resumed = fresh(rec.cwd, rec.messages, {})
  expect(shape(resumed.items())).toEqual(shape(live.items()))
  expect(resumed.items().map((i) => i.id)).toEqual(live.items().map((i) => i.id))
}

describe('projection of recorded fake-Pi runs', () => {
  it('text, thinking and a bash tool', async () => {
    const rec = await record(prompt('hello'))
    const p = replay(rec)
    expect(shape(p.items())).toEqual([
      { kind: 'user', text: 'hello', images: [] },
      { kind: 'thinking', text: 'The user wants a short answer. I will check the folder first.' },
      { kind: 'text', markdown: 'Hello from the fake Pi. Let me look at the folder.' },
      { kind: 'tool', name: 'bash', title: 'ls', state: 'done', output: 'README.md\nsrc' },
      { kind: 'text', markdown: 'All done: the folder has a README and a src directory.' }
    ])
    expect(p.items()[1]).toHaveProperty('seconds')
    expect(p.items()[3]).toHaveProperty('seconds')
    expect(p.state()).toMatchObject({ title: 'hello', folder: expect.stringMatching(/^opm-remote-proj-/), status: 'idle', model: { name: 'fake-model', provider: 'fake' } })
    expectResumedSame(rec, p)
  })

  it('markdown and long tool output', async () => {
    const rec = await record(prompt('md: go'))
    const p = replay(rec, 3)
    const tool = p.items().find((i) => i.kind === 'tool')
    expect(tool).toMatchObject({ name: 'bash', title: 'npm test', state: 'done', output: expect.stringMatching(/^test 1 passed\n[\s\S]*test 60 passed$/) })
    expectResumedSame(rec, p)
  })

  it('edit and write, with their changes', async () => {
    const rec = await record(prompt('edit: go'))
    const p = replay(rec)
    const tools = p.items().filter((i) => i.kind === 'tool')
    expect(tools).toEqual([
      expect.objectContaining({ name: 'edit', title: 'README.md', state: 'done', change: { path: 'README.md', added: 1, removed: 1 } }),
      expect.objectContaining({ name: 'write', title: 'notes.txt', state: 'done', change: { path: 'notes.txt', added: 2, removed: 0 } })
    ])
    expect(tools.every((t) => t.kind === 'tool' && t.output === undefined)).toBe(true)
    const changes = p.changes()
    expect(changes.map((c) => c.path)).toEqual(['README.md', 'notes.txt'])
    expect(changes[0].edits[0].lines).toEqual([
      { kind: 'same', n: 1, text: '# Demo' },
      { kind: 'same', n: 2, text: '' },
      { kind: 'del', n: 3, text: 'Hello' },
      { kind: 'add', n: 3, text: 'Hello, world' },
      { kind: 'same', n: 4, text: '' },
      { kind: 'same', n: 5, text: 'More text.' }
    ])
    expect(changes[0].edits[0].item).toBe(tools[0].id)
    expectResumedSame(rec, p)
  })

  it('a failing tool', async () => {
    const rec = await record(prompt('fail: go'))
    const p = replay(rec)
    expect(p.items().find((i) => i.kind === 'tool')).toMatchObject({ state: 'error', output: "'nope' is not recognized as a command" })
    expectResumedSame(rec, p)
  })

  it('subagent and todo tools, with a steer and a follow-up queued mid-run', async () => {
    const rec = await record(async (pi, until) => {
      const done = until(settled)
      await pi.send({ type: 'prompt', message: 'busy: go' })
      await until((e) => e.type === 'tool_execution_update')
      await pi.send({ type: 'steer', message: 'also check the tests' })
      await pi.send({ type: 'follow_up', message: 'then summarize' })
      await done
      const again = until(settled)
      await pi.send({ type: 'prompt', message: 'todo: go' })
      await again
    }, { FAKE_PI_DELTA_MS: '3' })
    const p = replay(rec, 11)
    const states = rec.events.filter((r) => r.e.type === 'queue_update')
    expect(states.length).toBeGreaterThan(1)
    expect(p.items().filter((i) => i.kind === 'user').map((i) => i.kind === 'user' && i.text)).toEqual(['busy: go', 'also check the tests', 'then summarize', 'todo: go'])
    expect(p.items().find((i) => i.kind === 'tool' && i.name === 'subagent')).toMatchObject({ title: 'Find the entry point', state: 'done' })
    expect(p.items().filter((i) => i.kind === 'tool' && i.name === 'todo').map((i) => i.kind === 'tool' && i.title)).toContain('Read the README')
    expect(p.state().queue).toEqual({ steering: [], followUp: [] })
    expectResumedSame(rec, p)
  })

  it('an image the model reads, and one the user sent', async () => {
    const png = Buffer.from('89504e470d0a1a0a00', 'hex').toString('base64')
    const rec = await record(async (pi, until) => {
      const done = until(settled)
      await pi.send({ type: 'prompt', message: 'look', images: [{ type: 'image', data: png, mimeType: 'image/png' }] })
      await done
      const again = until(settled)
      await pi.send({ type: 'prompt', message: 'images: ![x](chart.png)' })
      await again
    })
    const p = replay(rec)
    const user = p.items()[0]
    expect(user).toMatchObject({ kind: 'user', text: 'look', images: [{ id: 'img-1', mimeType: 'image/png' }] })
    expect(p.image('img-1')).toEqual({ data: png, mimeType: 'image/png' })
    expect(p.image('img-2')).toBeUndefined()
    expect(p.items().find((i) => i.kind === 'tool')).toMatchObject({ name: 'read', title: 'chart.png', state: 'done' })
    expectResumedSame(rec, p)
  })

  it('an abort mid-stream', async () => {
    const rec = await record(async (pi, until) => {
      const done = until(settled)
      await pi.send({ type: 'prompt', message: 'slow: go' })
      await until((e) => e.type === 'message_update' && (e as { assistantMessageEvent?: { type?: string } }).assistantMessageEvent?.type === 'text_delta')
      await pi.send({ type: 'clear_queue' })
      await pi.send({ type: 'abort' })
      await done
    })
    const p = replay(rec, 13)
    expect(p.items().at(-1)).toMatchObject({ kind: 'note', text: 'Stopped.', tone: 'info' })
    expect(p.items().find((i) => i.kind === 'text')).toMatchObject({ markdown: expect.stringMatching(/^word0 /) })
    expect(p.state().status).toBe('idle')
    expectResumedSame(rec, p)
  })

  it('compaction', async () => {
    const rec = await record(async (pi, until) => {
      await prompt('hello')(pi, until)
      const ended = until((e) => e.type === 'compaction_end')
      await pi.send({ type: 'compact' })
      await ended
    })
    const p = replay(rec)
    const compacting = rec.events.findIndex((r) => r.e.type === 'compaction_start')
    expect(compacting).toBeGreaterThan(0)
    expect(p.items().at(-1)).toMatchObject({ kind: 'note', text: 'Compacted the conversation.', tone: 'info' })
    expect(p.state().status).toBe('idle')
  })

  it('a dialog, answered', async () => {
    const rec = await record(async (pi, until) => {
      const done = until(settled)
      const asked = until((e) => e.type === 'extension_ui_request')
      await pi.send({ type: 'prompt', message: 'select: go' })
      const req = (await asked) as { id: string }
      pi.respondExtensionUi({ id: req.id, value: 'Allow once' })
      await done
    })
    const p = fresh(rec.cwd)
    const all = rec.events.flatMap(({ e, t }) => p.apply(e, t))
    expect(all.find((o) => o.op === 'dialog')).toEqual({ op: 'dialog', dialog: { id: 'd-1', kind: 'select', title: 'Allow bash: rm -rf build?', options: ['Allow once', 'Allow bash for this session', 'Deny'] } })
    // Not answered through the projection here, so the run's end takes it away (as the window drops it).
    expect(all.find((o) => o.op === 'dialogGone')).toEqual({ op: 'dialogGone', id: 'd-1' })
    expect(p.wasDialog('d-1')).toBe(true)
    replay(rec)
    expect(p.items().at(-1)).toMatchObject({ kind: 'text', markdown: 'Extension UI answer: value=Allow once.' })
  })

  it('a Pi that dies mid-run', async () => {
    const rec = await record(prompt('crash: go'))
    expect(rec.exit?.code).toBe(3)
    const p = replay(rec)
    expect(p.items().find((i) => i.kind === 'tool')).toMatchObject({ state: 'error', output: expect.stringMatching(/build step 5\/40[\s\S]*Pi exited before this finished\.$/) })
    expect(p.items().at(-1)).toEqual({ id: expect.any(String), kind: 'note', tone: 'error', text: 'Pi stopped (code 3). fatal: the fake Pi ran out of memory' })
    expect(p.state().status).toBe('exited')
  })
})

describe('projection of hand-written events Pi sends and the fake Pi does not', () => {
  const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
  const assistant = (ts: number, content: unknown[], extra: Record<string, unknown> = {}): Record<string, unknown> => ({ role: 'assistant', content, api: 'x', provider: 'ollama', model: 'qwen3:8b', usage, stopReason: 'stop', timestamp: ts, ...extra })
  const at = (events: PiEvent[]): Recording => ({ cwd: '/Users/owner/proj', events: events.map((e, i) => ({ e, t: 1000 + i * 100 })), messages: [] })

  it('a model error, a retry that fails, and one that works', () => {
    const p = replay(
      at([
        { type: 'agent_start' },
        { type: 'message_start', message: { role: 'user', content: 'hi', timestamp: 1 } },
        { type: 'message_end', message: { role: 'user', content: 'hi', timestamp: 1 } },
        { type: 'message_start', message: assistant(2, [], { stopReason: 'pending' }) },
        { type: 'message_end', message: assistant(2, [], { stopReason: 'error', errorMessage: '529 overloaded at /Users/owner/.pi/x.ts\n    at stack' }) },
        { type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 10, errorMessage: '529' },
        { type: 'message_start', message: assistant(3, [], { stopReason: 'pending' }) },
        { type: 'message_update', usage, assistantMessageEvent: { type: 'text_start', contentIndex: 0 } },
        { type: 'message_update', usage, assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Back.' } },
        { type: 'message_end', message: assistant(3, [{ type: 'text', text: 'Back.' }]) },
        { type: 'auto_retry_end', success: true, attempt: 1 },
        { type: 'auto_retry_start', attempt: 1, maxAttempts: 1, delayMs: 10, errorMessage: 'x' },
        { type: 'auto_retry_end', success: false, attempt: 1, finalError: 'gave up' },
        { type: 'agent_settled', aborted: false }
      ])
    )
    expect(shape(p.items())).toEqual([
      { kind: 'user', text: 'hi', images: [] },
      { kind: 'note', text: '529 overloaded at ~/.pi/x.ts', tone: 'error' },
      { kind: 'text', markdown: 'Back.' },
      { kind: 'note', text: 'Retrying failed: gave up', tone: 'error' }
    ])
    expect(p.state()).toMatchObject({ status: 'idle', model: { name: 'qwen3:8b', provider: 'ollama' } })
  })

  it('a status of retrying and compacting while they last', () => {
    const p = fresh('/p')
    p.apply({ type: 'agent_start' }, 1)
    p.apply({ type: 'auto_retry_start' }, 2)
    expect(p.state().status).toBe('retrying')
    p.apply({ type: 'compaction_start', reason: 'threshold' }, 3)
    expect(p.state().status).toBe('compacting')
    p.apply({ type: 'compaction_end', reason: 'threshold', errorMessage: 'too long' }, 4)
    expect(p.state().status).toBe('running')
    expect(p.items().at(-1)).toMatchObject({ kind: 'note', text: 'Compaction failed: too long', tone: 'error' })
  })

  it('a message that started streaming before the projection did keeps its items when it ends', () => {
    const p = replay(
      at([
        { type: 'message_update', usage, assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: 'Hmm' } },
        { type: 'message_update', usage, assistantMessageEvent: { type: 'text_delta', contentIndex: 1, delta: 'Half' } },
        { type: 'message_end', message: assistant(9, [{ type: 'thinking', thinking: 'Hmm.' }, { type: 'text', text: 'Half done.' }]) }
      ])
    )
    expect(p.items()).toEqual([
      { id: 'i-1', kind: 'thinking', text: 'Hmm.' },
      { id: 'i-2', kind: 'text', markdown: 'Half done.' }
    ])
  })

  it('every tool kind gets a one-line title', () => {
    const cwd = '/Users/owner/proj'
    expect(toolTitle('read', { path: '/Users/owner/proj/src/a.ts' }, cwd, HOME)).toBe(own('src/a.ts'))
    expect(toolTitle('read', { path: '/Users/owner/other/b.ts' }, cwd, HOME)).toBe(own('~/other/b.ts'))
    expect(toolTitle('bash', { command: 'npm test\n  -- --run' }, cwd, HOME)).toBe('npm test -- --run')
    expect(toolTitle('grep', { pattern: 'TODO', path: 'src' }, cwd, HOME)).toBe('TODO in src')
    expect(toolTitle('find', { pattern: '*.ts' }, cwd, HOME)).toBe('*.ts')
    expect(toolTitle('ls', { path: '.' }, cwd, HOME)).toBe('.')
    expect(toolTitle('web_search', { query: 'wind chill' }, cwd, HOME)).toBe('wind chill')
    expect(toolTitle('web_fetch', { url: 'https://example.com' }, cwd, HOME)).toBe('https://example.com')
    expect(toolTitle('subagent', { agent: 'scout', task: 'Find it' }, cwd, HOME)).toBe('Find it')
    expect(toolTitle('todo', { action: 'list' }, cwd, HOME)).toBe('list')
    expect(toolTitle('move_session', { cwd: '/x' }, cwd, HOME)).toBe('/x')
    expect(toolTitle('bash', { command: 'x'.repeat(500) }, cwd, HOME)).toHaveLength(200)
  })

  it('tool output keeps the last 8,000 characters, appended while it fits and put whole after', () => {
    const p = fresh('/p')
    p.apply({ type: 'tool_execution_start', toolCallId: 'c', toolName: 'bash', args: { command: 'yes' } }, 1)
    const out = (n: number): { content: { type: string; text: string }[] } => ({ content: [{ type: 'text', text: 'y'.repeat(n) }] })
    expect(p.apply({ type: 'tool_execution_update', toolCallId: 'c', toolName: 'bash', partialResult: out(7000) }, 2)).toEqual([{ op: 'append', id: 'i-1', text: 'y'.repeat(7000) }])
    const ops = p.apply({ type: 'tool_execution_update', toolCallId: 'c', toolName: 'bash', partialResult: out(9000) }, 3)
    expect(ops).toHaveLength(1)
    expect(ops[0]).toMatchObject({ op: 'put', item: { output: 'y'.repeat(8000) } })
  })

  it('an emoji that comes in halves goes out whole, in text, thinking and output', () => {
    const p = fresh('/p')
    const [one, two] = ['\ud83d', '\ude00']
    const sent: string[] = []
    let copy: RemoteItem[] = []
    const hears = (e: PiEvent, t: number): void => {
      const ops = p.apply(e, t)
      sent.push(JSON.stringify(ops))
      copy = applyOps(copy, [], ops).items
    }
    const update = (type: string, contentIndex: number, delta?: string): PiEvent => ({ type: 'message_update', usage, assistantMessageEvent: { type, contentIndex, delta } })
    hears({ type: 'message_start', message: assistant(1, [], { stopReason: 'pending' }) }, 1)
    hears(update('thinking_start', 0), 2)
    for (const d of ['hm ' + one, two + '!']) hears(update('thinking_delta', 0, d), 3)
    hears(update('text_start', 1), 4)
    for (const d of ['a', one, two, 'b', one]) hears(update('text_delta', 1, d), 5)
    expect(copy.map((i) => (i.kind === 'text' ? i.markdown : i.kind === 'thinking' ? i.text : i.kind))).toEqual(['hm 😀!', 'a😀b'])
    hears({ type: 'tool_execution_start', toolCallId: 't', toolName: 'bash', args: { command: 'x' } }, 6)
    for (const text of ['c' + one, 'c' + one + two, 'c😀d']) hears({ type: 'tool_execution_update', toolCallId: 't', toolName: 'bash', args: { command: 'x' }, partialResult: { content: [{ type: 'text', text }] } }, 7)
    expect(copy.at(-1)).toMatchObject({ kind: 'tool', output: 'c😀d' })
    expect(copy).toEqual(p.items())
    expect(sent.join('')).not.toMatch(/\\ud/)
  })

  it('text cut to its end or its start keeps whole characters', () => {
    const p = fresh('/p')
    p.apply({ type: 'tool_execution_start', toolCallId: 't', toolName: 'bash', args: { command: 'y'.repeat(198) + '😀 and more' } }, 1)
    p.apply({ type: 'tool_execution_end', toolCallId: 't', toolName: 'bash', result: { content: [{ type: 'text', text: '😀' + 'z'.repeat(7999) }] }, isError: false }, 2)
    expect(p.items()).toMatchObject([{ title: 'y'.repeat(198) + '…', output: 'z'.repeat(7999) }])
  })

  it('dialogs of every kind, text in full, and gone when answered, settled or Pi exits', () => {
    const p = fresh('/p')
    const long = 'x'.repeat(50_000)
    const ops = [
      ...p.apply({ type: 'extension_ui_request', id: 'a', method: 'select', title: long, options: ['Yes', long] }, 1),
      ...p.apply({ type: 'extension_ui_request', id: 'b', method: 'confirm', title: 'Run?', message: long }, 1),
      ...p.apply({ type: 'extension_ui_request', id: 'c', method: 'input', title: 'Name', placeholder: 'x' }, 1),
      ...p.apply({ type: 'extension_ui_request', id: 'd', method: 'editor', title: 'Edit', prefill: 'text' }, 1),
      ...p.apply({ type: 'extension_ui_request', id: 'e', method: 'notify', message: 'Saved', notifyType: 'info' }, 1),
      ...p.apply({ type: 'extension_ui_request', id: 'f', method: 'setStatus', statusKey: 'x' }, 1)
    ]
    expect(ops.filter((o) => o.op === 'dialog').map((o) => o.op === 'dialog' && o.dialog)).toEqual([
      { id: 'd-1', kind: 'select', title: long, options: ['Yes', long] },
      { id: 'd-2', kind: 'confirm', title: 'Run?', message: long },
      { id: 'd-3', kind: 'input', title: 'Name', placeholder: 'x' },
      { id: 'd-4', kind: 'editor', title: 'Edit', text: 'text' }
    ])
    expect(p.items().at(-1)).toMatchObject({ kind: 'note', text: 'Saved' })
    expect(p.summary()).toMatchObject({ waiting: 4, activity: expect.stringMatching(/^x+…$/) })
    expect(p.dialogAnswered('b')).toEqual([{ op: 'dialogGone', id: 'd-2' }])
    expect(p.dialogAnswered('b')).toEqual([])
    expect(p.apply({ type: 'agent_settled' }, 2).filter((o) => o.op === 'dialogGone')).toHaveLength(3)
    p.apply({ type: 'extension_ui_request', id: 'g', method: 'confirm', title: 'Again?', message: '' }, 3)
    expect(p.exit({ code: 1, stderrTail: '' }, 4)).toContainEqual({ op: 'dialogGone', id: 'd-5' })
  })

  it('history gives the items before one, oldest first', () => {
    const msgs = Array.from({ length: 5 }, (_, i) => ({ role: 'user', content: `m${i}`, timestamp: i }))
    const p = fresh('/p', msgs)
    expect(p.history('i-4', 2)).toEqual({ items: [{ id: 'i-2', kind: 'user', text: 'm1', images: [] }, { id: 'i-3', kind: 'user', text: 'm2', images: [] }], more: true })
    expect(p.history('i-2', 5)).toEqual({ items: [{ id: 'i-1', kind: 'user', text: 'm0', images: [] }], more: false })
    expect(p.history('nope')).toBeUndefined()
  })
})

describe('a tool call that never gets a result ends (review 13)', () => {
  const call = (id: string): unknown => ({ type: 'toolCall', id, name: 'bash', arguments: { command: `run ${id}` } })
  const tools = (p: Projection): unknown[] => p.items().flatMap((i) => (i.kind === 'tool' ? [[i.title, i.state, i.output]] : []))
  const stream = (p: Projection, id: string): void => {
    p.apply({ type: 'agent_start' }, 1)
    p.apply({ type: 'message_start', message: { role: 'assistant', content: [], timestamp: 1 } }, 1)
    p.apply({ type: 'message_update', assistantMessageEvent: { type: 'toolcall_start', contentIndex: 0, id, toolName: 'bash' } }, 1)
  }

  for (const stopReason of ['aborted', 'error']) {
    it(`when its arguments were streaming and the message ended as ${stopReason}`, () => {
      const p = fresh('/w')
      stream(p, 'c1')
      expect(tools(p)).toEqual([['', 'running', undefined]])
      p.apply({ type: 'message_end', message: { role: 'assistant', content: [call('c1')], stopReason, timestamp: 1 } }, 2)
      expect(tools(p)).toEqual([['run c1', 'error', 'Stopped.']])
      expect(p.summary().activity).toBeUndefined()
      // A result that comes after all is what counts.
      p.apply({ type: 'message_end', message: { role: 'toolResult', toolCallId: 'c1', toolName: 'bash', content: [{ type: 'text', text: 'late' }] } }, 3)
      expect(tools(p)).toEqual([['run c1', 'done', 'late']])
    })
  }

  it('when the run settles without it', () => {
    const p = fresh('/w')
    stream(p, 'c1')
    p.apply({ type: 'message_end', message: { role: 'assistant', content: [call('c1')], stopReason: 'toolUse', timestamp: 1 } }, 2)
    p.apply({ type: 'tool_execution_start', toolCallId: 'c1', toolName: 'bash', args: { command: 'run c1' } }, 3)
    p.apply({ type: 'tool_execution_update', toolCallId: 'c1', toolName: 'bash', partialResult: { content: [{ type: 'text', text: 'half' }] } }, 4)
    expect(tools(p)).toEqual([['run c1', 'running', 'half']])
    p.apply({ type: 'agent_settled' }, 5)
    expect(tools(p)).toEqual([['run c1', 'error', 'half\nStopped.']])
  })

  it('in a session read from disk whose Pi died mid-tool; in one still running, only its last calls can go on', () => {
    const messages = [
      { role: 'assistant', content: [call('old')], stopReason: 'toolUse', timestamp: 1 },
      { role: 'user', content: 'again', timestamp: 2 },
      { role: 'assistant', content: [call('new')], stopReason: 'toolUse', timestamp: 3 }
    ]
    expect(tools(fresh('/w', messages))).toEqual([
      ['run old', 'error', 'Stopped.'],
      ['run new', 'error', 'Stopped.']
    ])
    expect(tools(fresh('/w', messages, { isStreaming: true }))).toEqual([
      ['run old', 'error', 'Stopped.'],
      ['run new', 'running', undefined]
    ])
  })
})

describe('paths as each system writes them', () => {
  it.each<[NodeJS.Platform, string, string, string, string]>([
    ['win32', 'C:\\Users\\Me\\Projects\\shop', '', 'C:\\Users\\Me', '~\\Projects\\shop'],
    ['win32', 'c:/users/me/Projects/shop/', '', 'C:\\Users\\Me', '~\\Projects\\shop'],
    ['win32', 'C:\\Users\\Me', '', 'C:\\Users\\Me\\', '~'],
    ['win32', 'C:\\Users\\Meredith\\x', '', 'C:\\Users\\Me', 'C:\\Users\\Meredith\\x'],
    ['win32', 'D:\\work\\x', '', 'C:\\Users\\Me', 'D:\\work\\x'],
    ['win32', 'D:\\', '', 'C:\\Users\\Me', 'D:\\'],
    ['win32', 'D:/src/a.ts', 'd:\\', 'C:\\Users\\Me', 'src\\a.ts'],
    ['win32', 'D:\\Work\\X\\src\\a.ts', 'd:\\work\\x', 'C:\\Users\\Me', 'src\\a.ts'],
    ['win32', './src/a.ts', 'D:\\work', 'C:\\Users\\Me', 'src\\a.ts'],
    ['darwin', '/Users/me/Projects/shop/', '', '/Users/me', '~/Projects/shop'],
    ['darwin', '/users/ME/shop', '', '/Users/me', '~/shop'],
    ['darwin', '/work/x/src/a.ts', '/work/x', '/Users/me', 'src/a.ts'],
    ['darwin', '/work/x/odd\\name', '/work/x', '/Users/me', 'odd\\name'],
    ['darwin', '/', '', '/Users/me', '/'],
    ['linux', '/Home/me/x', '', '/home/me', '/Home/me/x']
  ])('%s: %s', (platform, path, cwd, home, shown) => {
    expect(displayPath(path, cwd, home, platform)).toBe(shown)
  })
})

describe('what a session waits for, in the sessions list', () => {
  const ask = (title: string, over: object = {}): Projection => {
    const p = fresh('/w')
    p.apply({ type: 'agent_start' }, 1)
    p.apply({ type: 'extension_ui_request', id: 'q', method: 'select', title, options: ['Allow once', 'Allow bash for this session', 'Deny'], ...over }, 1)
    return p
  }
  it.each([
    ['Allow bash: npm test', 'wants to run npm test'],
    ['Allow powershell: npm test', 'wants to run npm test'],
    ['Allow edit: /w/src/a.ts', own('wants to edit src/a.ts')],
    ['Allow write: /w/.env (protected file: .env)', 'wants to write .env'],
    ['Allow edit: /w/a.ts (protected file: a; a search approved just before it has not finished, and could follow what this changes)', 'wants to edit a.ts'],
    ['Allow bash: echo (protected file: no)\nls (x)', 'wants to run echo (protected file: no) ls (x)'],
    ['Allow read: /etc/hosts', own('wants to read /etc/hosts')],
    ['Allow grep: /w/src (this folder is too large to check for links to network shares)', 'wants to search src'],
    ['Allow web_fetch: https://example.com/', 'wants to open example.com'],
    ['Allow web_search: node 24', 'wants to search the web for node 24'],
    ['Allow github_create_issue: {"title":"x"}', 'wants to use github create issue']
  ])('%s', (title, activity) => {
    expect(ask(title).summary()).toMatchObject({ status: 'running', waiting: 1, waitingFor: 'approval', activity })
  })

  it('anything else is a question, in its own words', () => {
    expect(ask('Which one?', { options: ['a', 'b'] }).summary()).toMatchObject({ waitingFor: 'question', activity: 'Which one?' })
    expect(ask('Allow bash: rm', { method: 'confirm', message: '' }).summary()).toMatchObject({ waitingFor: 'question', activity: 'Allow bash: rm' })
    expect(ask('Allow bash: rm', { options: ['Yes', 'No'] }).summary()).toMatchObject({ waitingFor: 'question' })
    const p = ask('Which one?')
    p.dialogAnswered('q')
    expect(p.summary()).toEqual({ status: 'running', waiting: 0, activity: undefined })
  })

  it('powershell reads like bash in a tool row and while it runs', () => {
    expect(toolTitle('powershell', { command: 'npm test', timeout: 'x' }, '/w', HOME)).toBe('npm test')
    const p = fresh('/w')
    p.apply({ type: 'agent_start' }, 1)
    p.apply({ type: 'tool_execution_start', toolCallId: 'c', toolName: 'powershell', args: { timeout: 'x', command: 'npm test' } }, 1)
    expect(p.summary().activity).toBe('npm test')
  })
})

describe('how a run ended', () => {
  const says = (stopReason: string): unknown => ({ role: 'assistant', content: [{ type: 'text', text: 'x' }], stopReason, timestamp: 1, ...(stopReason === 'error' ? { errorMessage: 'no' } : {}) })
  const user = { role: 'user', content: 'go', timestamp: 0 }
  const run = (events: unknown[]): Projection => {
    const p = fresh('/w')
    for (const e of [{ type: 'agent_start' }, ...events]) p.apply(e, 1)
    return p
  }
  const end = (message: unknown): unknown => ({ type: 'message_end', message })
  it.each<[string, unknown[], 'stopped' | 'failed' | undefined]>([
    ['finished', [end(says('stop')), { type: 'agent_settled', aborted: false }], undefined],
    ['stopped', [end(says('aborted')), { type: 'agent_settled', aborted: true }], 'stopped'],
    ['failed', [end(says('error')), { type: 'agent_settled', aborted: false }], 'failed'],
    ['stopped while it waited to try again', [end(says('error')), { type: 'auto_retry_start' }, { type: 'auto_retry_end', success: false }, { type: 'agent_settled', aborted: true }], 'stopped'],
    ['worked when tried again', [end(says('error')), { type: 'auto_retry_start' }, { type: 'auto_retry_end', success: true }, end(says('stop')), { type: 'agent_settled', aborted: false }], undefined],
    ['going on after a failure', [end(says('error')), { type: 'agent_settled' }, { type: 'agent_start' }], undefined],
    ['a next run that ended before it said anything', [end(says('error')), { type: 'agent_settled' }, { type: 'agent_start' }, { type: 'agent_settled' }], undefined]
  ])('%s', (_what, events, ended) => {
    expect(run(events).summary().ended).toBe(ended)
  })

  it('failed when Pi died in the middle of it, and not when it died after', () => {
    const p = run([])
    p.exit({ code: 1, stderrTail: '' }, 2)
    expect(p.summary().ended).toBe('failed')
    const quiet = run([end(says('stop')), { type: 'agent_settled' }])
    quiet.exit({ code: 1, stderrTail: '' }, 2)
    expect(quiet.summary().ended).toBeUndefined()
  })

  it('is read from the conversation of a session opened again; a message nobody answered says nothing', () => {
    expect(fresh('/w', [user, says('aborted')]).summary().ended).toBe('stopped')
    expect(fresh('/w', [user, says('error')]).summary().ended).toBe('failed')
    expect(fresh('/w', [user, says('error'), user]).summary().ended).toBeUndefined()
    expect(fresh('/w', [user, says('aborted')], { isStreaming: true }).summary().ended).toBeUndefined()
  })
})

describe('tools: when they began, and stopped', () => {
  const tool = (p: Projection): RemoteItem | undefined => p.items().find((i) => i.kind === 'tool')
  const start = (p: Projection, at: number, name = 'bash'): void => void p.apply({ type: 'tool_execution_start', toolCallId: 'c', toolName: name, args: { command: 'npm test' } }, at)
  const finish = (p: Projection, text: string, isError: boolean): void => void p.apply({ type: 'tool_execution_end', toolCallId: 'c', toolName: 'bash', result: { content: [{ type: 'text', text }] }, isError, durationMs: 1200 }, 2)

  it('keeps the time it began, by the computer, also once it is over', () => {
    const p = fresh('/w')
    start(p, 1234.4)
    expect(tool(p)).toMatchObject({ state: 'running', startedAt: 1234 })
    finish(p, 'ok', false)
    expect(tool(p)).toMatchObject({ state: 'done', startedAt: 1234, seconds: 1.2 })
  })

  it.each([
    ['half\n\nCommand aborted', true],
    ['Operation aborted', true],
    ['This operation was aborted', true],
    ['Cancelled: fetching the page', true],
    ['Command aborted\n\nCommand exited with code 1', false],
    ['the transaction was aborted', false],
    ['no such file', false]
  ])('a call that ends in error with "%s": stopped is %s', (text, stopped) => {
    const p = fresh('/w')
    start(p, 1)
    finish(p, text, true)
    const item = tool(p)
    expect(item).toMatchObject({ state: 'error', output: text })
    expect(item?.kind === 'tool' && item.stopped).toBe(stopped ? true : undefined)
    // The same from the file.
    const again = fresh('/w', [
      { role: 'assistant', content: [{ type: 'toolCall', id: 'c', name: 'bash', arguments: { command: 'npm test' } }], stopReason: 'toolUse', timestamp: 1 },
      { role: 'toolResult', toolCallId: 'c', toolName: 'bash', content: [{ type: 'text', text }], isError: true }
    ])
    expect(shape(again.items())).toEqual(shape(p.items()))
  })

  it('one that never got a result is stopped, and still an error that says so for an older phone', () => {
    const p = fresh('/w')
    p.apply({ type: 'agent_start' }, 1)
    start(p, 1)
    p.apply({ type: 'agent_settled', aborted: true }, 2)
    expect(tool(p)).toMatchObject({ state: 'error', stopped: true, output: 'Stopped.' })
  })
})
