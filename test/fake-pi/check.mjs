// Self-check for the v2 fake-Pi scenarios: `node test/fake-pi/check.mjs` exits 0 or throws.
// Also a worked example of driving them: images, extension UI select/confirm, the busy run with a subagent tool.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'

const p = spawn(process.execPath, [fileURLToPath(new URL('./fake-pi.mjs', import.meta.url))], {
  env: { ...process.env, FAKE_PI_DELTA_MS: '1', FAKE_PI_COMPACT_MS: '200' },
  stdio: ['pipe', 'pipe', 'ignore']
})
const lines = []
const send = (c) => p.stdin.write(JSON.stringify(c) + '\n')
let buf = ''
p.stdout.on('data', (c) => {
  buf += c
  let i
  while ((i = buf.indexOf('\n')) !== -1) {
    const l = JSON.parse(buf.slice(0, i))
    buf = buf.slice(i + 1)
    lines.push(l)
    // The client's side of the dialogs: pick an option, cancel the confirm.
    if (l.type === 'extension_ui_request' && l.method === 'select') send({ type: 'extension_ui_response', id: l.id, value: l.options[0] })
    if (l.type === 'extension_ui_request' && l.method === 'confirm') send({ type: 'extension_ui_response', id: l.id, cancelled: true })
  }
})
const count = (type) => lines.filter((l) => l.type === type).length
async function run(command) {
  const n = count('agent_settled')
  send({ type: 'prompt', ...command })
  while (count('agent_settled') === n) await new Promise((r) => setTimeout(r, 5))
  return lines.findLast((l) => l.type === 'message_end' && l.message.role === 'assistant').message.content[0].text
}

send({ id: 'perm', type: 'prompt', message: '/opm-permissions ask' })
const png = Buffer.from('png!').toString('base64')
assert.equal(
  await run({ id: 'img', message: 'look', images: [{ type: 'image', data: png, mimeType: 'image/png' }] }),
  'I received 1 image (image/png, 4 bytes).'
)
assert.deepEqual(lines.find((l) => l.type === 'message_end' && l.message.role === 'user').message.content, [
  { type: 'text', text: 'look' },
  { type: 'image', data: png, mimeType: 'image/png' }
])
assert.equal(await run({ id: 'sel', message: 'select: go' }), 'Extension UI answer: value=Allow once.')
assert.equal(await run({ id: 'conf', message: 'confirm: go' }), 'Extension UI answer: cancelled.')
await run({ id: 'busy', message: 'busy: go' })
const sub = lines.filter((l) => l.type === 'tool_execution_update' && l.toolName === 'subagent')
assert.equal(sub[0].partialResult.details.results[0].status, 'running')
assert.equal(lines.find((l) => l.type === 'tool_execution_end' && l.toolName === 'subagent').result.details.results[0].status, 'completed')
assert.deepEqual(
  lines.filter((l) => l.type === 'response' && l.command === 'prompt').map((l) => [l.id, l.success, l.data?.disposition]),
  [['perm', true, 'handled'], ['img', true, 'started'], ['sel', true, 'started'], ['conf', true, 'started'], ['busy', true, 'started']]
)
assert.equal(await run({ id: 'todo', message: 'todo: plan' }), 'Two of five done.')
const todos = lines.filter((l) => l.type === 'tool_execution_end' && l.toolName === 'todo')
assert.deepEqual(todos.map((l) => l.result.content[0].text).slice(-2), ['Todo #1 completed', 'Todo #2 completed'])
assert.deepEqual(todos.at(-1).result.details, {
  action: 'toggle',
  todos: ['Read the README', 'Find the entry point', 'Fix the failing test', 'Run the tests', 'Update the changelog'].map(
    (text, i) => ({ id: i + 1, text, done: i < 2 })
  ),
  nextId: 6
})
assert.equal(todos[0].result.details.todos.length, 1)
// Panels: commands, stats, auto-compaction, manual compaction.
async function ask(command) {
  send(command)
  for (;;) {
    const r = lines.find((l) => l.type === 'response' && l.id === command.id)
    if (r) return r
    await new Promise((res) => setTimeout(res, 5))
  }
}
const commands = (await ask({ id: 'cmds', type: 'get_commands' })).data.commands
assert.deepEqual(commands.map((c) => c.source), ['extension', 'extension', 'extension', 'extension', 'prompt', 'skill'])
assert.deepEqual(
  commands.slice(3).map(({ sourceInfo: { source, scope, origin } }) => [source, scope, origin]),
  [['cli', 'temporary', 'top-level'], ['local', 'project', 'top-level'], ['local', 'user', 'top-level']]
)
assert.ok(commands.every((c) => isAbsolute(c.sourceInfo.path)))
assert.match(commands[0].sourceInfo.path, /resources[\\/]pi-extensions[\\/]opm-permissions\.ts$/)
assert.equal((await ask({ id: 'st1', type: 'get_session_stats' })).data.contextUsage.tokens, 15400)
await ask({ id: 'auto', type: 'set_auto_compaction', enabled: false })
assert.equal((await ask({ id: 'gs', type: 'get_state' })).data.autoCompactionEnabled, false)
const compacting = ask({ id: 'cmp', type: 'compact' })
while (!lines.some((l) => l.type === 'compaction_start')) await new Promise((res) => setTimeout(res, 5))
assert.equal((await ask({ id: 'gs2', type: 'get_state' })).data.isCompacting, true)
const compact = await compacting
assert.equal((await ask({ id: 'gs3', type: 'get_state' })).data.isCompacting, false)
assert.deepEqual([compact.data.tokensBefore, compact.data.estimatedTokensAfter], [15400, 3200])
assert.deepEqual(
  lines.filter((l) => l.type.startsWith('compaction_')).map((l) => [l.type, l.reason]),
  [['compaction_start', 'manual'], ['compaction_end', 'manual']]
)
assert.equal((await ask({ id: 'st2', type: 'get_session_stats' })).data.contextUsage.tokens, null) // like Pi, until the next reply
await run({ id: 'after', message: 'hello' })
assert.equal((await ask({ id: 'st3', type: 'get_session_stats' })).data.contextUsage.tokens, 3200)

// builtins: fork at a user message continues in a new file without it; the tree and the last reply follow.
const forkable = (await ask({ id: 'fm', type: 'get_fork_messages' })).data.messages
assert.deepEqual(forkable.map((m) => m.text).slice(-1), ['hello'])
const lastText = (await ask({ id: 'lt', type: 'get_last_assistant_text' })).data.text
assert.ok(typeof lastText === 'string' && lastText.length > 0)
const before = (await ask({ id: 'gs4', type: 'get_state' })).data.messageCount
const forked = await ask({ id: 'fk', type: 'fork', entryId: forkable.at(-1).entryId })
assert.deepEqual(forked.data, { text: 'hello', cancelled: false })
const after = (await ask({ id: 'gs5', type: 'get_state' })).data
assert.ok(after.messageCount < before && isAbsolute(after.sessionFile))
const { tree, leafId } = (await ask({ id: 'tr', type: 'get_tree' })).data
assert.equal(tree.length, 1)
assert.ok(leafId)
assert.equal((await ask({ id: 'cl', type: 'clone' })).data.cancelled, false)
assert.notEqual((await ask({ id: 'gs6', type: 'get_state' })).data.sessionFile, after.sessionFile)
p.stdin.end()
