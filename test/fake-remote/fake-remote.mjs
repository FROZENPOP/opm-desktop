#!/usr/bin/env node
// A stand-in for OPM Desktop's remote-control server (ARCHITECTURE.md v13, src/shared/remote.ts), for the iPhone app's
// simulator runs and UI tests. It speaks the protocol from the fixtures in ./fixtures on 127.0.0.1 only.
//
//   node test/fake-remote/fake-remote.mjs
//
// Environment:
//   FAKE_REMOTE_PORT          WebSocket port (default 47615)
//   FAKE_REMOTE_CONTROL_PORT  HTTP control port (default 47616)
//   FAKE_REMOTE_SPEED         multiplies every delay (default 1; 0.1 plays ten times faster)
//   FAKE_REMOTE_PLATFORM      windows: a Windows computer from the start, as /platform below
//   FAKE_REMOTE_BIG           1 adds session s-big: 400 items and endless fast streaming, for scrolling tests
//
// First line on stdout: {"ready":true,"port":…,"control":…,"code":"<pairing code JSON>"}.
//
// Pairing codes: `fixture-code` is allowed after FAKE_REMOTE_ALLOW_MS (default 600), `expired-code` gets code-expired,
// `denied-code` gets denied. The token it hands out is replies.json's.
//
// Control (HTTP on 127.0.0.1, POST unless noted):
//   /drop                 cuts every connection without a close frame (a lost network)
//   /down?ms=N            cuts every connection and refuses new ones for N ms (or until /up)
//   /up                   accepts connections again
//   /close?code=N         closes every connection with code N (4001 unauthorized, 4002 removed, 4003 off)
//   /protocol?v=N         the protocol this computer speaks from now on
//   /end?session=ID       the session ends (an `ended` push)
//   /restart              the computer's app restarted: cuts every connection; session, folder and dialog ids are new
//                         (s-1 becomes s-1-r1, then s-1-r2) and an old one answers not-found
//   /newphone             whoever pairs or connects from now on is another phone to it: it knows none of the keys from before
//   /renumber?session=ID  the session keeps its id but starts over: a new epoch, new item ids; cuts every connection
//   /goon?session=ID      the session goes on in another conversation, as after `/new` or Clone; ms=N: the phones get
//                         its snapshot N ms after that
//   /remove?session=ID    the session is gone from the computer while the app runs on: no longer listed, not-found
//   /fail?t=TYPE&code=C&message=M  the next request of that type fails, with `failed` and "Pi stopped responding. Try
//                         again in a moment." unless told otherwise
//   /lose?t=TYPE&done=1   cuts the connection instead of answering the next request of that type, after doing it
//                         (times=2: the next two)
//                         (done=1) or without doing it (done=0)
//   /ask?session=ID       Pi asks something: the body is a RemoteDialog as JSON. The session runs meanwhile
//   /settle?session=ID&dialog=ID  the question was answered on the computer; without `dialog`, the oldest one
//   /swap?session=ID      the oldest question is answered on the computer and the body's is asked, in one update
//   /reask?session=ID     the oldest question asks something else under the same id: the body, without its id
//   /drop, /ask, /settle, /swap and /reask take ms=N: it happens N ms from now
//   /platform?v=windows   a Windows computer from now on: its name, paths, commands and output (windows.mjs), under the
//                         same ids; cuts every connection. Until /reset
//   /scene?v=NAME         another computer until /reset: `managed` (archived sessions), `shop` (Windows), `subagents`
//                         (scenes.mjs); cuts every connection
//   /long?n=N             a finished subagent's result has N paragraphs
//   /image?id=ID          an image's file from now on: the body, { mimeType, data }, data as base64. Those of sent messages
//                         are there by themselves
//   /changes              what every session changed from now on: the body, { files }
//   /model?session=S&id=M the session's model is changed on the computer
//   /old                  an OPM Desktop that lists no `features`, which the app refuses; cuts every connection
//   /put?session=ID       the body, a list of ops, happens in the session. A tool's `startedAgo` (seconds) becomes its
//                         `startedAt`
//   /folder?id=ID         the folder's name and path from now on: the body, { name, path }
//   /title?session=ID     the session's title from now on, as it is: the body, { title }
//   /hold?session=ID      its queued messages wait until it is stopped
//   /queue?session=ID&text=T  another phone queues a message; without T one of photos only
//   /halt?session=ID      the computer's window stops the session
//   /take?session=ID      the first of its queued messages is taken up now, without an answer
//   /pulse?session=ID&ms=N  its state changes every N ms until /reset: the model's speed, as in a real run
//   /clock?ms=N           the computer's clock is N ms ahead
//   /models?n=N           the computer has N models
//   /slow?t=TYPE&ms=N     every request of that type is answered N ms late from now on (start: the session comes then)
//   /reset                everything back to the start
//   GET /requests         every request received, as JSON, oldest first; `at` is when, in milliseconds
//   GET /asked            when each question was last asked, by its id, in the same milliseconds
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { WebSocketServer } from 'ws'
import { scenes } from './scenes.mjs'
import * as windows from './windows.mjs'

const here = new URL('./fixtures/', import.meta.url)
const fixture = (name) => JSON.parse(readFileSync(new URL(name, here), 'utf8'))
const live = readFileSync(new URL('live.jsonl', here), 'utf8')
  .split('\n')
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l))

const PORT = Number(process.env.FAKE_REMOTE_PORT ?? 47615)
const CONTROL_PORT = Number(process.env.FAKE_REMOTE_CONTROL_PORT ?? 47616)
const SPEED = Number(process.env.FAKE_REMOTE_SPEED ?? 1)
const ALLOW_MS = Number(process.env.FAKE_REMOTE_ALLOW_MS ?? 600)
const REPLAY = 2000
const SNAPSHOT_ITEMS = 200
const COMMAND = /^\/[^\s/]+(\s|$)/
// Every kind of leading white space and invisible character, as main trims them.
const LEADING = /^[\s\p{Cc}\p{Cf}]+/u

const FEATURES = ['manage', 'subagents', 'messageKeys']
const KEY = /^[A-Za-z0-9_-]{16,64}$/
/** The list goes out a moment after a change, as main's does. */
const LIST_MS = 250

const later = (ms, fn) => setTimeout(fn, Math.max(0, ms * SPEED))

let replies
let platform
let protocol
let sims
let requests
let asked
let epochCounter = 0
let restarts = 0
let runs // how often each session started over
let moves // how often each session went on in another conversation
let conversations // which conversation each epoch showed, also of those that are over
let failNext
let images // by id: { mimeType, data }
let long = 0 // paragraphs in a finished subagent's result
let loseNext
let slow
let started // sessions started from the phone
let scene
let clock // how far the computer's clock is ahead, in ms
let deleted // sessions a phone deleted: asking again answers ok
let fates // what became of each message that came with a key
const pendingControls = new Set()

function reset() {
  for (const sim of sims?.values() ?? []) stopTimers(sim)
  replies = fixture('replies.json')
  protocol = 1
  requests = []
  asked = {}
  restarts = 0
  runs = {}
  moves = {}
  conversations = new Map()
  failNext = new Map()
  loseNext = new Map()
  slow = new Map()
  long = 0
  images = new Map()
  started = []
  scene = {}
  clock = 0
  deleted = new Set()
  fates = new Map()
  replies.hello.computer.features = replies.pair.computer.features = FEATURES
  Object.assign(replies.sessions.sessions[0], { waitingFor: 'approval' })
  for (const t of pendingControls) clearTimeout(t)
  pendingControls.clear()
  sims = new Map()
  platform = 'mac'
  if (process.env.FAKE_REMOTE_PLATFORM === 'windows') becomeWindows()
  if (process.env.FAKE_REMOTE_BIG === '1') {
    replies.sessions.sessions.unshift({
      id: 's-big', title: 'A long session', folder: 'notes-site', updatedAt: Date.now(), open: true, status: 'running', waiting: 0, activity: 'writing'
    })
  }
}

function becomeWindows() {
  platform = 'windows'
  replies.hello.computer = replies.pair.computer = { ...windows.computer, features: FEATURES }
  const lastUsed = replies.folders.folders[0].lastUsed
  replies.folders.folders = windows.folders.map((f, i) => ({ ...f, lastUsed: lastUsed - i * 86_400_000 }))
  for (const s of replies.sessions.sessions) {
    if (!windows.sessions[s.id]) continue
    delete s.activity
    Object.assign(s, windows.sessions[s.id])
  }
}

function setScene(name) {
  scene = structuredClone(scenes[name])
  if (!scene) throw new Error(`Scenes: ${Object.keys(scenes).join(', ')}`)
  if (scene.windows) becomeWindows()
  replies.sessions.sessions = scene.sessions.map(({ ago, ...s }) => ({ ...s, updatedAt: Date.now() - ago * 60_000 }))
}

/** The computer's own clock. */
const now = () => Date.now() + clock

const began = (item) => {
  if (item?.startedAgo === undefined) return item
  const { startedAgo, ...rest } = item
  return { ...rest, startedAt: now() - startedAgo * 1000 }
}

// ---- Sessions: one simulation per session, shared by every connection, running whether or not a phone watches.

/** The id without the run of the app it belongs to: s-1-r2 is the fixtures' s-1. */
const baseId = (id) => id.replace(/-r\d+$/, '')

/** A new run of the app hands out new ids for everything the phone can name. */
function renameIds() {
  const next = (id) => `${baseId(id)}-r${restarts}`
  for (const s of replies.sessions.sessions) s.id = next(s.id)
  for (const f of replies.folders.folders) f.id = next(f.id)
  replies.start.session = next(replies.start.session)
}

const MOVED = 'The session went on in another conversation before this message reached Pi, so it wasn’t sent.'

function newSim(id) {
  const base = baseId(id)
  const run = restarts + (runs[id] ?? 0)
  const meta = replies.sessions.sessions.find((s) => s.id === id)
  const own = scene.snapshots?.[base]
  const snap = own ? {
    items: structuredClone(own.items).map(began), dialogs: own.dialogs ?? [], epoch: `e-${base}`,
    state: { title: meta.title, folder: meta.folder, status: meta.status, model: replies.models.models[0], queue: { steering: [], followUp: [] }, tokensPerSecond: 41 }
  } : base === 's-1' && platform === 'mac' ? fixture('snapshot-live.json') : base === 's-2' ? fixture('snapshot-approval.json') : null
  if (snap && !own && platform === 'windows') {
    Object.assign(snap, { items: structuredClone(windows.items), dialogs: [windows.approval] })
    Object.assign(snap.state, { title: meta.title, folder: meta.folder })
  }
  const sim = {
    id,
    epoch: snap && !run ? snap.epoch : `e-${id}-${++epochCounter}`,
    seq: 0,
    state: snap?.state ?? {
      title: meta.title, folder: meta.folder, status: meta.status === 'running' ? 'running' : 'idle',
      model: replies.models.models[0], queue: { steering: [], followUp: [] }
    },
    items: snap?.items ?? [],
    gone: new Set(),
    dialogs: (snap?.dialogs ?? []).map((d) => (restarts ? { ...d, id: `${d.id}-r${restarts}` } : d)),
    buffer: [],
    timers: new Set(),
    streaming: null,
    started: false,
    /** What waits, beside the texts of `state.queue`: the message's key, if the phone sent it, and its photos. */
    line: { steering: [], followUp: [] }
  }
  conversations.set(sim.epoch, moves[id] ?? 0)
  if (moves[id]) {
    Object.assign(sim, { items: [{ id: `${id}-m${moves[id]}`, kind: 'user', text: 'Another conversation in this session', images: [] }], dialogs: [] })
    Object.assign(sim.state, { status: 'idle', queue: { steering: [], followUp: [] } })
  } else if (base === 's-big') {
    for (let i = 0; i < 400; i++) sim.items.push(bigItem(i, run))
  } else if (!snap && !started.includes(id)) {
    sim.items.push({ id: `${id}-u1`, kind: 'user', text: meta.title, images: [] })
    sim.items.push({ id: `${id}-t1`, kind: 'text', markdown: 'Done. Everything it asked for is in place, and the tests pass.' })
  }
  return sim
}

function bigItem(i, run) {
  const id = run ? `b${run}-${i}` : `b-${i}`
  if (i % 10 === 0) return { id, kind: 'user', text: `Question number ${i / 10 + 1}: what changed in step ${i}?`, images: [] }
  if (i % 10 === 3) return { id, kind: 'tool', name: 'bash', title: `npm test -- step ${i}`, state: 'done', seconds: 1.4, output: `✓ step ${i}\n` }
  if (i % 10 === 5) return { id, kind: 'thinking', text: `Thinking about step ${i}.`, seconds: 3 }
  return {
    id, kind: 'text',
    markdown: `### Step ${i}\n\nThe change in **step ${i}** keeps \`windChill()\` honest:\n\n- it reads the input\n- it checks the range\n\n\`\`\`ts\nexport const step${i} = (x: number) => x * ${i} // a fairly long line that has to scroll sideways on a phone\n\`\`\``
  }
}

function sim(id) {
  if (!sims.has(id)) sims.set(id, newSim(id))
  return sims.get(id)
}

function stopTimers(s) {
  for (const t of s.timers) clearTimeout(t)
  s.timers.clear()
  s.streaming = null
}

function schedule(s, ms, fn) {
  const t = later(ms, () => {
    s.timers.delete(t)
    fn()
  })
  s.timers.add(t)
}

/** Applies ops to the simulation the way the phone should, numbers them and sends them to whoever watches. */
function emit(s, ops) {
  for (const op of ops) {
    if (op.op === 'put') {
      // A copy: later appends change the item, never the update already sent and kept for replay.
      const item = structuredClone(op.item)
      const i = s.items.findIndex((it) => it.id === item.id)
      if (i >= 0) s.items[i] = item
      else s.items.push(item)
    } else if (op.op === 'append') {
      const it = s.items.find((x) => x.id === op.id)
      if (it?.kind === 'text') it.markdown += op.text
      else if (it?.kind === 'thinking') it.text += op.text
      else if (it?.kind === 'tool') it.output = (it.output ?? '') + op.text
    } else if (op.op === 'drop') s.items = s.items.filter((it) => it.id !== op.id)
    else if (op.op === 'state') s.state = op.state
    else if (op.op === 'dialog') {
      s.dialogs = [...s.dialogs.filter((d) => d.id !== op.dialog.id), op.dialog]
      asked[op.dialog.id] = Date.now()
    }
    else if (op.op === 'dialogGone') {
      s.dialogs = s.dialogs.filter((d) => d.id !== op.id)
      s.gone.add(op.id)
    }
  }
  const msg = { t: 'update', session: s.id, epoch: s.epoch, seq: ++s.seq, ops }
  s.buffer.push(msg)
  if (s.buffer.length > REPLAY) s.buffer.shift()
  for (const c of conns) if (c.watching === s.id) c.send(msg)
  if (ops.some((o) => ['state', 'dialog', 'dialogGone'].includes(o.op))) touchSession(s)
}

function touchSession(s) {
  const row = replies.sessions.sessions.find((x) => x.id === s.id)
  if (!row) return
  row.status = s.state.status
  row.open = true
  row.title = s.state.title
  row.updatedAt = Date.now()
  row.waiting = s.dialogs.length
  if (s.state.status !== 'running') delete row.activity
  else delete row.ended
  delete row.waitingFor
  if (s.dialogs.length) Object.assign(row, waitingLine(s.dialogs[0]))
  pushSessions()
}

/** What a session waits for, in the words of the list. */
function waitingLine(d) {
  const [, tool, subject] = /^Allow (\w+): ([\s\S]*)$/.exec(d.title) ?? []
  const one = (t) => t.replace(/\s+/g, ' ').slice(0, 100)
  if (!tool || d.kind !== 'select') return { waitingFor: 'question', activity: one(d.title) }
  return { waitingFor: 'approval', activity: one(`wants to ${/^(bash|powershell)$/.test(tool) ? 'run' : tool} ${subject}`) }
}

const rowOf = (id) => replies.sessions.sessions.find((s) => s.id === id)
/** The session's Pi goes, and whoever watches hears why. */
function close(id, message) {
  forget(id)
  runs[id] = (runs[id] ?? 0) + 1
  for (const c of conns) {
    if (c.watching !== id) continue
    c.watching = null
    c.send({ t: 'ended', session: id, message })
  }
}

/** The questions of a run: asked, and answered on either side. */
function ask(s, dialog) {
  emit(s, [{ op: 'dialog', dialog }, { op: 'state', state: { ...s.state, status: 'running' } }])
}

/** What Pi does with an answer from the phone. The last one ends the run. */
function afterAnswer(s, dialog, a) {
  const said = 'value' in a ? a.value : 'confirmed' in a ? (a.confirmed ? 'yes' : 'no') : 'cancelled'
  const [, tool, command] = /^Allow (bash|powershell): ([\s\S]*)$/.exec(dialog.title) ?? []
  const allowed = command !== undefined && said.startsWith('Allow')
  const n = s.seq + 1
  const ops = []
  if (allowed) ops.push({ op: 'put', item: { id: `run-${n}`, kind: 'tool', name: tool, title: command.replace(/\s+/g, ' ').slice(0, 200), state: 'done', seconds: 1.2, output: tool === 'bash' ? '✓ passed\n' : '✓ passed\r\n' } })
  ops.push({ op: 'put', item: { id: `said-${n}`, kind: 'text', markdown: allowed ? 'It ran, and everything passes.' : command !== undefined ? 'I won’t run it.' : `Your answer: ${said}` } })
  if (!s.dialogs.length) ops.push({ op: 'state', state: { ...s.state, status: 'idle' } })
  emit(s, ops)
}

function pushSessions() {
  for (const c of conns) if (c.wantsSessions) c.send({ t: 'sessions', sessions: replies.sessions.sessions })
}

function snapshot(s) {
  const items = s.items.slice(-SNAPSHOT_ITEMS)
  return { t: 'snapshot', session: s.id, epoch: s.epoch, seq: s.seq, now: now(), state: s.state, items, more: items.length < s.items.length, dialogs: s.dialogs }
}

/** s-1 plays live.jsonl once, from the first watch. s-big streams forever. */
function start(s) {
  if (s.started) return
  s.started = true
  if (baseId(s.id) === 's-1' && platform === 'mac') {
    let at = 0
    for (const line of live) {
      at += line.after
      schedule(s, at, () => emit(s, structuredClone(line.msg.ops)))
    }
  }
  if (baseId(s.id) === 's-big') bigStream(s, 0)
}

function bigStream(s, n) {
  const id = `big-live-${Math.floor(n / 400)}`
  if (n % 400 === 0) emit(s, [{ op: 'put', item: { id, kind: 'text', markdown: '' } }])
  else emit(s, [{ op: 'append', id, text: n % 40 === 0 ? '\n\n' : `word${n} ` }])
  schedule(s, 16, () => bigStream(s, n + 1))
}

/** The computer's own rules for photos (src/main/remote/requests.ts and host.ts), in its words. */
function photosProblem(s, list) {
  if (list === undefined) return null
  if (list.length > 6) return 'At most 6 photos can be sent at once.'
  for (const { mimeType, data } of list) {
    if (mimeType !== 'image/jpeg' && mimeType !== 'image/png') return 'Photos must be JPEG or PNG.'
    const file = Buffer.from(data, 'base64')
    if (file.length > 5 * 1024 * 1024) return 'A photo is over 5 MB.'
    if (!file.subarray(0, 3).equals(mimeType === 'image/jpeg' ? Buffer.from([0xff, 0xd8, 0xff]) : Buffer.from([0x89, 0x50, 0x4e]))) return `A photo isn't the ${mimeType === 'image/png' ? 'PNG' : 'JPEG'} it says it is.`
  }
  return list.length && s.state.model?.images === false ? "This model doesn't take images." : null
}

// ---- What became of each message (design v15). Every connection here is the same phone, whichever it is.

/** The last word on messages, told to every connection. */
function became(keys, fate) {
  const named = keys.filter(Boolean)
  for (const key of named) fates.set(key, fate)
  if (named.length) for (const c of conns) if (c.authed) c.send({ t: 'fates', fates: Object.fromEntries(named.map((key) => [key, fate])) })
}

const NONE = { steering: [], followUp: [] }

/** A message joins the queue. `key` only for the phone's own. */
function enqueue(s, kind, text, { key, refs = [] } = {}) {
  s.line = { ...s.line, [kind]: [...s.line[kind], { key, refs }] }
  if (key) fates.set(key, 'waiting')
  emit(s, [{ op: 'state', state: { ...s.state, queue: { ...s.state.queue, [kind]: [...s.state.queue[kind], text] } } }])
}

/** Pi takes the first one up: it leaves the queue now, and `show` puts it into the conversation. */
function takeUp(s, show) {
  const kind = s.state.queue.steering.length ? 'steering' : 'followUp'
  if (!s.state.queue[kind].length) return false
  const [text, ...texts] = s.state.queue[kind]
  const [{ key, refs }, ...line] = s.line[kind]
  s.line = { ...s.line, [kind]: line }
  emit(s, [{ op: 'state', state: { ...s.state, queue: { ...s.state.queue, [kind]: texts } } }])
  show(text, refs)
  became([key], 'taken')
  return true
}

/** Pi's queue is empty from now on, and nothing in it was taken up. */
function dropLine(s) {
  const keys = [...s.line.steering, ...s.line.followUp].map((m) => m.key ?? null)
  s.line = NONE
  return keys
}

/** The session's Pi is gone, with what waited. */
function forget(id) {
  const s = sims.get(id)
  if (!s) return
  stopTimers(s)
  became(dropLine(s), 'returned')
  sims.delete(id)
}

/** The run is stopped, by the phone or in the window. */
function halt(s) {
  if (s.state.status !== 'running') return
  stopTimers(s)
  rowOf(s.id).ended = 'stopped'
  const cut = { waiting: 'notRun', running: 'stopped' }
  emit(s, [
    ...s.dialogs.map((d) => ({ op: 'dialogGone', id: d.id })),
    ...s.items.filter((i) => i.kind === 'tool' && i.state === 'running').map((i) => {
      const list = i.subagents?.list.map((a) => ({ ...a, state: cut[a.state] ?? a.state }))
      const seconds = i.startedAt === undefined ? undefined : Math.round((now() - i.startedAt) / 1000)
      return { op: 'put', item: { ...i, state: 'error', stopped: true, output: `${i.output ? `${i.output}\n` : ''}Stopped.`, ...(seconds !== undefined && { seconds }), ...(list && { subagents: { ...i.subagents, list } }) } }
    }),
    { op: 'put', item: { id: `n-${s.seq + 1}`, kind: 'note', text: 'Stopped.', tone: 'info' } },
    { op: 'state', state: { ...s.state, status: 'idle', queue: { steering: [], followUp: [] } } }
  ])
}

/** A canned answer for a prompt, streamed in small pieces like a model. */
function answer(s, text, photos = []) {
  let reply = `You said “${text.slice(0, 60)}”. Here is what I would do:\n\n1. Read \`src/chill.ts\`\n2. Change the check\n3. Run the tests`
  // A message that asks for a long answer gets one, so there is time to stop it.
  if (/\blong\b/i.test(text)) reply += '\n\n' + Array.from({ length: 150 }, (_, i) => `word${i}`).join(' ')
  const id = `a-${s.seq + 1}`
  emit(s, [
    { op: 'put', item: { id: `u-${s.seq + 1}`, kind: 'user', text, images: photos } },
    { op: 'state', state: { ...s.state, status: 'running' } },
    { op: 'put', item: { id, kind: 'text', markdown: '' } }
  ])
  const words = reply.split(/(?<= )/)
  s.streaming = id
  let i = 0
  const next = () => {
    if (i < words.length) {
      emit(s, [{ op: 'append', id, text: words[i++] }])
      schedule(s, 60, next)
      return
    }
    s.streaming = null
    if (takeUp(s, (queued, refs) => answer(s, queued, refs))) return
    emit(s, [{ op: 'state', state: { ...s.state, status: 'idle' } }])
  }
  schedule(s, 200, next)
}

// ---- Connections.

const conns = new Set()
let wss = null
let downTimer = null
let pulse = null

function listen() {
  if (wss) return
  wss = new WebSocketServer({
    host: '127.0.0.1',
    port: PORT,
    maxPayload: 20 * 1024 * 1024,
    // A browser can't use it.
    verifyClient: (info) => !info.req.headers.origin
  })
  wss.on('connection', onConnection)
  wss.on('error', (e) => {
    process.stderr.write(`fake-remote: ${e.message}\n`)
    process.exit(1)
  })
}

function unlisten() {
  if (!wss) return
  for (const c of conns) c.ws.terminate()
  wss.close()
  wss = null
}

function onConnection(ws) {
  const c = { ws, authed: false, watching: null, wantsSessions: false, send: (m) => ws.readyState === 1 && ws.send(JSON.stringify(m)) }
  conns.add(c)
  const auth = setTimeout(() => ws.close(4001), 5000)
  ws.on('close', () => {
    clearTimeout(auth)
    conns.delete(c)
  })
  ws.on('message', (data) => {
    let req
    try {
      req = JSON.parse(String(data))
    } catch {
      ws.close(4001)
      return
    }
    requests.push({ ...req, at: Date.now() })
    let ok = (out = {}) => c.send({ t: 'ok', id: req.id, data: out })
    const fail = (code, message) => c.send({ t: 'error', id: req.id, code, message })
    if (!c.authed) {
      if (req.t !== 'hello' && req.t !== 'pair') return ws.close(4001)
      clearTimeout(auth)
      if (req.protocol < protocol) return fail('update-phone', `This phone’s OPM Remote is older than OPM Desktop on ${replies.hello.computer.name}. Update OPM Remote.`)
      if (req.protocol > protocol) return fail('update-computer', `OPM Desktop on ${replies.hello.computer.name} is older than this phone’s app. Update OPM Desktop.`)
      if (req.t === 'hello') {
        if (req.token !== replies.pair.token) {
          fail('unauthorized', 'This computer doesn’t know this phone any more. Pair again.')
          return ws.close(4001)
        }
        c.authed = true
        return ok({ ...replies.hello, protocol })
      }
      if (req.code === 'expired-code') return fail('code-expired', 'That code was already used or is too old. Show a new one in OPM Desktop.')
      if (req.code === 'denied-code') return later(ALLOW_MS, () => fail('denied', `Pairing wasn’t allowed on ${replies.hello.computer.name}.`))
      if (req.code !== 'fixture-code') return fail('code-expired', 'That code was already used or is too old. Show a new one in OPM Desktop.')
      return later(ALLOW_MS, () => {
        c.authed = true
        ok({ ...replies.pair, protocol })
      })
    }
    if (failNext.has(req.t)) {
      const { code, message } = failNext.get(req.t)
      failNext.delete(req.t)
      return fail(code, message)
    }
    if (loseNext.has(req.t)) {
      const { done, times } = loseNext.get(req.t)
      if (times > 1) loseNext.set(req.t, { done, times: times - 1 })
      else loseNext.delete(req.t)
      if (!done) return ws.terminate()
      ok = () => ws.terminate()
    }
    if (slow.has(req.t)) return later(slow.get(req.t), () => handle(c, req, ok, fail))
    handle(c, req, ok, fail)
  })
}

function handle(c, req, ok, fail) {
  if (req.t === 'delete' && deleted.has(req.session)) return ok()
  const known = (id) => replies.sessions.sessions.some((s) => s.id === id)
  const needsSession = ['watch', 'history', 'send', 'stop', 'setModel', 'answer', 'changes', 'image', 'rename', 'archive', 'unarchive', 'delete', 'subagent'].includes(req.t)
  if (needsSession && !known(req.session)) return fail('not-found', 'That session is gone.')
  if (req.t === 'start' && !replies.folders.folders.some((f) => f.id === req.folder)) return fail('not-found', 'That folder is gone.')
  // An older computer has never heard of these.
  const feature = req.t === 'subagent' ? 'subagents' : ['rename', 'archive', 'unarchive', 'delete'].includes(req.t) ? 'manage' : null
  if (feature && !replies.hello.computer.features?.includes(feature)) return fail('invalid', 'This computer doesn’t know that request.')
  const row = rowOf(req.session)
  if (['archive', 'delete'].includes(req.t) && (row.status !== 'idle' || row.waiting)) return fail('busy', 'This session is working or waits for an answer. Stop it first.')
  switch (req.t) {
    case 'rename': {
      const name = typeof req.name === 'string' ? req.name.replace(/[\r\n]+/g, ' ').trim() : ''
      if (!name || name.length > 200) return fail('invalid', 'A name has 1 to 200 characters.')
      row.title = name
      const s = sims.get(req.session)
      if (s) emit(s, [{ op: 'state', state: { ...s.state, title: name } }])
      ok()
      return later(LIST_MS, pushSessions)
    }
    case 'archive':
      if (!row.archived) {
        row.archived = true
        row.open = false
        close(row.id, 'This session was archived.')
      }
      ok()
      return later(LIST_MS, pushSessions)
    case 'unarchive':
      delete row.archived
      ok()
      return later(LIST_MS, pushSessions)
    case 'delete':
      close(row.id, 'This session is being deleted.')
      deleted.add(row.id)
      replies.sessions.sessions = replies.sessions.sessions.filter((s) => s !== row)
      ok()
      return later(LIST_MS, pushSessions)
    case 'subagent': {
      const item = sim(req.session).items.find((i) => i.id === req.item)
      const one = item?.subagents?.list[req.index]
      if (!one) return fail('not-found', 'That subagent is gone.')
      const kept = scene.details?.[req.item]?.[req.index]
      const { line, ...facts } = one
      if (long && one.state === 'done')
        return ok({ ...facts, steps: [], result: Array.from({ length: long }, (_, i) => `Paragraph ${i + 1} says what \`step${i}()\` does with **every** photo it is given, and why.`).join('\n\n') })
      const more = one.state === 'done' ? { result: line } : one.state === 'failed' ? { reason: line } : {}
      return ok(kept?.state === one.state ? kept : { ...facts, steps: kept?.steps ?? [], ...more, model: kept?.model })
    }
    case 'sessions':
      c.wantsSessions = true
      return ok(replies.sessions)
    case 'folders':
      return ok(replies.folders)
    case 'models':
      return ok(replies.models)
    case 'watch': {
      const s = sim(req.session)
      c.watching = s.id
      ok()
      const from = typeof req.after === 'number' ? req.after + 1 : null
      if (req.epoch === s.epoch && from !== null && from > s.seq) {
        // Nothing missed.
      } else if (req.epoch === s.epoch && from !== null && s.buffer.length && s.buffer[0].seq <= from) {
        for (const u of s.buffer) if (u.seq >= from) c.send(u)
      } else c.send(snapshot(s))
      start(s)
      return
    }
    case 'unwatch':
      c.watching = null
      return ok()
    case 'history': {
      const s = sim(req.session)
      const at = s.items.findIndex((it) => it.id === req.before)
      if (at <= 0) return ok({ items: [], more: false })
      const from = Math.max(0, at - 100)
      return ok({ items: s.items.slice(from, at), more: from > 0 })
    }
    case 'fates': {
      if (!Array.isArray(req.keys) || req.keys.length > 100) return fail('invalid', 'That request can’t be read.')
      return ok({ fates: Object.fromEntries(req.keys.map((key) => [key, fates.get(key) ?? 'unknown'])) })
    }
    case 'send': {
      const s = sim(req.session)
      const { key } = req
      if (key !== undefined && !KEY.test(key)) return fail('invalid', 'That message can’t be sent.')
      // Again: answered as the first was, and nothing is sent twice.
      if (fates.has(key)) return ok()
      if (req.epoch !== undefined) {
        if (!conversations.has(req.epoch)) return fail('invalid', 'This computer does not know that epoch.')
        if (conversations.get(req.epoch) !== (moves[req.session] ?? 0)) return fail('failed', MOVED)
      }
      if (typeof req.text !== 'string' || !['prompt', 'steer', 'followUp'].includes(req.mode)) return fail('invalid', 'That message can’t be sent.')
      if (COMMAND.test(req.text.replace(LEADING, ''))) return fail('invalid', 'Commands can’t be run from the phone.')
      if (req.text.includes('please fail')) return fail('failed', 'Pi stopped responding. Try again in a moment.')
      const running = s.state.status === 'running'
      if (req.mode === 'prompt' && running) return fail('invalid', 'It’s working on something: steer or queue instead.')
      if (req.mode !== 'prompt' && !running) return fail('invalid', 'It has already finished: send it as a new message.')
      const wrong = photosProblem(s, req.images)
      if (wrong) return fail('invalid', wrong)
      const refs = (req.images ?? []).map((i) => {
        const id = `img-${images.size + 1}`
        images.set(id, i)
        return { id, mimeType: i.mimeType }
      })
      ok()
      delete row.archived
      if (req.mode === 'prompt') {
        answer(s, req.text, refs)
        became([key], 'taken')
      } else {
        enqueue(s, req.mode === 'steer' ? 'steering' : 'followUp', req.text, { key, refs })
        // A run that isn't streaming one of our answers (s-1's script) goes on with its queue after a moment.
        if (!s.streaming && !s.hold) {
          schedule(s, 1500, () => {
            if (s.streaming || s.state.status !== 'running') return
            takeUp(s, (text, refs) => answer(s, text, refs))
          })
        }
      }
      return
    }
    case 'stop': {
      const s = sim(req.session)
      const queued = [...s.state.queue.steering, ...s.state.queue.followUp]
      const keys = dropLine(s)
      ok(queued.length ? { queued, keys } : {})
      became(keys, 'returned') // its own answer names them first
      halt(s)
      return
    }
    case 'answer': {
      const s = sim(req.session)
      const dialog = s.dialogs.find((d) => d.id === req.dialog)
      if (!dialog) return s.gone.has(req.dialog) ? fail('already-answered', 'Already answered') : fail('not-found', 'That question is no longer asked.')
      const a = req.answer ?? {}
      const fits = a.cancelled === true || (dialog.kind === 'confirm' ? typeof a.confirmed === 'boolean' : typeof a.value === 'string')
      if (!fits) return fail('invalid', 'That answer does not fit the question.')
      if (dialog.kind === 'select' && 'value' in a && !dialog.options.includes(a.value)) return fail('invalid', 'That is not one of the choices.')
      emit(s, [{ op: 'dialogGone', id: dialog.id }])
      ok()
      schedule(s, 150, () => afterAnswer(s, dialog, a))
      return
    }
    case 'setModel': {
      const model = replies.models.models.find((m) => m.id === req.model)
      if (!model) return fail('not-found', 'That model is not on the computer.')
      const s = sim(req.session)
      emit(s, [{ op: 'state', state: { ...s.state, model } }])
      return ok()
    }
    case 'start': {
      const folder = replies.folders.folders.find((f) => f.id === req.folder)
      const model = req.model === undefined ? undefined : replies.models.models.find((m) => m.id === req.model)
      if (req.model !== undefined && !model) return fail('not-found', 'That model is not on the computer.')
      const id = started.length ? `${replies.start.session}-${started.length + 1}` : replies.start.session
      started.push(id)
      replies.sessions.sessions.unshift({ id, title: 'New session', folder: folder.name, updatedAt: Date.now(), open: true, status: 'idle', waiting: 0 })
      const s = sim(id)
      if (model) s.state.model = model
      pushSessions()
      return ok({ session: id })
    }
    case 'changes':
      return ok(replies.changes)
    case 'image':
      return images.has(req.image) ? ok(images.get(req.image)) : fail('not-found', 'That image is not in this session.')
    default:
      // A request this computer doesn't know: still one reply.
      return fail('invalid', 'This computer doesn’t know that request.')
  }
}

// ---- Control.

const control = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  let text = ''
  req.on('data', (d) => (text += d))
  req.on('end', () => {
    try {
      command(url, res, text)
    } catch (e) {
      res.writeHead(400)
      res.end(String(e))
    }
  })
})

function command(url, res, text) {
  /** Now, or `ms` from now: the answer to the control request doesn't wait for it. */
  const at = (fn) => {
    const ms = Number(url.searchParams.get('ms') ?? 0)
    if (!ms) return fn()
    const t = setTimeout(() => {
      pendingControls.delete(t)
      fn()
    }, ms)
    pendingControls.add(t)
  }
  const target = () => sim(url.searchParams.get('session'))
  const done = (body = { ok: true }) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  }
  switch (url.pathname) {
    case '/drop':
      at(() => {
        for (const c of conns) c.ws.terminate()
      })
      return done()
    case '/ask': {
      const dialog = JSON.parse(text)
      at(() => ask(target(), dialog))
      return done()
    }
    case '/settle':
      at(() => {
        const s = target()
        const id = url.searchParams.get('dialog') ?? s.dialogs[0]?.id
        if (s.dialogs.some((d) => d.id === id)) emit(s, [{ op: 'dialogGone', id }])
      })
      return done()
    case '/swap': {
      const dialog = JSON.parse(text)
      at(() => {
        const s = target()
        emit(s, [{ op: 'dialogGone', id: s.dialogs[0].id }, { op: 'dialog', dialog }])
      })
      return done()
    }
    case '/reask': {
      const dialog = JSON.parse(text)
      at(() => {
        const s = target()
        emit(s, [{ op: 'dialog', dialog: { ...dialog, id: s.dialogs[0].id } }])
      })
      return done()
    }
    case '/platform':
      if (url.searchParams.get('v') !== 'windows') throw new Error('v=windows is the only other platform; /reset goes back')
      for (const s of sims.values()) stopTimers(s)
      sims = new Map()
      becomeWindows()
      for (const c of conns) c.ws.terminate()
      return done()
    case '/scene':
      for (const s of sims.values()) stopTimers(s)
      sims = new Map()
      setScene(url.searchParams.get('v'))
      for (const c of conns) c.ws.terminate()
      return done()
    case '/old':
      delete replies.hello.computer.features
      delete replies.pair.computer.features
      for (const s of replies.sessions.sessions) for (const k of ['archived', 'ended', 'waitingFor']) delete s[k]
      for (const c of conns) c.ws.terminate()
      return done()
    case '/put': {
      const ops = JSON.parse(text)
      at(() => emit(target(), ops.map((o) => (o.item ? { ...o, item: began(o.item) } : o))))
      return done()
    }
    case '/folder':
      Object.assign(replies.folders.folders.find((f) => f.id === url.searchParams.get('id')), JSON.parse(text))
      return done()
    case '/title':
      Object.assign(replies.sessions.sessions.find((x) => x.id === url.searchParams.get('session')), JSON.parse(text))
      pushSessions()
      return done()
    case '/hold':
      at(() => (target().hold = true))
      return done()
    case '/queue':
      at(() => enqueue(target(), 'followUp', url.searchParams.get('text') ?? ''))
      return done()
    case '/halt':
      at(() => {
        const s = target()
        became(dropLine(s), 'returned')
        halt(s)
      })
      return done()
    case '/take':
      at(() => {
        const s = target()
        takeUp(s, (text, images) => emit(s, [{ op: 'put', item: { id: `u-${s.seq + 1}`, kind: 'user', text, images } }]))
      })
      return done()
    case '/pulse': {
      const s = target()
      clearInterval(pulse)
      pulse = setInterval(() => emit(s, [{ op: 'state', state: { ...s.state, tokensPerSecond: 30 + (s.seq % 20) } }]), Number(url.searchParams.get('ms') ?? 100))
      return done()
    }
    case '/clock':
      clock = Number(url.searchParams.get('ms') ?? 0)
      return done()
    case '/models': {
      const n = Number(url.searchParams.get('n') ?? 2)
      const { models } = fixture('replies.json').models
      for (let i = models.length; i < n; i++) models.push({ id: `m-${i + 1}`, name: `model-${i + 1}`, provider: i % 2 ? 'Ollama' : 'llama.cpp', images: i % 3 === 0 })
      replies.models.models = models.slice(0, n)
      return done()
    }
    case '/changes':
      replies.changes = JSON.parse(text)
      return done()
    case '/model': {
      const s = target()
      const model = replies.models.models.find((m) => m.id === url.searchParams.get('id'))
      emit(s, [{ op: 'state', state: { ...s.state, model } }])
      return done()
    }
    case '/long':
      long = Number(url.searchParams.get('n') ?? 0)
      return done()
    case '/image':
      images.set(url.searchParams.get('id'), JSON.parse(text))
      return done()
    case '/slow':
      slow.set(url.searchParams.get('t'), Number(url.searchParams.get('ms') ?? 0))
      return done()
    case '/down': {
      unlisten()
      clearTimeout(downTimer)
      const ms = Number(url.searchParams.get('ms') ?? 0)
      if (ms > 0) downTimer = setTimeout(listen, ms)
      return done()
    }
    case '/up':
      clearTimeout(downTimer)
      listen()
      return done()
    case '/close': {
      const code = Number(url.searchParams.get('code') ?? 4003)
      for (const c of conns) c.ws.close(code)
      return done()
    }
    case '/protocol':
      protocol = Number(url.searchParams.get('v') ?? 1)
      return done()
    case '/end': {
      const id = url.searchParams.get('session')
      const s = sims.get(id)
      if (s) {
        stopTimers(s)
        s.state = { ...s.state, queue: { steering: [], followUp: [] } }
        became(dropLine(s), 'returned')
      }
      for (const c of conns) if (c.watching === id) c.send({ t: 'ended', session: id, message: 'The session was closed on the computer.' })
      return done()
    }
    case '/restart':
      for (const s of sims.values()) stopTimers(s)
      sims = new Map()
      fates = new Map()
      restarts++
      renameIds()
      for (const c of conns) c.ws.terminate()
      return done()
    case '/newphone':
      fates = new Map()
      for (const s of sims.values()) for (const m of [...s.line.steering, ...s.line.followUp]) delete m.key
      return done()
    case '/goon': {
      const id = url.searchParams.get('session')
      forget(id)
      runs[id] = (runs[id] ?? 0) + 1
      moves[id] = (moves[id] ?? 0) + 1
      sims.set(id, newSim(id))
      at(() => {
        for (const c of conns) if (c.watching === id) c.send(snapshot(sim(id)))
        touchSession(sim(id))
      })
      return done()
    }
    case '/renumber': {
      const id = url.searchParams.get('session')
      forget(id)
      runs[id] = (runs[id] ?? 0) + 1
      for (const c of conns) c.ws.terminate()
      return done()
    }
    case '/fail':
      failNext.set(url.searchParams.get('t'), {
        code: url.searchParams.get('code') ?? 'failed',
        message: url.searchParams.get('message') ?? 'Pi stopped responding. Try again in a moment.'
      })
      return done()
    case '/remove': {
      const id = url.searchParams.get('session')
      forget(id)
      replies.sessions.sessions = replies.sessions.sessions.filter((s) => s.id !== id)
      return done()
    }
    case '/lose':
      loseNext.set(url.searchParams.get('t'), { done: url.searchParams.get('done') === '1', times: Number(url.searchParams.get('times') ?? 1) })
      return done()
    case '/reset':
      clearInterval(pulse)
      reset()
      for (const c of conns) c.ws.terminate()
      clearTimeout(downTimer)
      listen()
      return done()
    case '/requests':
      return done(requests)
    case '/asked':
      return done(asked)
    default:
      res.writeHead(404)
      res.end()
  }
}

reset()
listen()
control.listen(CONTROL_PORT, '127.0.0.1', () => {
  const code = JSON.stringify({ v: 1, host: '127.0.0.1', port: PORT, name: replies.hello.computer.name, code: 'fixture-code' })
  process.stdout.write(JSON.stringify({ ready: true, port: PORT, control: CONTROL_PORT, code }) + '\n')
})
