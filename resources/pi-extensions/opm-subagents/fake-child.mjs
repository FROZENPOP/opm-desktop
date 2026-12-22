// Test stand-in for Pi's CLI script: the subagent tests put this path in process.argv[1].
// FAKE_CHILD picks the behaviour (ok, slow, fail, hang, big, split, many); a task starting with "slow", "fail" or
// "hang" picks it for that child alone (parallel tests). FAKE_CHILD_LOG gets one JSON line per event.
import { appendFileSync } from 'node:fs'
import { spawn } from 'node:child_process'

const mode = /^Task: (slow|fail|hang)\b/.exec(process.argv.at(-1) ?? '')?.[1] ?? process.env.FAKE_CHILD ?? 'ok'
const log = (entry) => process.env.FAKE_CHILD_LOG && appendFileSync(process.env.FAKE_CHILD_LOG, JSON.stringify(entry) + '\n')
const reply = (text) =>
  process.stdout.write(
    JSON.stringify({
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text }],
        usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { total: 0 } },
        model: 'fake',
        stopReason: 'stop'
      }
    }) + '\r\n'
  )

log({ event: 'start', pid: process.pid, argv: process.argv.slice(2), level: process.env.OPM_PERMISSION_LEVEL, at: Date.now() })

if (mode === 'fail') {
  process.stderr.write('loading model...\nError: model not found\n')
  process.exit(3)
} else if (mode === 'hang') {
  const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  // In a process group of its own, as Pi starts its tools on macOS: killing the child's group would miss it.
  // It holds this child's stdout, so the parent's 'close' waits for it.
  const group = process.platform === 'win32' ? undefined : spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'inherit', 'ignore'], detached: true })
  log({ event: 'hang', pid: process.pid, grandchild: grandchild.pid, group: group?.pid })
  setInterval(() => {}, 1000)
} else if (mode === 'split') {
  // One JSON line written in two chunks that split the euro sign's three bytes.
  const message = {
    role: 'assistant',
    content: [{ type: 'text', text: 'price: 5 €' }],
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { total: 0 } },
    model: 'fake',
    stopReason: 'stop'
  }
  const line = Buffer.from(JSON.stringify({ type: 'message_end', message }) + '\n')
  const cut = line.indexOf(Buffer.from('€')) + 1
  process.stdout.write(line.subarray(0, cut))
  setTimeout(() => process.stdout.write(line.subarray(cut)), 100)
} else if (mode === 'many') {
  // 200 transcript items with long texts, as a long child run would send.
  for (let i = 0; i < 199; i++) reply(`step ${i} ${'y'.repeat(3000)}`)
  reply('done')
} else if (mode === 'big' && process.argv.at(-1) === 'Task: big') {
  reply(Array.from({ length: 3000 }, (_, i) => `line ${i} ${'x'.repeat(30)}`).join('\n'))
} else {
  const finish = () => {
    reply(`echo: ${process.argv[process.argv.length - 1]}`)
    log({ event: 'end', pid: process.pid, at: Date.now() })
  }
  if (mode === 'slow') setTimeout(finish, 300)
  else finish()
}
