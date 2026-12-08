// Self-check for the v2 fake-Pi scenarios: `node test/fake-pi/check.mjs` exits 0 or throws.
// Also a worked example of driving them: images, extension UI select/confirm, the busy run with a subagent tool.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const p = spawn(process.execPath, [fileURLToPath(new URL('./fake-pi.mjs', import.meta.url))], {
  env: { ...process.env, FAKE_PI_DELTA_MS: '1' },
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
  lines.filter((l) => l.type === 'response').map((l) => [l.id, l.success, l.data?.disposition]),
  [['perm', true, 'handled'], ['img', true, 'started'], ['sel', true, 'started'], ['conf', true, 'started'], ['busy', true, 'started']]
)
p.stdin.end()
