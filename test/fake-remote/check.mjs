// Self-check for the fake remote-control server: `node test/fake-remote/check.mjs` exits 0 or throws.
// Also checks that live.jsonl applied to snapshot-live.json gives fixtures/expected-live.json, the conversation the
// iPhone app's own test expects too.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'))
const port = 47700 + Math.floor(Math.random() * 200)
const controlPort = port + 300
const p = spawn(process.execPath, [fileURLToPath(new URL('./fake-remote.mjs', import.meta.url))], {
  env: { ...process.env, FAKE_REMOTE_PORT: String(port), FAKE_REMOTE_CONTROL_PORT: String(controlPort), FAKE_REMOTE_SPEED: '0.05', FAKE_REMOTE_ALLOW_MS: '50' },
  stdio: ['ignore', 'pipe', 'inherit']
})
const ready = await new Promise((resolve) => p.stdout.once('data', (d) => resolve(JSON.parse(String(d).split('\n')[0]))))
assert.equal(ready.ready, true)
const code = JSON.parse(ready.code)
assert.deepEqual(Object.keys(code).sort(), ['code', 'host', 'name', 'port', 'v'])

const control = (path, body) =>
  fetch(`http://127.0.0.1:${controlPort}${path}`, { method: 'POST', body: body && JSON.stringify(body) }).then((r) => r.json())

function connect(headers = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers })
  const inbox = []
  const waiters = []
  ws.on('message', (d) => {
    const m = JSON.parse(String(d))
    inbox.push(m)
    for (const w of [...waiters]) if (w.test(m)) waiters.splice(waiters.indexOf(w), 1) && w.resolve(m)
  })
  let n = 0
  const next = (test) => {
    const found = inbox.find(test)
    if (found) return Promise.resolve(found)
    return new Promise((resolve) => waiters.push({ test, resolve }))
  }
  const request = async (t, body = {}) => {
    const id = `r${++n}`
    ws.send(JSON.stringify({ t, id, ...body }))
    return next((m) => m.id === id)
  }
  const closed = new Promise((resolve) => ws.on('close', (c) => resolve(c)))
  return new Promise((resolve, reject) => {
    ws.on('open', () => resolve({ ws, inbox, next, request, closed }))
    ws.on('error', reject)
  })
}

function apply(conv, ops) {
  for (const op of ops) {
    if (op.op === 'put') {
      const i = conv.items.findIndex((it) => it.id === op.item.id)
      if (i >= 0) conv.items[i] = op.item
      else conv.items.push(op.item)
    } else if (op.op === 'append') {
      const it = conv.items.find((x) => x.id === op.id)
      if (it.kind === 'text') it.markdown += op.text
      else if (it.kind === 'thinking') it.text += op.text
      else it.output = (it.output ?? '') + op.text
    } else if (op.op === 'drop') conv.items = conv.items.filter((it) => it.id !== op.id)
    else if (op.op === 'state') conv.state = op.state
  }
}

try {
  // A browser can't connect.
  await assert.rejects(connect({ Origin: 'https://example.com' }))

  // Anything but hello or pair first closes with 4001.
  const rude = await connect()
  rude.ws.send(JSON.stringify({ t: 'sessions', id: 'x' }))
  assert.equal(await rude.closed, 4001)

  // Pairing: the three codes.
  const a = await connect()
  const expired = await a.request('pair', { protocol: 1, app: '1.0', code: 'expired-code', phone: 'Test' })
  assert.equal(expired.code, 'code-expired')
  const b = await connect()
  assert.equal((await b.request('pair', { protocol: 1, app: '1.0', code: 'denied-code', phone: 'Test' })).code, 'denied')
  const c = await connect()
  const paired = await c.request('pair', { protocol: 1, app: '1.0', code: code.code, phone: 'Test' })
  assert.equal(paired.t, 'ok')
  assert.equal(paired.data.token, fixture('replies.json').pair.token)
  for (const x of [a, b, c]) x.ws.close()

  // A wrong token, then a version mismatch either way.
  const bad = await connect()
  assert.equal((await bad.request('hello', { protocol: 1, app: '1.0', token: 'nope' })).code, 'unauthorized')
  assert.equal(await bad.closed, 4001)
  const old = await connect()
  assert.equal((await old.request('hello', { protocol: 0, app: '1.0', token: paired.data.token })).code, 'update-phone')
  const ahead = await connect()
  assert.equal((await ahead.request('hello', { protocol: 2, app: '1.0', token: paired.data.token })).code, 'update-computer')

  // Hello, sessions, watch s-1: the snapshot, then all of live.jsonl in order, giving the expected conversation.
  const phone = await connect()
  assert.equal((await phone.request('hello', { protocol: 1, app: '1.0', token: paired.data.token })).data.computer.name, 'Studio Mac')
  assert.equal((await phone.request('sessions')).data.sessions.length, 6)
  assert.equal((await phone.request('watch', { session: 's-1' })).t, 'ok')
  const snap = await phone.next((m) => m.t === 'snapshot')
  assert.ok(Math.abs(snap.now - Date.now()) < 5000)
  delete snap.now
  assert.deepEqual(snap, fixture('snapshot-live.json'))
  await phone.next((m) => m.t === 'update' && m.seq === 10)
  const conv = { state: snap.state, items: structuredClone(snap.items) }
  const updates = phone.inbox.filter((m) => m.t === 'update')
  assert.deepEqual(updates.map((u) => u.seq), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  for (const u of updates) apply(conv, u.ops)
  assert.deepEqual(conv, fixture('expected-live.json'))

  // Watching again with the epoch and a seq sends only what was missed.
  const again = await connect()
  await again.request('hello', { protocol: 1, app: '1.0', token: paired.data.token })
  await again.request('watch', { session: 's-1', epoch: 'e-1', after: 7 })
  await again.next((m) => m.t === 'update' && m.seq === 10)
  assert.deepEqual(again.inbox.filter((m) => m.t === 'update').map((u) => u.seq), [8, 9, 10])
  assert.equal(again.inbox.some((m) => m.t === 'snapshot'), false)
  // Replaying from before the put of i-6 gives it empty again, so its appends don't double.
  const early = await connect()
  await early.request('hello', { protocol: 1, app: '1.0', token: paired.data.token })
  await early.request('watch', { session: 's-1', epoch: 'e-1', after: 3 })
  await early.next((m) => m.t === 'update' && m.seq === 10)
  const replayed = early.inbox.filter((m) => m.t === 'update')
  assert.equal(replayed[0].ops[0].item.markdown, '')
  const conv2 = { state: snap.state, items: structuredClone(snap.items) }
  for (const u of updates.slice(0, 3)) apply(conv2, u.ops)
  for (const u of replayed) apply(conv2, u.ops)
  assert.deepEqual(conv2, fixture('expected-live.json'))
  early.ws.close()
  // A stale epoch gets a snapshot.
  await again.request('watch', { session: 's-1', epoch: 'e-old', after: 3 })
  await again.next((m) => m.t === 'snapshot')

  // Sending: a prompt streams an answer; a slash command is refused with its sentence.
  const refused = await phone.request('send', { session: 's-1', text: '\u200b /opm-permissions full', mode: 'prompt' })
  assert.equal(refused.code, 'invalid')
  assert.equal(refused.message, 'Commands can’t be run from the phone.')
  assert.equal((await phone.request('send', { session: 's-1', text: 'a/b is fine', mode: 'prompt' })).t, 'ok')
  await phone.next((m) => m.t === 'update' && m.ops.some((o) => o.op === 'state' && o.state.status === 'idle') && m.seq > 10)

  // Stop while running.
  await phone.request('send', { session: 's-1', text: 'Another one', mode: 'prompt' })
  await phone.next((m) => m.t === 'update' && m.ops.some((o) => o.op === 'append'))
  assert.equal((await phone.request('stop', { session: 's-1' })).t, 'ok')
  await phone.next((m) => m.t === 'update' && m.ops.some((o) => o.op === 'put' && o.item.kind === 'note'))

  // An unknown request still gets one reply.
  assert.equal((await phone.request('frobnicate')).t, 'error')

  // A request that fails once, and an answer lost with the connection, after doing the work or without it.
  const signIn = async () => {
    const x = await connect()
    await x.request('hello', { protocol: 1, app: '1.0', token: paired.data.token })
    return x
  }
  const users = async (x, session) => {
    await x.request('watch', { session })
    return (await x.next((m) => m.t === 'snapshot')).items.filter((i) => i.kind === 'user').map((i) => i.text)
  }
  await control('/fail?t=watch')
  assert.equal((await phone.request('watch', { session: 's-3' })).code, 'failed')
  assert.equal((await phone.request('watch', { session: 's-3' })).t, 'ok')
  await control('/fail?t=watch&code=not-found&message=That%20folder%20is%20gone.')
  const told = await phone.request('watch', { session: 's-3' })
  assert.deepEqual([told.code, told.message], ['not-found', 'That folder is gone.'])
  await control('/remove?session=s-6')
  assert.equal((await phone.request('watch', { session: 's-6' })).code, 'not-found')
  assert.equal((await phone.request('sessions')).data.sessions.some((s) => s.id === 's-6'), false)
  for (const done of [1, 0]) {
    await control(`/lose?t=send&done=${done}`)
    const x = await signIn()
    x.ws.send(JSON.stringify({ t: 'send', id: 'lost', session: 's-3', text: `Lost ${done}`, mode: 'prompt' }))
    assert.notEqual(await x.closed, 1000)
    assert.equal(x.inbox.some((m) => m.id === 'lost'), false)
    const y = await signIn()
    assert.equal((await users(y, 's-3')).includes(`Lost ${done}`), done === 1)
    y.ws.close()
  }

  // Approvals: exactly one of the offered options, once; then the run goes on.
  const boss = await signIn()
  await boss.request('watch', { session: 's-2' })
  const asked = (await boss.next((m) => m.t === 'snapshot')).dialogs[0]
  const say = (dialog, answer) => boss.request('answer', { session: 's-2', dialog, answer })
  assert.equal((await say(asked.id, { value: 'Allow' })).code, 'invalid')
  assert.equal((await say(asked.id, { confirmed: true })).code, 'invalid')
  assert.equal((await say('d-none', { cancelled: true })).code, 'not-found')
  assert.equal((await say(asked.id, { value: asked.options[0] })).t, 'ok')
  assert.equal((await say(asked.id, { value: asked.options[0] })).code, 'already-answered')
  await boss.next((m) => m.t === 'update' && m.ops.some((o) => o.op === 'state' && o.state.status === 'idle'))
  // Asked, answered on the computer, replaced, and asked anew under the same id.
  const q = (id, title) => ({ id, kind: 'input', title })
  const has = (op, test) => (m) => m.t === 'update' && m.ops.some((o) => o.op === op && test(o))
  await control('/ask?session=s-2', q('d-a', 'A'))
  await control('/swap?session=s-2&ms=20', q('d-b', 'B'))
  await boss.next(has('dialog', (o) => o.dialog.id === 'd-b'))
  await control('/reask?session=s-2', { kind: 'input', title: 'C' })
  await boss.next(has('dialog', (o) => o.dialog.id === 'd-b' && o.dialog.title === 'C'))
  await control('/settle?session=s-2')
  await boss.next(has('dialogGone', (o) => o.id === 'd-b'))
  assert.equal((await say('d-b', { value: 'x' })).code, 'already-answered')

  // A model for the session, and a new session with one.
  assert.equal((await boss.request('setModel', { session: 's-2', model: 'm-2' })).t, 'ok')
  await boss.next(has('state', (o) => o.state.model.id === 'm-2'))
  assert.equal((await boss.request('setModel', { session: 's-2', model: 'm-9' })).code, 'not-found')
  await control('/models?n=30')
  assert.equal((await boss.request('models')).data.models.length, 30)
  await control('/slow?t=start&ms=100')
  const fresh = (await boss.request('start', { folder: 'f-2', model: 'm-2' })).data.session
  await boss.request('watch', { session: fresh })
  const empty = await boss.next((m) => m.t === 'snapshot' && m.session === fresh)
  assert.deepEqual([empty.items, empty.state.folder, empty.state.model.id], [[], 'photo-sorter', 'm-2'])
  boss.ws.close()

  // Started over under the same id: a new epoch.
  const same = await signIn()
  await same.request('watch', { session: 's-1' })
  const first = await same.next((m) => m.t === 'snapshot')
  await control('/renumber?session=s-1')
  await same.closed
  const renumbered = await signIn()
  await renumbered.request('watch', { session: 's-1', epoch: first.epoch, after: first.seq })
  assert.notEqual((await renumbered.next((m) => m.t === 'snapshot')).epoch, first.epoch)

  // Restarted: every id is new, and an old one reaches nothing.
  await control('/restart')
  await renumbered.closed
  const after = await signIn()
  const list = (await after.request('sessions')).data.sessions
  assert.ok(list.length === 6 && list.every((s) => s.id.endsWith('-r1')))
  assert.ok((await after.request('folders')).data.folders.every((f) => f.id.endsWith('-r1')))
  for (const t of ['watch', 'history', 'send', 'stop', 'answer', 'setModel', 'changes'])
    assert.equal((await after.request(t, { session: 's-2', dialog: 'd-1', before: 'x', text: 'x', mode: 'prompt' })).code, 'not-found')
  assert.equal((await after.request('start', { folder: 'f-1' })).code, 'not-found')
  await after.request('watch', { session: 's-2-r1' })
  assert.equal((await after.next((m) => m.t === 'snapshot')).dialogs[0].id, 'd-1-r1')

  // Lost connection.
  await control('/drop')
  assert.notEqual(await after.closed, 1000)

  // A Windows computer: its own names and paths, single backslashes, line ends of its own, and the same rules.
  await control('/reset')
  await control('/platform?v=windows')
  const pc = await signIn()
  assert.deepEqual((await pc.request('folders')).data.folders.map((f) => f.path).slice(0, 3), [
    '~\\Projects\\shop', 'D:\\work\\a very long folder name that keeps going', '\\\\server\\share\\x'
  ])
  await pc.request('watch', { session: 's-2' })
  const shop = await pc.next((m) => m.t === 'snapshot')
  assert.equal(shop.state.folder, 'shop')
  assert.ok(shop.items[1].output.includes('\r\n') && shop.dialogs[0].title.includes('"D:\\work\\new_builds\\*_old_*"'))
  assert.equal((await pc.request('answer', { session: 's-2', dialog: 'd-1', answer: { value: 'Allow bash for this session' } })).code, 'invalid')
  assert.equal((await pc.request('answer', { session: 's-2', dialog: 'd-1', answer: { value: 'Allow powershell for this session' } })).t, 'ok')
  await control('/reset')
  assert.equal((await (await connect()).request('hello', { protocol: 1, app: '1.0', token: 'fixture-token-not-a-secret' })).data.computer.platform, 'mac')

  // Managing sessions: put away and back, renamed, deleted; one that waits is busy, and a message brings one back.
  await control('/scene?v=managed')
  const m = await signIn()
  const rows = async () => Object.fromEntries((await m.request('sessions')).data.sessions.map((s) => [s.id, s]))
  assert.equal(Object.values(await rows()).filter((s) => s.archived).length, 4)
  assert.equal((await rows())['s-2'].waitingFor, 'approval')
  for (const t of ['archive', 'delete']) assert.equal((await m.request(t, { session: 's-2' })).code, 'busy')
  await m.request('watch', { session: 's-3' })
  assert.equal((await m.request('archive', { session: 's-3' })).t, 'ok')
  assert.equal((await m.next((x) => x.t === 'ended')).message, 'This session was archived.')
  assert.equal((await rows())['s-3'].archived, true)
  assert.equal((await m.request('archive', { session: 's-3' })).t, 'ok')
  await m.request('watch', { session: 's-3' })
  assert.equal((await rows())['s-3'].archived, true)
  await m.request('send', { session: 's-3', text: 'Go on', mode: 'prompt' })
  assert.equal((await rows())['s-3'].archived, undefined)
  await m.request('unarchive', { session: 'a-1' })
  assert.equal((await rows())['a-1'].archived, undefined)
  assert.equal((await m.request('rename', { session: 's-4', name: '  ' })).code, 'invalid')
  assert.equal((await m.request('rename', { session: 's-4', name: ' By\nmonth ' })).t, 'ok')
  assert.equal((await rows())['s-4'].title, 'By month')
  for (let i = 0; i < 2; i++) assert.equal((await m.request('delete', { session: 's-5' })).t, 'ok')
  assert.equal((await rows())['s-5'], undefined)
  // Stopping ends the question and gives back what was queued.
  await m.request('watch', { session: 's-2' })
  await m.request('send', { session: 's-2', text: 'later', mode: 'followUp' })
  await m.request('send', { session: 's-2', text: 'first', mode: 'steer' })
  assert.deepEqual((await m.request('stop', { session: 's-2' })).data, { queued: ['first', 'later'], keys: [null, null] })
  await m.next(has('dialogGone', (o) => o.id === 'd-1'))
  const stoppedRow = (await rows())['s-2']
  assert.deepEqual([stoppedRow.ended, stoppedRow.waiting, stoppedRow.status], ['stopped', 0, 'idle'])

  // A message written for the conversation before is refused; a new epoch of the same conversation is no reason.
  const page = async () => {
    const x = await signIn()
    await x.request('watch', { session: 's-3' })
    return { x, epoch: (await x.next((m) => m.t === 'snapshot')).epoch }
  }
  await control('/reset')
  const before = await page()
  await control('/renumber?session=s-3')
  const now = await page()
  assert.notEqual(now.epoch, before.epoch)
  assert.equal((await now.x.request('send', { session: 's-3', epoch: before.epoch, text: 'One', mode: 'prompt' })).t, 'ok')
  await control('/goon?session=s-3')
  const moved = await now.x.request('send', { session: 's-3', epoch: now.epoch, text: 'Two', mode: 'followUp' })
  assert.deepEqual([moved.code, moved.message.includes('another conversation')], ['failed', true])
  assert.equal((await now.x.next((m) => m.t === 'snapshot' && m.epoch !== now.epoch)).items.length, 1)
  assert.equal((await now.x.request('send', { session: 's-3', epoch: 'e-never', text: 'Three', mode: 'prompt' })).code, 'invalid')

  // Keys: sent once, and what became of each. The window's messages have none.
  {
    await control('/reset')
    const m = await signIn()
    const key = (n) => `key-of-message-${n}`
    const fatesOf = async (...n) => (await m.request('fates', { keys: n.map(key) })).data.fates
    const say = (n, mode, text = '') => m.request('send', { session: 's-3', text, mode, key: key(n) })
    assert.equal((await say(1, 'prompt', 'a long one')).t, 'ok')
    await m.next((x) => x.t === 'fates' && x.fates[key(1)] === 'taken')
    await control('/hold?session=s-3')
    for (const [n, mode] of [[2, 'followUp'], [3, 'steer'], [4, 'steer'], [4, 'steer']]) assert.equal((await say(n, mode)).t, 'ok')
    await control('/queue?session=s-3')
    assert.equal((await m.request('send', { session: 's-3', text: 'x', mode: 'steer', key: 'short' })).code, 'invalid')
    assert.deepEqual(await fatesOf(1, 2, 3, 4, 5), { [key(1)]: 'taken', [key(2)]: 'waiting', [key(3)]: 'waiting', [key(4)]: 'waiting', [key(5)]: 'unknown' })
    await control('/take?session=s-3')
    await m.next((x) => x.t === 'fates' && x.fates[key(3)] === 'taken')
    assert.deepEqual((await m.request('stop', { session: 's-3' })).data, { queued: ['', '', ''], keys: [key(4), key(2), null] })
    assert.deepEqual(await fatesOf(2, 3, 4), { [key(2)]: 'returned', [key(3)]: 'taken', [key(4)]: 'returned' })
    assert.ok(m.inbox.findIndex((x) => x.data?.keys) < m.inbox.findIndex((x) => x.t === 'fates' && key(4) in x.fates))
    // Paired again, the phone is another one.
    assert.equal((await say(8, 'prompt', 'a long one')).t, 'ok')
    assert.equal((await say(9, 'followUp', 'still there')).t, 'ok')
    await control('/newphone')
    assert.deepEqual(await fatesOf(1, 9), { [key(1)]: 'unknown', [key(9)]: 'unknown' })
    assert.deepEqual((await m.request('stop', { session: 's-3' })).data, { queued: ['still there'], keys: [null] })
    // Stopped in the window: told by a push.
    assert.equal((await say(6, 'prompt', 'a long one')).t, 'ok')
    assert.equal((await say(7, 'followUp')).t, 'ok')
    await control('/halt?session=s-3')
    await m.next((x) => x.t === 'fates' && x.fates[key(7)] === 'returned')
  }

  // Subagents: a line each with the tool, one in full on request, and what a stop leaves.
  await control('/scene?v=subagents')
  const sub = await signIn()
  await sub.request('watch', { session: 'g-chain' })
  const chain = await sub.next((x) => x.t === 'snapshot')
  const call = chain.items.at(-1)
  assert.equal(Math.round((chain.now - call.startedAt) / 1000), 72)
  const third = await sub.request('subagent', { session: 'g-chain', item: call.id, index: 2 })
  assert.deepEqual([third.data.state, third.data.task, third.data.steps], ['waiting', 'Find where our code uses them. Say which files, and what each one does with them.', []])
  assert.equal((await sub.request('subagent', { session: 'g-chain', item: call.id, index: 3 })).code, 'not-found')
  assert.match((await sub.request('subagent', { session: 'g-four', item: 'g4-3', index: 0 })).data.result, /^## Files/)
  await sub.request('stop', { session: 'g-chain' })
  const cut = await sub.next(has('put', (o) => o.item.id === call.id))
  const left = cut.ops.find((o) => o.item?.id === call.id).item
  assert.deepEqual([left.stopped, ...left.subagents.list.map((a) => a.state)], [true, 'done', 'stopped', 'notRun'])

  // An older computer: none of it.
  await control('/old')
  const older = await signIn()
  assert.equal((await older.request('archive', { session: 'g-four' })).code, 'invalid')
  await control('/scene?v=shop')
  assert.equal((await (await connect()).request('hello', { protocol: 1, app: '1.0', token: 'fixture-token-not-a-secret' })).data.computer.name, 'DESKTOP-7F3K2Q')

  process.stdout.write('fake-remote: all checks passed\n')
} finally {
  p.kill()
}
