#!/usr/bin/env node
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createTwoFilesPatch } from 'diff'
// A dependency-free stand-in for `pi --mode rpc`. Speaks strict JSONL on stdin/stdout.
// Canned output lives in SCENARIOS; pick one by starting the prompt with its name (e.g. "slow: ...").

const DELTA_MS = Number(process.env.FAKE_PI_DELTA_MS ?? 20)

// FAKE_PI_LONG_MODEL=1: the default model has a long id and name, to test that the composer row still fits.
const LONG = process.env.FAKE_PI_LONG_MODEL === '1'
const MODEL = {
  id: LONG ? 'qwen3-coder-30b-a3b-instruct-q4_K_M-128k-long-context' : 'fake-model',
  name: LONG ? 'Qwen3 Coder 30B A3B Instruct Q4_K_M 128K Long Context' : 'Fake Model',
  api: 'fake',
  provider: 'fake',
  baseUrl: 'http://localhost',
  reasoning: true,
  input: ['text', 'image'],
  contextWindow: 32768,
  maxTokens: 4096,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
}

// ---- Canned scenarios: add new ones here. Each is a list of assistant turns.
// A turn has optional `thinking`, `text` (streamed word by word) and `tools`: calls run after the text, each
// { name, args, output: lines (streamed one line per tick), isError }, or `effect()` instead of `output`: it runs in
// Pi's cwd and returns { output, details } (used to really edit and write files, with Pi's result shapes).
// `detailsAt(n, total)` gives the tool's `details` after n of total lines (for tools whose details change as they run).
// A turn may start with `ui`: an extension_ui_request (without `id`) sent before the turn streams. For a dialog
// (select, confirm, input, editor) the run waits for the matching extension_ui_response, and the turn's text is
// `reply(response)`. A turn with `fromPrompt` streams the prompt's text after the scenario name as its reply.
// An `effect()` may also return `images` (ImageContent blocks), appended to the tool result like Pi's read tool.
// A prompt that carries `images` and names no scenario gets the reply "I received 1 image (image/png, N bytes)."
const MARKDOWN = [
  '# Plan',
  '',
  'Steps, with `inline code`:',
  '',
  '- read the **README**',
  '- run the tests',
  '',
  '| File | Lines |',
  '|---|---|',
  '| README.md | 12 |',
  '',
  '```ts',
  'const answer: number = 42',
  '```',
  '',
  'See [the docs](https://example.com/docs). <script>alert(1)</script> <img src=x onerror="alert(2)">'
].join('\n')

// A large write (5,000 long lines), for performance checks of an expanded tool row and the diff pane.
const BIG = Array.from({ length: 5000 }, (_, i) => `line ${i + 1}: ${'lorem ipsum dolor sit amet '.repeat(4)}`).join('\n') + '\n'

// fake-model reads images; fake-model-2 reads text only.
const MODELS = [MODEL, { ...MODEL, id: 'fake-model-2', name: 'Fake Model 2', input: ['text'] }]

const DIALOGS = new Set(['select', 'confirm', 'input', 'editor'])
/** One extension_ui_response, as the reply text shows it: `value=…`, `confirmed=true|false` or `cancelled`. */
const describe = (r) => ('cancelled' in r ? 'cancelled' : 'confirmed' in r ? `confirmed=${r.confirmed}` : `value=${r.value}`)
const uiTurn = (ui) => ({ ui, reply: (r) => `Extension UI answer: ${describe(r)}.` })

// A subagent tool's details while it runs, shaped like Pi's example subagent extension (mode single).
const subagentDetails = (task) => (n, total) => ({
  mode: 'single',
  isError: false,
  results: [{ agent: 'scout', agentSource: 'bundled', task, status: n < total ? 'running' : 'completed', exitCode: n < total ? null : 0, messages: [], stderr: '', usage: { input: 0, output: n, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 1 }, step: 1 }]
})

// `todo` calls like the bundled opm-todo extension (Pi's example todo.ts): add five items, then tick #1 and #2. Each
// result's details carry the whole list: { action, todos: { id, text, done }[], nextId }.
function todoCalls() {
  const todos = []
  const call = (args, line) => {
    const details = { action: args.action, todos: todos.map((t) => ({ ...t })), nextId: todos.length + 1 }
    return { name: 'todo', args, effect: () => ({ output: [line], details }) }
  }
  const calls = ['Read the README', 'Find the entry point', 'Fix the failing test', 'Run the tests', 'Update the changelog'].map(
    (text) => {
      const id = todos.push({ id: todos.length + 1, text, done: false })
      return call({ action: 'add', text }, `Added todo #${id}: ${text}`)
    }
  )
  for (const id of [1, 2]) {
    todos[id - 1].done = true
    calls.push(call({ action: 'toggle', id }, `Todo #${id} completed`))
  }
  return calls
}

// A long markdown reply (prose, lists, a table and code fences, about 2,400 words), for perf.spec.ts.
const LONG_REPLY = Array.from({ length: 12 }, (_, n) =>
  [
    `## Part ${n + 1}`,
    '',
    'This section explains one step of the change in plain prose, with `inline code`, **bold** words and a [link](https://example.com). '.repeat(3),
    '',
    '- the first point, which is short',
    '- the second point, with a nested list:',
    '  - nested one',
    '  - nested two',
    '',
    '| Name | Value |',
    '|---|---|',
    `| part | ${n + 1} |`,
    '',
    '```ts',
    ...Array.from({ length: 12 }, (_, i) => `const value${i} = compute(${i}, 'part ${n + 1}') // step ${i}`),
    '```',
    ''
  ].join('\n')
).join('\n')

const SCENARIOS = {
  perf: [{ text: LONG_REPLY }],
  // Pi's read tool on chart.png in the cwd (an image block in the result), then a reply that is the prompt's text, so a
  // test can put any markdown image in it.
  images: [
    {
      text: 'Reading the chart.',
      tools: [
        {
          name: 'read',
          args: { path: 'chart.png' },
          effect: () => ({
            output: ['Read image file [image/png]'],
            details: undefined,
            images: [{ type: 'image', data: readFileSync('chart.png').toString('base64'), mimeType: 'image/png' }]
          })
        }
      ]
    },
    { fromPrompt: true }
  ],
  todo: [{ text: 'Planning the work.', tools: todoCalls() }, { text: 'Two of five done.' }],
  // Find in the conversation: the reply is the prompt's text; "needle" also sits in text the find bar must skip (the
  // collapsed thinking, the tool row's button and its collapsed output).
  find: [
    {
      thinking: 'A needle hidden in my thinking.',
      fromPrompt: true,
      tools: [{ name: 'bash', args: { command: 'echo needle' }, output: ['needle in the tool output'] }]
    },
    { text: 'The last needle.' }
  ],
  bigwrite: [
    {
      text: 'Writing a large file.',
      tools: [
        {
          name: 'write',
          args: { path: 'big.txt', content: BIG },
          effect: () => {
            writeFileSync('big.txt', BIG)
            return { output: ['Successfully wrote to big.txt'], details: undefined }
          }
        }
      ]
    },
    { text: 'Done writing big.txt.' }
  ],
  default: [
    {
      thinking: 'The user wants a short answer. I will check the folder first.',
      text: 'Hello from the fake Pi. Let me look at the folder.',
      tools: [{ name: 'bash', args: { command: 'ls' }, output: ['README.md', 'src'] }]
    },
    { text: 'All done: the folder has a README and a src directory.' }
  ],
  // A model that reads the prompt for a while, then thinks for many lines (the Working line, the live thought).
  ponder: [
    {
      wait: 150,
      thinking: Array.from({ length: 120 }, (_, i) => `Thinking step ${i + 1}: checking the next part of the plan.`).join('\n'),
      text: 'Done pondering.'
    }
  ],
  slow: [{ thinking: 'Taking my time.', text: Array.from({ length: 1000 }, (_, i) => `word${i}`).join(' ') }],
  md: [
    {
      thinking: 'I will answer in markdown and run the tests.',
      text: MARKDOWN,
      tools: [
        {
          name: 'bash',
          args: { command: 'npm test' },
          output: Array.from({ length: 60 }, (_, i) => `test ${i + 1} passed`)
        }
      ]
    },
    { text: 'All **60** tests pass.' }
  ],
  fail: [
    {
      text: 'Running a command that fails.',
      tools: [{ name: 'bash', args: { command: 'nope --version' }, output: ["'nope' is not recognized as a command"], isError: true }]
    },
    { text: 'That command does not exist.' }
  ],
  edit: [
    {
      text: 'Editing two files.',
      tools: [
        {
          name: 'edit',
          args: { path: 'README.md', edits: [{ oldText: 'Hello', newText: 'Hello, world' }] },
          effect: () => {
            // Real Pi 1.8: details { diff, patch }, patch from jsdiff with 4 lines of context.
            const before = existsSync('README.md') ? readFileSync('README.md', 'utf8') : '# Demo\n\nHello\n\nMore text.\n'
            const after = before.replace('Hello', 'Hello, world')
            writeFileSync('README.md', after)
            // Drop jsdiff's 'Index:' and '===' lines: Pi's patch has the ---/+++ file headers only.
            const full = createTwoFilesPatch('README.md', 'README.md', before, after, undefined, undefined, { context: 4 })
            const patch = full.split('\n').slice(2).join('\n')
            const diff = full.split('\n').slice(4).join('\n')
            return { output: ['Successfully replaced 1 block(s) in README.md.'], details: { diff, patch } }
          }
        },
        {
          name: 'write',
          args: { path: 'notes.txt', content: 'first line\nsecond line\n' },
          effect: () => {
            writeFileSync('notes.txt', 'first line\nsecond line\n')
            return { output: ['Successfully wrote to notes.txt'], details: undefined }
          }
        }
      ]
    },
    { text: 'Both files are updated.' }
  ],
  // Extension UI: each waits for the client's answer and echoes it (see `describe`).
  select: [uiTurn({ method: 'select', title: 'Allow bash: rm -rf build?', options: ['Allow once', 'Allow bash for this session', 'Deny'] })],
  confirm: [uiTurn({ method: 'confirm', title: 'Run the tests?', message: 'This runs npm test in the folder.' })],
  input: [uiTurn({ method: 'input', title: 'Branch name', placeholder: 'feature/…' })],
  editor: [uiTurn({ method: 'editor', title: 'Edit the commit message', prefill: 'Fix the greeting\n\nLonger text.' })],
  notify: [{ ui: { method: 'notify', message: 'Build finished with 2 warnings.', notifyType: 'warning' }, text: 'Sent a notification.' }],
  // A long run: a slow bash tool, then a `subagent` tool whose partial results stream (raise FAKE_PI_DELTA_MS to slow it).
  busy: [
    {
      thinking: 'This needs a build and a look around.',
      text: 'Building, then asking a scout.',
      tools: [
        { name: 'bash', args: { command: 'npm run build' }, output: Array.from({ length: 40 }, (_, i) => `build step ${i + 1}/40`) },
        {
          name: 'subagent',
          args: { agent: 'scout', task: 'Find the entry point' },
          output: Array.from({ length: 30 }, (_, i) => `scout: read file ${i + 1}`),
          detailsAt: subagentDetails('Find the entry point')
        }
      ]
    },
    { text: 'Built, and the scout found the entry point.' }
  ],
  // Pi dies mid-tool: after `crashAfter` lines it writes CRASH_STDERR to stderr and exits with code 3.
  crash: [
    {
      text: 'Building.',
      tools: [{ name: 'bash', args: { command: 'npm run build' }, output: Array.from({ length: 40 }, (_, i) => `build step ${i + 1}/40`), crashAfter: 5 }]
    },
    { text: 'Never sent.' }
  ]
}
const CRASH_STDERR = 'fatal: the fake Pi ran out of memory'

// ---- State
const state = {
  model: MODEL,
  thinkingLevel: 'medium',
  sessionName: undefined,
  sessionFile: undefined,
  messages: [],
  running: false,
  aborted: false,
  permissionLevel: undefined,
  autoCompaction: true,
  compacting: false,
  compacted: false, // 'pending' right after a compact (context use unknown), true once an assistant message follows
  steering: [], // queued { text, images }
  followUp: [],
  // The session as Pi keeps it: every entry (branches included), the current leaf, and the messages on its chain.
  entries: [],
  leafId: null
}
let nextCallId = 1
let nextEntryId = 1

/** Append a message entry under the current leaf, as Pi does, and keep it in the conversation. */
function addMessage(message) {
  const entry = { type: 'message', id: `m${process.pid}-${nextEntryId++}`, parentId: state.leafId, timestamp: new Date().toISOString(), message }
  state.entries.push(entry)
  state.leafId = entry.id
  state.messages.push(message)
}

/** The entries from the root to `id`. */
function chainTo(id) {
  const byId = new Map(state.entries.map((e) => [e.id, e]))
  const chain = []
  for (let e = byId.get(id); e && !chain.includes(e); e = byId.get(e.parentId)) chain.unshift(e)
  return chain
}

const textOf = (m) =>
  typeof m.content === 'string' ? m.content : m.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n')

/**
 * Fork and clone: Pi continues in a new session file holding `chain` (written now, so the sidebar lists it next to
 * the original). FAKE_PI_CANCEL_FORK=1: an extension cancels both.
 */
function continueIn(chain, kind) {
  const dir = state.sessionFile ? dirname(state.sessionFile) : join(process.env.PI_CODING_AGENT_SESSION_DIR ?? join(tmpdir(), 'fake-pi-sessions'), 'forks')
  mkdirSync(dir, { recursive: true })
  const id = `${kind}-${process.pid}-${nextEntryId++}`
  const file = join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}_${id}.jsonl`)
  const header = { type: 'session', version: 3, id, timestamp: new Date().toISOString(), cwd: process.cwd(), parentSession: state.sessionFile }
  writeFileSync(file, [header, ...chain].map((e) => JSON.stringify(e)).join('\n') + '\n')
  state.sessionFile = file
  state.entries = [...chain]
  state.leafId = chain.at(-1)?.id ?? null
  state.messages = chain.filter((e) => e.type === 'message').map((e) => e.message)
  state.sessionName = undefined
}

const out = (record) => process.stdout.write(JSON.stringify(record) + '\n')
const respond = (cmd, data, extra = {}) =>
  out({ id: cmd.id, type: 'response', command: cmd.type, success: true, ...(data === undefined ? {} : { data }), ...extra })
const fail = (cmd, error) => out({ id: cmd.id, type: 'response', command: cmd.type, success: false, error })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const zeroUsage = () => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
})

class Aborted extends Error {}
async function tick() {
  await sleep(DELTA_MS)
  if (state.aborted) throw new Aborted()
}

async function streamAssistant(turn) {
  const usage = zeroUsage()
  const message = {
    role: 'assistant',
    content: [],
    api: MODEL.api,
    provider: MODEL.provider,
    model: MODEL.id,
    usage,
    stopReason: 'pending',
    timestamp: Date.now()
  }
  out({ type: 'message_start', message: structuredClone(message) })
  const update = (assistantMessageEvent) => out({ type: 'message_update', usage, assistantMessageEvent })
  try {
    if (turn.thinking) {
      const i = message.content.length
      message.content.push({ type: 'thinking', thinking: turn.thinking })
      update({ type: 'thinking_start', contentIndex: i })
      // One delta per line (a one-line thought is one delta), a tick apart, like a model thinking out loud.
      for (const line of turn.thinking.split(/(?<=\n)/)) {
        update({ type: 'thinking_delta', contentIndex: i, delta: line })
        await tick()
      }
      update({ type: 'thinking_end', contentIndex: i, content: turn.thinking })
    }
    if (turn.text) {
      const i = message.content.length
      const block = { type: 'text', text: '' }
      message.content.push(block)
      update({ type: 'text_start', contentIndex: i })
      const words = turn.text.split(/(?<= )/)
      for (const w of words) {
        block.text += w
        usage.output += 1
        usage.totalTokens += 1
        update({ type: 'text_delta', contentIndex: i, delta: w })
        await tick()
      }
      update({ type: 'text_end', contentIndex: i, content: turn.text })
    }
    for (const tool of turn.tools ?? []) {
      const i = message.content.length
      const toolCall = { type: 'toolCall', id: `call_${nextCallId++}`, name: tool.name, arguments: tool.args }
      message.content.push(toolCall)
      update({ type: 'toolcall_start', contentIndex: i, id: toolCall.id, toolName: tool.name })
      update({ type: 'toolcall_delta', contentIndex: i, delta: JSON.stringify(tool.args) })
      update({ type: 'toolcall_end', contentIndex: i, toolCall })
    }
  } catch (e) {
    message.stopReason = 'aborted'
    out({ type: 'message_end', message })
    addMessage(message)
    throw e
  }
  usage.input = 100
  usage.totalTokens = usage.input + usage.output
  message.stopReason = turn.tools ? 'toolUse' : 'stop'
  out({ type: 'message_end', message })
  addMessage(message)
  if (state.compacted === 'pending') state.compacted = true
  return message
}

async function runTool(toolCall, tool) {
  const { id: toolCallId, name: toolName, arguments: args } = toolCall
  const isError = tool.isError === true
  const started = Date.now()
  out({ type: 'tool_execution_start', toolCallId, toolName, args })
  const { output: lines, details, images = [] } = tool.effect ? tool.effect() : { output: tool.output, details: {} }
  const text = (n) => ({
    content: [{ type: 'text', text: lines.slice(0, n).join('\n') }, ...images],
    details: tool.detailsAt ? tool.detailsAt(n, lines.length) : details
  })
  for (let n = 1; n < lines.length; n++) {
    out({ type: 'tool_execution_update', toolCallId, toolName, args, partialResult: text(n) })
    await tick()
    if (n === tool.crashAfter) {
      // The pause lets the app read stderr before it sees the exit.
      process.stderr.write(`${CRASH_STDERR}\n`, () => setTimeout(() => process.exit(3), 200))
      await new Promise(() => {}) // never resumes
    }
  }
  await tick()
  const result = text(lines.length)
  out({ type: 'tool_execution_end', toolCallId, toolName, result, isError, durationMs: Date.now() - started })
  const msg = { role: 'toolResult', toolCallId, toolName, ...result, isError, timestamp: Date.now() }
  out({ type: 'message_start', message: msg })
  out({ type: 'message_end', message: msg })
  addMessage(msg)
}

const emitQueue = () =>
  out({ type: 'queue_update', steering: state.steering.map((q) => q.text), followUp: state.followUp.map((q) => q.text) })

// Images as Pi's ImageContent; anything else in `images` is dropped.
const imagesOf = (cmd) =>
  (Array.isArray(cmd.images) ? cmd.images : [])
    .filter((i) => i && i.type === 'image' && typeof i.data === 'string' && typeof i.mimeType === 'string')
    .map(({ data, mimeType }) => ({ type: 'image', data, mimeType }))
const imageNote = (images) =>
  `${images.length} image${images.length === 1 ? '' : 's'} (${images.map((i) => `${i.mimeType}, ${Buffer.from(i.data, 'base64').length} bytes`).join('; ')})`

// Answers to extension UI dialogs, by request id.
const uiAnswers = new Map()
let nextUiId = 1
async function extensionUi(request) {
  const id = `ui_${nextUiId++}`
  out({ type: 'extension_ui_request', id, ...request })
  if (!DIALOGS.has(request.method)) return undefined
  while (!uiAnswers.has(id)) await tick()
  const answer = uiAnswers.get(id)
  uiAnswers.delete(id)
  return answer
}

function userMessage(text, images = []) {
  const content = images.length ? [{ type: 'text', text }, ...images] : text
  const user = { role: 'user', content, timestamp: Date.now() }
  out({ type: 'message_start', message: user })
  out({ type: 'message_end', message: user })
  addMessage(user)
}

async function run(prompt, images) {
  const name = Object.keys(SCENARIOS).find((k) => prompt.startsWith(`${k}:`))
  state.running = true
  state.aborted = false
  out({ type: 'agent_start' })
  userMessage(prompt, images)
  let aborted = false
  try {
    const turns = name
      ? SCENARIOS[name].map((t) => (t.fromPrompt ? { ...t, text: prompt.slice(name.length + 1).trim() } : t))
      : prompt.startsWith('model:')
        ? [{ text: `Answered by ${state.model.id}.` }]
        : images.length
        ? [{ text: `I received ${imageNote(images)}.` }]
        : [...SCENARIOS.default]
    while (turns.length) {
      let turn = turns.shift()
      out({ type: 'turn_start' })
      // `wait`: ticks with nothing streamed, like a model reading a long prompt.
      for (let n = 0; n < (turn.wait ?? 0); n++) await tick()
      if (turn.ui) {
        const answer = await extensionUi(turn.ui)
        if (answer) turn = { ...turn, text: turn.reply(answer) }
      }
      const message = await streamAssistant(turn)
      const calls = message.content.filter((b) => b.type === 'toolCall')
      for (const [i, tool] of (turn.tools ?? []).entries()) await runTool(calls[i], tool)
      out({ type: 'turn_end', message, toolResults: [] })
      // Deliver steering after the turn, follow-ups once the scenario is done; each gets a short reply.
      const queue = state.steering.length ? state.steering : turns.length ? [] : state.followUp
      if (queue.length) {
        const { text, images: queued } = queue.shift()
        emitQueue()
        userMessage(text, queued)
        turns.unshift({ text: `Noted: ${text}` + (queued.length ? ` (with ${imageNote(queued)})` : '') })
      }
    }
  } catch (e) {
    if (!(e instanceof Aborted)) throw e
    aborted = true
  }
  out({ type: 'agent_end', messages: [], willRetry: false })
  state.running = false
  out({ type: 'agent_settled', aborted })
}

// Like Pi: malformed lines are skipped; the messages are those on the parent chain from the last entry; the name is
// the latest session_info anywhere in the file.
function loadSession(path) {
  const entries = []
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    try {
      const e = JSON.parse(line)
      if (e && typeof e === 'object' && e.id) entries.push(e)
    } catch {
      // malformed or blank line
    }
  }
  state.entries = entries
  state.leafId = entries.at(-1)?.id ?? null
  state.messages = chainTo(state.leafId)
    .filter((e) => e.type === 'message')
    .map((e) => e.message)
  state.sessionName = entries.filter((e) => e.type === 'session_info').at(-1)?.name
}

let current = Promise.resolve()

const handlers = {
  prompt(cmd) {
    const message = String(cmd.message ?? '')
    // The bundled permissions extension's command: handled at once, even while streaming, adds nothing.
    const level = /^\/opm-permissions\s+(\S+)/.exec(message)
    if (level) {
      state.permissionLevel = level[1]
      return respond(cmd, { disposition: 'handled' })
    }
    if (state.running) return fail(cmd, 'Agent is streaming; specify streamingBehavior.')
    respond(cmd, { disposition: 'started' })
    current = run(message, imagesOf(cmd))
  },
  extension_ui_response(cmd) {
    uiAnswers.set(String(cmd.id), cmd) // no response line, like Pi
  },
  async abort(cmd) {
    state.aborted = true
    await current
    respond(cmd) // like Pi, abort leaves the queue alone; clients send clear_queue first

  },
  clear_queue(cmd) {
    const data = { steering: state.steering.map((q) => q.text), followUp: state.followUp.map((q) => q.text) }
    state.steering = []
    state.followUp = []
    emitQueue()
    respond(cmd, data)
  },
  steer(cmd) {
    state.steering.push({ text: String(cmd.message ?? ''), images: imagesOf(cmd) })
    emitQueue() // before the answer, like Pi
    respond(cmd, { disposition: 'queued' })
  },
  follow_up(cmd) {
    state.followUp.push({ text: String(cmd.message ?? ''), images: imagesOf(cmd) })
    emitQueue() // before the answer, like Pi
    respond(cmd, { disposition: 'queued' })
  },
  // Resume: a path containing "missing" fails, one containing "cancel" is cancelled (as an extension would).
  switch_session(cmd) {
    const path = String(cmd.sessionPath ?? '')
    if (path.includes('missing')) return fail(cmd, `Session file not found: ${path}`)
    if (path.includes('cancel')) return respond(cmd, { cancelled: true })
    state.sessionFile = path
    if (existsSync(path)) loadSession(path)
    respond(cmd, { cancelled: false })
  },
  get_state(cmd) {
    // FAKE_PI_EAGER_SESSION=1: a new (not resumed) session writes a header-only file before any message, as a Pi
    // that persisted early would. Real Pi writes nothing until the conversation starts.
    if (process.env.FAKE_PI_EAGER_SESSION && process.env.PI_CODING_AGENT_SESSION_DIR && !state.sessionFile) {
      const dir = join(process.env.PI_CODING_AGENT_SESSION_DIR, 'eager') // one folder per cwd in real Pi; one here
      mkdirSync(dir, { recursive: true })
      state.sessionFile = join(dir, `fake-${process.pid}.jsonl`)
      const header = { type: 'session', version: 3, id: `fake-${process.pid}`, timestamp: new Date().toISOString(), cwd: process.cwd() }
      writeFileSync(state.sessionFile, JSON.stringify(header) + '\n')
    }
    respond(cmd, {
      model: state.model,
      thinkingLevel: state.thinkingLevel,
      isStreaming: state.running,
      isCompacting: state.compacting,
      steeringMode: 'one-at-a-time',
      followUpMode: 'one-at-a-time',
      sessionId: 'fake-session',
      ...(state.sessionFile ? { sessionFile: state.sessionFile } : {}),
      ...(state.sessionName ? { sessionName: state.sessionName } : {}),
      autoCompactionEnabled: state.autoCompaction,
      messageCount: state.messages.length,
      pendingMessageCount: 0
    })
  },
  get_messages(cmd) {
    respond(cmd, { messages: state.messages })
  },
  get_available_models(cmd) {
    respond(cmd, { models: MODELS })
  },
  set_model(cmd) {
    const model = MODELS.find((m) => m.provider === cmd.provider && m.id === cmd.modelId)
    if (!model) return fail(cmd, `Model not found: ${cmd.provider}/${cmd.modelId}`)
    state.model = model
    respond(cmd, state.model)
  },
  set_thinking_level(cmd) {
    state.thinkingLevel = String(cmd.level)
    respond(cmd)
    out({ type: 'thinking_level_changed', level: state.thinkingLevel })
  },
  get_available_thinking_levels(cmd) {
    respond(cmd, { levels: ['off', 'minimal', 'low', 'medium', 'high'] })
  },
  set_session_name(cmd) {
    state.sessionName = String(cmd.name)
    respond(cmd)
    out({ type: 'session_info_changed', name: state.sessionName })
  },
  get_session_stats(cmd) {
    respond(cmd, {
      sessionId: 'fake-session',
      userMessages: state.messages.filter((m) => m.role === 'user').length,
      assistantMessages: state.messages.filter((m) => m.role === 'assistant').length,
      toolCalls: state.messages.filter((m) => m.role === 'assistant').flatMap((m) => m.content.filter((b) => b.type === 'toolCall')).length,
      toolResults: state.messages.filter((m) => m.role === 'toolResult').length,
      totalMessages: state.messages.length,
      ...stats()
    })
  },
  // Commands from two extensions (each under its short name and its opm- alias), a prompt template and a skill, as
  // Pi lists them.
  get_commands(cmd) {
    // Loaded with --extension, as the app does.
    const ext = (file) => ({ path: fileURLToPath(new URL(`../../resources/pi-extensions/${file}`, import.meta.url)), source: 'cli', scope: 'temporary', origin: 'top-level' })
    respond(cmd, {
      commands: [
        { name: 'permissions', description: 'Set the permission level', source: 'extension', sourceInfo: ext('opm-permissions.ts') },
        { name: 'opm-permissions', description: 'Set the permission level', source: 'extension', sourceInfo: ext('opm-permissions.ts') },
        { name: 'undo', description: 'Put back the files the last run changed', source: 'extension', sourceInfo: ext('opm-undo.ts') },
        { name: 'opm-undo', description: 'Put back the files the last run changed', source: 'extension', sourceInfo: ext('opm-undo.ts') },
        {
          name: 'fix-tests',
          description: 'Fix failing tests',
          source: 'prompt',
          sourceInfo: { path: join(process.cwd(), '.pi', 'agent', 'prompts', 'fix-tests.md'), source: 'local', scope: 'project', origin: 'top-level' }
        },
        {
          name: 'skill:review',
          description: 'Review a diff',
          source: 'skill',
          sourceInfo: { path: join(homedir(), '.pi', 'agent', 'skills', 'review', 'SKILL.md'), source: 'local', scope: 'user', origin: 'top-level' }
        }
      ]
    })
  },
  get_fork_messages(cmd) {
    const users = chainTo(state.leafId).filter((e) => e.type === 'message' && e.message.role === 'user')
    respond(cmd, { messages: users.map((e) => ({ entryId: e.id, text: textOf(e.message) })) })
  },
  fork(cmd) {
    if (state.running) return fail(cmd, 'Cannot fork while the agent is running.')
    const chain = chainTo(state.leafId)
    const at = chain.findIndex((e) => e.id === cmd.entryId)
    if (at === -1 || chain[at].message?.role !== 'user') return fail(cmd, `Entry not found: ${cmd.entryId}`)
    if (process.env.FAKE_PI_CANCEL_FORK === '1') return respond(cmd, { cancelled: true })
    const text = textOf(chain[at].message)
    continueIn(chain.slice(0, at), 'fork')
    respond(cmd, { text, cancelled: false })
  },
  clone(cmd) {
    if (state.running) return fail(cmd, 'Cannot clone while the agent is running.')
    if (process.env.FAKE_PI_CANCEL_FORK === '1') return respond(cmd, { cancelled: true })
    continueIn(chainTo(state.leafId), 'clone')
    respond(cmd, { cancelled: false })
  },
  // Every entry under its parent; the leaf is the current point.
  get_tree(cmd) {
    const nodes = new Map(state.entries.map((e) => [e.id, { entry: e, children: [] }]))
    const tree = []
    for (const n of nodes.values()) (nodes.get(n.entry.parentId)?.children ?? tree).push(n)
    respond(cmd, { tree, leafId: state.leafId })
  },
  get_last_assistant_text(cmd) {
    const last = [...state.messages].reverse().find((m) => m.role === 'assistant' && textOf(m).trim())
    respond(cmd, { text: last ? textOf(last) : null })
  },
  export_html(cmd) {
    const path = String(cmd.outputPath ?? join(process.cwd(), 'session.html'))
    const body = state.messages.map((m) => `<p>${m.role}: ${textOf(m)}</p>`).join('\n')
    writeFileSync(path, `<!doctype html><title>${state.sessionName ?? 'Session'}</title>\n${body}\n`)
    respond(cmd, { path })
  },
  set_auto_compaction(cmd) {
    state.autoCompaction = cmd.enabled === true
    respond(cmd)
  },
  // Manual compaction: compaction_start, about 1 s, compaction_end, then the response (Pi answers when it's done).
  async compact(cmd) {
    if (state.running) return fail(cmd, 'Cannot compact while the agent is running.')
    const before = stats().contextUsage.tokens ?? 0
    state.compacting = true
    out({ type: 'compaction_start', reason: 'manual' })
    await sleep(Number(process.env.FAKE_PI_COMPACT_MS ?? 1000))
    state.compacting = false
    state.compacted = 'pending'
    const result = { summary: 'The user and the fake Pi talked.', firstKeptEntryId: 'fake-entry', tokensBefore: before, estimatedTokensAfter: 3200, details: {} }
    out({ type: 'compaction_end', reason: 'manual', result, aborted: false, willRetry: false })
    respond(cmd, result)
  }
}

// Token stats: zero until an assistant message exists, then fixed numbers. Like Pi, right after a compact the
// context use is null until the next assistant message, then it is smaller.
function stats() {
  const used = state.messages.some((m) => m.role === 'assistant')
  const tokens = used ? { input: 12000, output: 3400, cacheRead: 8000, cacheWrite: 0, total: 23400 } : { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
  const context = !used ? 0 : state.compacted === 'pending' ? null : state.compacted ? 3200 : 15400
  const percent = context === null ? null : Math.round((context / MODEL.contextWindow) * 1000) / 10
  return { tokens, cost: 0, contextUsage: { tokens: context, contextWindow: MODEL.contextWindow, percent } }
}

function handle(line) {
  let cmd
  try {
    cmd = JSON.parse(line)
  } catch (e) {
    return out({ type: 'response', command: 'parse', success: false, error: `Failed to parse command: ${e.message}` })
  }
  // FAKE_PI_COMMAND_LOG: append each command's type there, so tests can check what the app sent.
  if (process.env.FAKE_PI_COMMAND_LOG) appendFileSync(process.env.FAKE_PI_COMMAND_LOG, `${cmd.type}\n`)
  // FAKE_PI_MESSAGE_LOG: append each prompt/steer/follow_up as a JSON line { type, message }, with
  // the data of its images as `images` if it has any.
  // A compact's instructions are logged the same way, as its message.
  if (process.env.FAKE_PI_MESSAGE_LOG && cmd.type === 'compact' && typeof cmd.customInstructions === 'string') {
    appendFileSync(process.env.FAKE_PI_MESSAGE_LOG, `${JSON.stringify({ type: cmd.type, message: cmd.customInstructions })}\n`)
  }
  if (process.env.FAKE_PI_MESSAGE_LOG && typeof cmd.message === 'string') {
    appendFileSync(process.env.FAKE_PI_MESSAGE_LOG, `${JSON.stringify({ type: cmd.type, message: cmd.message, images: cmd.images?.length ? cmd.images.map((i) => i.data) : undefined })}\n`)
  }
  const h = handlers[cmd.type]
  if (!h) return fail(cmd, `Unknown command: ${cmd.type}`)
  h(cmd)
}

// `--version` answers like Pi's CLI (main/env runs OPM_PI_BIN plus --version).
if (process.argv.includes('--version')) {
  process.stdout.write('1.8.0-fake\n')
  process.exit(0)
}
// FAKE_PI_HUNG=1: a Pi that never answers and ignores stdin EOF (only a kill ends it).
// FAKE_PI_PID_FILE: write this process's pid there, so tests can check it is gone.
if (process.env.FAKE_PI_PID_FILE) writeFileSync(process.env.FAKE_PI_PID_FILE, String(process.pid))
if (process.env.FAKE_PI_HUNG === '1') {
  process.stdin.resume()
  setInterval(() => {}, 1 << 30)
} else {
  listen()
}

function listen() {
  // Strict LF framing on stdin too.
  let buf = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => {
    buf += chunk
    let nl
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl).replace(/\r$/, '')
      buf = buf.slice(nl + 1)
      if (line.trim()) handle(line)
    }
  })
  process.stdin.on('end', () => {
    state.aborted = true
    current.finally(() => process.exit(0))
  })
}
process.stderr.write(`fake-pi ready in ${process.cwd()}\n`)
