import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { join, resolve } from 'node:path'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createJsonlParser, MAX_LINE, extensionsDir, piCommand, PiProcess, processTree, setExtensionsDir, spawnPi, startPi, type PiChild } from './pi-process'

// Real processes throughout; with `fail` set, /bin/ps alone fails.
const ps = vi.hoisted(() => ({ fail: false, calls: 0 }))
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>()
  return {
    ...real,
    execFile: (file: string, args: string[], opts: object, cb: (err: Error | null, out: string) => void) => {
      if (file === '/bin/ps') ps.calls++
      if (file !== '/bin/ps' || !ps.fail) return real.execFile(file, args, opts, cb)
      setImmediate(() => cb(new Error('ps failed'), ''))
      return undefined
    }
  }
})

interface FakeChild {
  child: PiChild
  written: Record<string, unknown>[]
  reply: (r: object) => boolean
  stdout: PassThrough
  stderr: PassThrough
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
  return { child: child as unknown as PiChild, written, reply, stdout, stderr }
}

const tick = (): Promise<void> => new Promise((r) => setImmediate(r))
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

describe('a question holds up what Pi says after it', () => {
  const question = (id: string): object => ({ type: 'extension_ui_request', id, method: 'select', title: 't', options: [] })
  const setUp = (): FakeChild & { pi: PiProcess; seen: string[]; go: (() => void)[] } => {
    const f = fakeChild()
    const pi = new PiProcess(f.child)
    const seen: string[] = []
    const go: (() => void)[] = []
    pi.on('event', (e) => seen.push((e as { id?: string }).id ?? e.type))
    pi.on('exit', () => seen.push('exit'))
    pi.asking = async (ask) => {
      const r = await ask({ type: 'get_state' }).catch(() => undefined)
      if (r) seen.push(`asked ${String(r.ok)}`)
      await new Promise<void>((r) => go.push(r))
      return '/w'
    }
    return { ...f, pi, seen, go }
  }

  it('in order, answers to commands too; only what is asked meanwhile is answered at once', async () => {
    const { pi, seen, go, reply, written } = setUp()
    void pi.send({ type: 'get_messages' }, () => seen.push('messages'))
    reply({ type: 'turn_start' })
    reply(question('q1'))
    reply({ type: 'turn_end' })
    reply({ type: 'response', id: '1', success: true })
    reply(question('q2'))
    reply({ type: 'agent_end' })
    await tick()
    expect(seen).toEqual(['turn_start'])
    reply({ type: 'response', id: written.find((c) => c.type === 'get_state')!.id, success: true })
    await tick()
    expect(seen).toEqual(['turn_start', 'asked true'])
    go[0]()
    await tick()
    expect(seen).toEqual(['turn_start', 'asked true', 'q1', 'turn_end', 'messages'])
    reply({ type: 'response', id: written.findLast((c) => c.type === 'get_state')!.id, success: true })
    await tick()
    go[1]()
    await tick()
    expect(seen.slice(5)).toEqual(['asked true', 'q2', 'agent_end'])
  })

  it('when Pi ends meanwhile the rest still comes, and the question nobody can answer does not', async () => {
    const { child, seen, reply } = setUp()
    reply(question('q1'))
    reply({ type: 'turn_end' })
    reply({ type: 'extension_ui_request', id: 's', method: 'setStatus', statusKey: 'opm-folder', statusText: JSON.stringify({ cwd: resolve('/w') }) })
    await tick()
    ;(child as unknown as EventEmitter).emit('close', 1)
    await tick()
    expect(seen).toEqual(['turn_end', 'exit'])
  })

  it('what opm-permissions says of the folder is kept for main, and one for an approval goes with the very next thing', async () => {
    const { pi, seen, reply } = setUp()
    const told: unknown[] = []
    const got: unknown[] = []
    pi.on('event', (e) => got.push((e as { cwd?: unknown }).cwd))
    pi.asking = async (_ask, t) => {
      told.push(t?.cwd)
      return t?.cwd
    }
    const [w, v] = [resolve('/w'), resolve('/v')]
    const status = (statusKey: string, statusText: unknown): void => void reply({ type: 'extension_ui_request', id: 's', method: 'setStatus', statusKey, statusText })
    status('opm-folder', JSON.stringify({ cwd: w }))
    status('opm-approval', JSON.stringify({ cwd: v }))
    reply(question('q1'))
    reply(question('q2'))
    status('opm-approval', JSON.stringify({ cwd: v }))
    reply({ type: 'turn_start' })
    reply(question('q3'))
    for (const bad of ['{', 'null', '{"cwd":1}', '{"cwd":"rel"}', undefined]) {
      status('opm-folder', bad)
      status('opm-approval', bad)
    }
    reply(question('q4'))
    status('other', 'x')
    await tick()
    expect(told).toEqual([w, v, undefined, undefined, undefined])
    expect(seen).toEqual(['q1', 'q2', 'turn_start', 'q3', 'q4', 's'])
    expect(got).toEqual([v, null, undefined, null, null, undefined])
  })

  it('a question that runs out while it is held never comes; another has the time that is left', async () => {
    const { pi, seen, go, reply } = setUp()
    const left: unknown[] = []
    pi.on('event', (e) => left.push((e as { timeout?: number }).timeout))
    pi.asking = () => new Promise((r) => go.push(() => r('/w')))
    reply({ ...question('long'), timeout: 5000 })
    reply({ ...question('short'), timeout: 30 })
    reply({ type: 'turn_end' })
    await sleep(60)
    go[0]()
    await tick()
    go[1]()
    await tick()
    expect(seen).toEqual(['long', 'turn_end'])
    expect(left[0]).toBeGreaterThan(4000)
    expect(left[0]).toBeLessThan(4960)
  })

  it('a notice is no question', async () => {
    const { seen, reply } = setUp()
    reply({ type: 'extension_ui_request', id: 'n', method: 'notify', message: 'x' })
    await tick()
    expect(seen).toEqual(['n'])
  })
})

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

  // 30 MB in 1 KB chunks, as one line and as many: framed fast, and every character is scanned at most once.
  it.each([
    ['one 30 MB line', [`{"t":"${'x'.repeat(30 * 2 ** 20)}"}\n`]],
    ['30 MB of 300-byte lines', [Array.from({ length: 100_000 }, (_, i) => `{"n":${i},"t":"${'y'.repeat(300)}"}\n`).join('')]]
  ])('frames %s arriving in 1 KB chunks in linear time', (_, [input]) => {
    let count = 0
    const feed = createJsonlParser(() => count++, () => {})
    const chunks: string[] = []
    for (let i = 0; i < input.length; i += 1024) chunks.push(input.slice(i, i + 1024))
    const t = performance.now()
    for (const c of chunks) feed(c)
    expect(performance.now() - t).toBeLessThan(1000)
    expect(count).toBe(input.startsWith('{"t"') ? 1 : 100_000)

    let scanned = 0
    const indexOf = String.prototype.indexOf
    const spy = vi.spyOn(String.prototype, 'indexOf').mockImplementation(function (this: string, s: string, from?: number) {
      const at = indexOf.call(this, s, from)
      scanned += (at === -1 ? this.length : at + 1) - (from ?? 0)
      return at
    })
    try {
      const again = createJsonlParser(() => {}, () => {})
      for (const c of chunks) again(c)
    } finally {
      spy.mockRestore()
    }
    expect(scanned).toBeLessThanOrEqual(input.length)
  })

  it('calls onTooLong once for a line over the cap, split or whole, and ignores the rest', () => {
    for (const parts of [['x'.repeat(600), 'x'.repeat(600)], ['x'.repeat(1100) + '\n{"n":1}\n']]) {
      const records: unknown[] = []
      const tooLong = vi.fn()
      const feed = createJsonlParser((r) => records.push(r), () => {}, tooLong, 1024)
      feed('{"n":0}\n')
      for (const p of parts) feed(p)
      feed('{"n":2}\n')
      expect(tooLong).toHaveBeenCalledTimes(1)
      expect(records).toEqual([{ n: 0 }])
    }
  })

  it('accepts a line exactly at the cap', () => {
    const records: unknown[] = []
    const tooLong = vi.fn()
    const line = `{"t":"${'x'.repeat(1016)}"}`
    expect(line.length).toBe(1024)
    const feed = createJsonlParser((r) => records.push(r), () => {}, tooLong, 1024)
    feed(line.slice(0, 500))
    feed(line.slice(500) + '\n')
    expect(tooLong).not.toHaveBeenCalled()
    expect(records).toHaveLength(1)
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
    setExtensionsDir(resolve('resources/pi-extensions'))
  })

  it('takes the extensions from resources/pi-extensions beside a packaged app, else from the app folder', () => {
    const res = resolve('Programs/OPM Desktop/resources')
    const appPath = resolve(res, 'app.asar')
    expect(extensionsDir(true, res, appPath)).toBe(join(res, 'pi-extensions'))
    expect(extensionsDir(false, res, resolve('repo'))).toBe(join(resolve('repo'), 'resources', 'pi-extensions'))
  })

  it('is a constant: binary, --mode rpc and the seven quoted bundled extensions, no caller input', () => {
    const app = resolve('Program Files/OPM & Co')
    setExtensionsDir(extensionsDir(true, app, resolve(app, 'app.asar')))
    const ext = (p: string): string => `--extension "${resolve(app, 'pi-extensions', p)}"`
    vi.stubEnv('OPM_PI_BIN', 'node fake.mjs')
    const names = ['opm-permissions.ts', 'opm-subagents/index.ts', 'opm-web.ts', 'opm-context.ts', 'opm-todo.ts', 'opm-undo.ts', 'opm-move.ts']
    expect(piCommand()).toBe(`node fake.mjs --mode rpc ${names.map(ext).join(' ')}`)
    for (const n of names) expect(existsSync(resolve('resources/pi-extensions', n))).toBe(true)
    vi.stubEnv('OPM_PI_BIN', '')
    vi.stubEnv('PATH', resolve('test/fake-bin'))
    expect(() => piCommand()).toThrow(/Could not find `pi`/)
  })

  it.each([resolve('a"b'), resolve('100%/app')])('refuses to start from %s with a readable error', async (path) => {
    setExtensionsDir(extensionsDir(false, '', path))
    vi.stubEnv('OPM_PI_BIN', 'node fake.mjs')
    expect(() => piCommand()).toThrow(/contains " or %.*Move the app/)
    await expect(startPi(process.cwd())).rejects.toThrow(/contains " or %/)
  })
})

describe('exit info', () => {
  const emitter = (f: FakeChild): EventEmitter => f.child as unknown as EventEmitter

  it('is built on close, so stderr written after exit is in the reason', async () => {
    const f = fakeChild()
    const pi = new PiProcess(f.child)
    const exits: unknown[] = []
    pi.on('exit', (e) => exits.push(e))
    const pending = pi.send({ type: 'get_state' })
    emitter(f).emit('exit', 3)
    f.stderr.write('Error: model file is corrupt\n')
    await tick()
    expect(exits).toEqual([])
    emitter(f).emit('close', 3)
    expect(exits).toEqual([{ code: 3, stderrTail: 'Error: model file is corrupt\n' }])
    await expect(pending).rejects.toThrow('Pi exited (code 3). Error: model file is corrupt')
  })

  it('a line over the cap kills Pi and the exit says why', async () => {
    const f = fakeChild()
    const kill = vi.fn(() => {
      f.stderr.write('killed\n')
      setImmediate(() => emitter(f).emit('close', null))
      return true
    })
    f.child.kill = kill
    const pi = new PiProcess(f.child, 1024 * 1024)
    const exits: { stderrTail: string }[] = []
    pi.on('exit', (e) => exits.push(e))
    f.stderr.write('fake-pi ready\n')
    for (let i = 0; i < 2048; i++) f.stdout.write('x'.repeat(1024))
    await vi.waitFor(() => expect(exits).toHaveLength(1))
    expect(kill).toHaveBeenCalledTimes(1)
    expect(exits[0].stderrTail).toBe('fake-pi ready\nkilled\nPi sent a line over 1 MB')
    expect(pi.exit?.code).toBeNull()
  })

  it('the real cap is 128 MB', () => {
    expect(MAX_LINE).toBe(128 * 2 ** 20)
  })
})

describe('close()', () => {
  it('kills a child that ignores stdin EOF once the timeout passes', async () => {
    const f = fakeChild()
    const kill = vi.fn(() => {
      ;(f.child as unknown as EventEmitter).emit('close', null)
      return true
    })
    f.child.kill = kill
    const pi = new PiProcess(f.child)
    await pi.close(20)
    expect(kill).toHaveBeenCalledWith('SIGKILL')
    expect(pi.exit).toEqual({ code: null, stderrTail: '' })
  })

  it.each([
    ['answers', 5],
    ['does not answer', 500]
  ])("a Pi that %s what goes first: its input ends within %i ms, and only what is left for then goes to it, and nothing after that", async (what, ms) => {
    vi.useFakeTimers()
    try {
      const f = fakeChild()
      const pi = new PiProcess(f.child)
      const ended = vi.fn()
      f.child.stdin?.on('finish', ended)
      const late = vi.fn(() => void pi.send({ type: 'steer', message: 'last' }))
      void pi.close(undefined, { done: pi.send({ type: 'clear_queue' }), late })
      await vi.advanceTimersByTimeAsync(4)
      expect([f.written.length, ended.mock.calls.length]).toEqual([1, 0])
      if (what === 'answers') f.reply({ type: 'response', id: '1', success: true })
      await vi.advanceTimersByTimeAsync(ms - 4)
      expect(ended).toHaveBeenCalledOnce()
      expect(await pi.send({ type: 'steer', message: 'late' })).toEqual({ ok: false, error: 'Pi is not running.' })
      expect(f.written.length).toBe(what === 'answers' ? 1 : 2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives up 5 s after a kill that did not work, so quitting always ends', async () => {
    vi.useFakeTimers()
    try {
      const f = fakeChild()
      const kill = vi.fn(() => false)
      f.child.kill = kill
      const done = vi.fn()
      void new PiProcess(f.child).close().then(done)
      await vi.advanceTimersByTimeAsync(9_900)
      expect(kill).toHaveBeenCalledOnce()
      expect(done).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(200)
      expect(done).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('processTree', () => {
  // 10 is ours; 20 the shell, 30 Pi, 40 and 50 its tools; 60 someone else's.
  const ps = '    1     0\n   10     1\n   50    40\n   20    10\n   30    20\n   40    30\n   41    30\n   60     1\n'
  it('lists a child and every descendant, parents first', () => {
    expect(processTree(ps, 20, 10)).toEqual([20, 30, 40, 41, 50])
  })
  it('is empty when the pid is gone or is not our child any more', () => {
    expect(processTree(ps, 99, 10)).toEqual([])
    expect(processTree(ps, 60, 10)).toEqual([])
    expect(processTree('', 20, 10)).toEqual([])
  })
})

describe.skipIf(process.platform === 'win32')('killing real processes on macOS', () => {
  afterEach(() => vi.unstubAllEnvs())
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  const temp = (): string => mkdtempSync(resolve(tmpdir(), 'opm-kill-'))
  const read = async (file: string): Promise<number[]> => {
    await vi.waitFor(() => expect(readFileSync(file, 'utf8')).toMatch(/\n$/), { timeout: 10_000 })
    return readFileSync(file, 'utf8').trim().split(' ').map(Number)
  }

  it('close() kills the shell, a Pi that ignores stdin ending, and its grandchild in its own process group', async () => {
    const dir = temp()
    const pids = resolve(dir, 'pids')
    const script = resolve(dir, 'stubborn.mjs')
    writeFileSync(
      script,
      `import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
process.stdin.resume()
setInterval(() => {}, 1 << 30)
const tool = spawn('/bin/sleep', ['300'], { detached: true, stdio: 'ignore' })
writeFileSync(${JSON.stringify(pids)}, [process.ppid, process.pid, tool.pid].join(' ') + '\\n')
`
    )
    // Two commands, so sh stays as Pi's parent instead of becoming it.
    vi.stubEnv('OPM_PI_BIN', `true; node "${script}"`)
    const pi = spawnPi(dir)
    const [sh, node, tool] = await read(pids)
    expect(sh).not.toBe(process.pid)
    expect([sh, node, tool].map(alive)).toEqual([true, true, true])
    await pi.close(100)
    expect(pi.exit).toBeDefined()
    await vi.waitFor(() => expect([sh, node, tool].map(alive)).toEqual([false, false, false]), { timeout: 5000 })
  }, 20_000)

  it('close() still kills Pi itself when ps fails', async () => {
    const dir = temp()
    const pids = resolve(dir, 'pids')
    const script = resolve(dir, 'stubborn.mjs')
    writeFileSync(
      script,
      `import { writeFileSync } from 'node:fs'
process.stdin.resume()
setInterval(() => {}, 1 << 30)
writeFileSync(${JSON.stringify(pids)}, process.pid + '\\n')
`
    )
    vi.stubEnv('OPM_PI_BIN', `node "${script}"`)
    const pi = spawnPi(dir)
    const [node] = await read(pids)
    ps.fail = true
    ps.calls = 0
    try {
      await pi.close(100)
      expect(ps.calls).toBe(1)
      expect(pi.exit).toBeDefined()
      await vi.waitFor(() => expect(alive(node)).toBe(false), { timeout: 5000 })
    } finally {
      ps.fail = false
      if (alive(node)) process.kill(node, 'SIGKILL')
    }
  }, 20_000)

  it('close() still ends when Pi exits but a program it left behind holds its output open', async () => {
    const dir = temp()
    const pids = resolve(dir, 'pids')
    const script = resolve(dir, 'leaves.mjs')
    writeFileSync(
      script,
      `import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
const left = spawn('/bin/sleep', ['300'], { detached: true, stdio: ['ignore', 'inherit', 'inherit'] })
left.unref()
writeFileSync(${JSON.stringify(pids)}, left.pid + '\\n')
`
    )
    vi.stubEnv('OPM_PI_BIN', `node "${script}"`)
    const pi = spawnPi(dir)
    const [left] = await read(pids)
    try {
      await pi.close(300)
      expect(pi.exit?.code).toBe(0)
    } finally {
      process.kill(left, 'SIGKILL')
    }
  }, 20_000)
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

  // cmd.exe looks in the current folder before PATH. A node.cmd planted in the session folder must not run for the
  // `node` in the command line, and Pi gets NoDefaultCurrentDirectoryInExePath=1 for the commands it runs itself.
  it('starts Pi with NoDefaultCurrentDirectoryInExePath=1, so cmd never runs a program planted in the session folder', async () => {
    const dir = weirdDir()
    const script = resolve(mkdtempSync(resolve(tmpdir(), 'opm-env-')), 'env.mjs')
    writeFileSync(script, "process.stderr.write('env=' + process.env.NoDefaultCurrentDirectoryInExePath + '\\n')")
    writeFileSync(resolve(dir, 'node.cmd'), '@echo planted 1>&2\r\n')
    vi.stubEnv('NoDefaultCurrentDirectoryInExePath', undefined) // the parent may set it already
    vi.stubEnv('OPM_PI_BIN', `node "${script}"`)
    pi = spawnPi(dir)
    await vi.waitFor(() => expect(pi?.exit).toBeDefined(), { timeout: 10_000 })
    expect(pi.exit?.stderrTail).toBe('env=1\n')
  }, 15_000)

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

  it("a select from the fake Pi reaches the listener unanswered; respondExtensionUi's one line ends the run", async () => {
    const p = start()
    const events: Record<string, unknown>[] = []
    p.on('event', (e) => events.push(e as Record<string, unknown>))
    expect(await p.send({ type: 'prompt', message: 'select: may I?' })).toMatchObject({ ok: true })
    const isRequest = (e: Record<string, unknown>): boolean => e.type === 'extension_ui_request'
    await vi.waitFor(() => expect(events.some(isRequest)).toBe(true), { timeout: 10_000 })
    const request = events.find(isRequest)!
    expect(request).toMatchObject({ method: 'select', title: 'Allow bash: rm -rf build?', options: expect.any(Array) })
    await new Promise((r) => setTimeout(r, 300)) // main must not have answered: the run is still waiting
    expect(events.some((e) => e.type === 'agent_settled')).toBe(false)
    p.respondExtensionUi({ id: String(request.id), value: 'Deny' })
    await vi.waitFor(() => expect(events.some((e) => e.type === 'agent_settled')).toBe(true), { timeout: 5000 })
    expect(JSON.stringify(events)).toContain('Extension UI answer: value=Deny.')
  }, 20_000)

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
