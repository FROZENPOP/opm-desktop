import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { resolve } from 'node:path'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createJsonlParser, piCommand, PiProcess, setAppPath, spawnPi, startPi, type PiChild } from './pi-process'

interface FakeChild {
  child: PiChild
  written: Record<string, unknown>[]
  reply: (r: object) => boolean
}

function fakeChild(): FakeChild {
  const emitter = new EventEmitter()
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const written: Record<string, unknown>[] = []
  stdin.on('data', createJsonlParser((r) => written.push(r as Record<string, unknown>), () => {}))
  const child = Object.assign(emitter, { stdin, stdout, stderr, pid: undefined, kill: () => true })
  const reply = (r: object): boolean => stdout.write(JSON.stringify(r) + '\n')
  return { child: child as unknown as PiChild, written, reply }
}

const tick = (): Promise<void> => new Promise((r) => setImmediate(r))

describe('JSONL framing', () => {
  const collect = (): { records: unknown[]; feed: (c: Buffer | string) => void } => {
    const records: unknown[] = []
    return { records, feed: createJsonlParser((r) => records.push(r), () => {}) }
  }

  it('joins a record split across chunks', () => {
    const { records, feed } = collect()
    feed('{"type":"a",')
    feed('"n":1}')
    expect(records).toEqual([])
    feed('\n')
    expect(records).toEqual([{ type: 'a', n: 1 }])
  })

  it('splits several records in one chunk', () => {
    const { records, feed } = collect()
    feed('{"n":1}\n{"n":2}\n{"n":3}\n')
    expect(records).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }])
  })

  it('strips CRLF endings', () => {
    const { records, feed } = collect()
    feed('{"n":1}\r\n{"n":2}\r\n')
    expect(records).toEqual([{ n: 1 }, { n: 2 }])
  })

  it('keeps U+2028 and U+2029 inside JSON strings', () => {
    const { records, feed } = collect()
    feed(Buffer.from('{"t":"a b c"}\n', 'utf8'))
    expect(records).toEqual([{ t: 'a b c' }])
  })

  it('decodes a multi-byte character split across buffers', () => {
    const { records, feed } = collect()
    const bytes = Buffer.from('{"t":"π"}\n', 'utf8')
    feed(bytes.subarray(0, 7))
    feed(bytes.subarray(7))
    expect(records).toEqual([{ t: 'π' }])
  })
})

describe('correlation', () => {
  it('resolves requests answered in reverse order to the right callers', async () => {
    const f = fakeChild()
    const pi = new PiProcess(f.child)
    const a = pi.send({ type: 'get_state' })
    const b = pi.send({ type: 'get_messages' })
    await tick()
    const [ra, rb] = f.written
    expect(ra.type).toBe('get_state')
    expect(ra.id).not.toBe(rb.id)
    f.reply({ id: rb.id, type: 'response', command: 'get_messages', success: true, data: 'B' })
    f.reply({ id: ra.id, type: 'response', command: 'get_state', success: true, data: 'A' })
    expect(await a).toEqual({ ok: true, data: 'A' })
    expect(await b).toEqual({ ok: true, data: 'B' })
  })

  it('turns success:false into { ok: false, error }', async () => {
    const f = fakeChild()
    const pi = new PiProcess(f.child)
    const p = pi.send({ type: 'set_model' })
    await tick()
    f.reply({ id: f.written[0].id, type: 'response', command: 'set_model', success: false, error: 'Model not found' })
    expect(await p).toEqual({ ok: false, error: 'Model not found' })
  })

  it('sends events without an id to listeners, not to a pending request', async () => {
    const f = fakeChild()
    const pi = new PiProcess(f.child)
    const events: unknown[] = []
    pi.on('event', (e) => events.push(e))
    const p = pi.send({ type: 'prompt', message: 'hi' })
    let settled = false
    void p.then(() => (settled = true))
    await tick()
    f.reply({ type: 'agent_start' })
    await tick()
    expect(events).toEqual([{ type: 'agent_start' }])
    expect(settled).toBe(false)
  })

  it('forwards extension dialogs as events without answering them', async () => {
    const f = fakeChild()
    const pi = new PiProcess(f.child)
    const events: unknown[] = []
    pi.on('event', (e) => events.push(e))
    const request = { type: 'extension_ui_request', id: 'u1', method: 'select', title: 'Pick', options: ['A', 'B'] }
    f.reply(request)
    await tick()
    expect(events).toEqual([request])
    expect(f.written).toEqual([])
  })

  it('respondExtensionUi writes exactly one extension_ui_response line with that id', async () => {
    const f = fakeChild()
    const pi = new PiProcess(f.child)
    pi.respondExtensionUi({ id: 'u1', value: 'A' })
    await tick()
    expect(f.written).toEqual([{ id: 'u1', value: 'A', type: 'extension_ui_response' }])
  })
})

describe('command line', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    setAppPath(process.cwd())
  })

  it('is a constant: binary, --mode rpc and the three quoted bundled extensions, no caller input', () => {
    const app = resolve('Program Files/OPM & Co')
    setAppPath(app)
    const ext = (p: string): string => `--extension "${resolve(app, 'resources/pi-extensions', p)}"`
    vi.stubEnv('OPM_PI_BIN', 'node fake.mjs')
    expect(piCommand()).toBe(`node fake.mjs --mode rpc ${ext('opm-permissions.ts')} ${ext('opm-subagents/index.ts')} ${ext('opm-web.ts')}`)
    vi.stubEnv('OPM_PI_BIN', '')
    vi.stubEnv('PATH', resolve('test/fake-bin'))
    expect(() => piCommand()).toThrow(/Could not find `pi`/)
  })

  it.each([resolve('a"b'), resolve('100%/app')])('refuses to start from %s with a readable error', async (path) => {
    setAppPath(path)
    vi.stubEnv('OPM_PI_BIN', 'node fake.mjs')
    expect(() => piCommand()).toThrow(/contains " or %.*Move the app/)
    await expect(startPi(process.cwd())).rejects.toThrow(/contains " or %/)
  })
})

describe('close()', () => {
  it('kills a child that ignores stdin EOF once the timeout passes', async () => {
    const f = fakeChild()
    const kill = vi.fn(() => {
      ;(f.child as unknown as EventEmitter).emit('exit', null)
      return true
    })
    f.child.kill = kill
    const pi = new PiProcess(f.child)
    await pi.close(20)
    expect(kill).toHaveBeenCalledWith('SIGKILL')
    expect(pi.exit).toEqual({ code: null, stderrTail: '' })
  })
})

describe('lifecycle against the fake Pi', () => {
  const fake = resolve('test/fake-pi/fake-pi.mjs')
  let pi: PiProcess | undefined
  afterEach(async () => {
    await pi?.close()
    pi = undefined
    vi.unstubAllEnvs()
  })

  // A folder name cmd.exe would choke on if anything from it reached the command line.
  const weirdDir = (): string => mkdtempSync(resolve(tmpdir(), 'opm & !x! ^y %PATH% '))

  const start = (): PiProcess => {
    vi.stubEnv('OPM_PI_BIN', `node "${fake}"`)
    pi = spawnPi(weirdDir())
    return pi
  }

  it('answers get_state and closes within 5 s', async () => {
    const p = start()
    const r = await p.send<{ sessionId: string }>({ type: 'get_state' })
    expect(r).toMatchObject({ ok: true, data: { sessionId: 'fake-session' } })
    const t = Date.now()
    await p.close()
    expect(Date.now() - t).toBeLessThan(5000)
    expect(p.exit).toEqual({ code: 0, stderrTail: expect.stringContaining('fake-pi ready') })
  })

  it('resumes through switch_session, even with shell metacharacters in the path', async () => {
    vi.stubEnv('OPM_PI_BIN', `node "${fake}"`)
    const dir = weirdDir()
    const file = resolve(dir, 'a & b %PATH% ^!.jsonl')
    pi = await startPi(dir, file)
    expect(await pi.send({ type: 'get_state' })).toMatchObject({ ok: true, data: { sessionFile: file } })
  })

  it('a failed or cancelled switch rejects with a readable error', async () => {
    vi.stubEnv('OPM_PI_BIN', `node "${fake}"`)
    await expect(startPi(weirdDir(), 'C:\\missing.jsonl')).rejects.toThrow('Could not resume the session: Session file not found')
    await expect(startPi(weirdDir(), 'C:\\cancel.jsonl')).rejects.toThrow('cancelled by an extension')
  })

  it('gives up on a Pi that never answers and kills it', async () => {
    vi.stubEnv('OPM_PI_BIN', `node "${fake}"`)
    vi.stubEnv('FAKE_PI_HUNG', '1')
    let spawned: PiProcess | undefined
    await expect(startPi(weirdDir(), undefined, { timeoutMs: 300, onSpawn: (p) => (spawned = p) })).rejects.toThrow(
      'Pi did not answer within 0.3 s.'
    )
    expect(spawned?.exit).toBeDefined()
  })

  it('a Pi that cannot start rejects with its real reason', async () => {
    vi.stubEnv('OPM_PI_BIN', 'no-such-binary-xyz')
    await expect(startPi(weirdDir())).rejects.toThrow(/Pi exited \(code \d+\)\.[\s\S]*no-such-binary-xyz/)
  })

  // ponytail: inline stand-in until chat's 'select:' fake-Pi scenario merges; then spawn test/fake-pi with that prompt.
  it('an extension select reaches the listener unanswered; respondExtensionUi gets exactly one line back to Pi', async () => {
    const script = `
      const out = (r) => process.stdout.write(JSON.stringify(r) + String.fromCharCode(10))
      out({ type: 'extension_ui_request', id: 'ui_1', method: 'select', title: 'Pick', options: ['A', 'B'] })
      let buf = ''
      process.stdin.on('data', (d) => {
        buf += d
        const lines = buf.split(String.fromCharCode(10))
        buf = lines.pop()
        for (const line of lines) out({ type: 'got', line: JSON.parse(line) })
      })`
    const p = (pi = new PiProcess(spawn('node', ['-e', script], { stdio: 'pipe' })))
    const events: Record<string, unknown>[] = []
    p.on('event', (e) => events.push(e as Record<string, unknown>))
    await vi.waitFor(() => expect(events).toEqual([{ type: 'extension_ui_request', id: 'ui_1', method: 'select', title: 'Pick', options: ['A', 'B'] }]))
    await new Promise((r) => setTimeout(r, 100)) // main must not have answered on its own
    expect(events).toHaveLength(1)
    p.respondExtensionUi({ id: 'ui_1', value: 'B' })
    await vi.waitFor(() => expect(events).toHaveLength(2))
    await new Promise((r) => setTimeout(r, 100))
    expect(events.slice(1)).toEqual([{ type: 'got', line: { id: 'ui_1', value: 'B', type: 'extension_ui_response' } }])
  })

  it('rejects pending requests and reports the stderr tail when the child is killed', async () => {
    const child = spawn('node', [fake], { stdio: 'pipe' })
    const p = (pi = new PiProcess(child))
    await p.send({ type: 'get_state' }) // stderr banner is written before stdin is read
    const exits: unknown[] = []
    p.on('exit', (e) => exits.push(e))
    child.kill('SIGKILL') // the exit event is async, so this request is still pending when the child dies
    const pending = p.send({ type: 'get_messages' })
    await expect(pending).rejects.toThrow(/Pi exited/)
    expect(exits).toEqual([{ code: null, stderrTail: expect.stringContaining('fake-pi ready') }])
    expect(await p.send({ type: 'get_state' })).toEqual({ ok: false, error: 'Pi is not running.' })
  })
})
