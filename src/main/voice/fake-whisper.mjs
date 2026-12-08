// Test double for whisper-cli: behaviour picked by FAKE_WHISPER (ok, fail, hang). Records its argv and whether -f existed.
import { existsSync, writeFileSync } from 'node:fs'

const args = process.argv.slice(2)
const file = args[args.indexOf('-f') + 1]
if (process.env.FAKE_WHISPER_LOG) writeFileSync(process.env.FAKE_WHISPER_LOG, JSON.stringify({ args, existed: existsSync(file) }))
const mode = process.env.FAKE_WHISPER ?? 'ok'
if (mode === 'ok') process.stdout.write('\n  Hello from the microphone.  \n')
else if (mode === 'fail') {
  process.stderr.write('whisper_init: failed to load model\n')
  process.exit(3)
} else setInterval(() => {}, 1000)
