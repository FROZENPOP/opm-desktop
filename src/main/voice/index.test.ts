import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const FAKE = resolve(__dirname, 'fake-whisper.mjs')

// Runs the real child process, but as `node fake-whisper.mjs <args>` (a .mjs can't be exec'd directly on Windows),
// with every call's original arguments, timeout included. The hang case would wait out the real 60 s, so it is killed
// the way execFile's timeout kills (err.killed), but only once it has written its log: a node that starts slowly
// under load must still be the one that logged.
const calls = vi.hoisted(() => [] as { file: string; args: string[]; opts: Record<string, unknown> }[])
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>()
  const { readFileSync } = await import('node:fs')
  const logged = (): boolean => {
    try {
      JSON.parse(readFileSync(process.env.FAKE_WHISPER_LOG!, 'utf8'))
      return true
    } catch {
      return false
    }
  }
  return {
    ...real,
    execFile: (file: string, args: string[], opts: Record<string, unknown>, cb: Parameters<typeof real.execFile>[3]) => {
      calls.push({ file, args, opts })
      const child = real.execFile(process.execPath, [file, ...args], opts, cb)
      if (process.env.FAKE_WHISPER === 'hang') {
        const poll = setInterval(() => logged() && child.kill(), 20)
        child.on('exit', () => clearInterval(poll))
      }
      return child
    }
  }
})

const rmSpy = vi.hoisted(() => ({ fail: false }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    rm: (...args: Parameters<typeof real.rm>) => {
      if (!rmSpy.fail) return real.rm(...args)
      rmSpy.fail = false
      return Promise.reject(Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }))
    }
  }
})

// os.homedir ignores a HOME changed inside a vitest worker.
vi.mock('node:os', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:os')>()
  return { ...real, homedir: () => process.env.HOME || real.homedir() }
})

const { voiceStatus, transcribe } = await import('.')

let dir: string
let model: string
let log: string
const env = { ...process.env }
const wav = new ArrayBuffer(64)

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'opm-voice-test-'))
  model = join(dir, 'ggml-base.en.bin')
  log = join(dir, 'log.json')
  await writeFile(model, 'model')
})
afterAll(() => rm(dir, { recursive: true, force: true }))
beforeEach(() => {
  calls.length = 0
  process.env.OPM_WHISPER_BIN = FAKE
  process.env.OPM_WHISPER_MODEL = model
  process.env.FAKE_WHISPER_LOG = log
})
afterEach(() => {
  process.env = { ...env }
})

describe('voiceStatus', () => {
  it('is ready when the env-overridden binary and model exist', async () => {
    expect(await voiceStatus()).toEqual({ ready: true })
  })
  it('names the missing binary', async () => {
    process.env.OPM_WHISPER_BIN = join(dir, 'nope', 'whisper-cli.exe')
    const s = await voiceStatus()
    expect(s.ready).toBe(false)
    expect(!s.ready && s.reason).toContain(join(dir, 'nope', 'whisper-cli.exe'))
  })
  it('names the missing model', async () => {
    process.env.OPM_WHISPER_MODEL = join(dir, 'missing.bin')
    const s = await voiceStatus()
    expect(!s.ready && s.reason).toContain(join(dir, 'missing.bin'))
  })
  it.skipIf(process.platform === 'darwin')('defaults to %LOCALAPPDATA%\\opm-desktop\\whisper', async () => {
    delete process.env.OPM_WHISPER_BIN
    process.env.LOCALAPPDATA = join(dir, 'appdata')
    const s = await voiceStatus()
    expect(!s.ready && s.reason).toContain(join(dir, 'appdata', 'opm-desktop', 'whisper', 'whisper-cli.exe'))
  })

  describe.skipIf(process.platform !== 'darwin')('on macOS', () => {
    let home: string
    let own: string
    let brew: string
    beforeEach(async () => {
      home = await mkdtemp(join(dir, 'home-'))
      own = join(home, 'Library', 'Application Support', 'opm-desktop', 'whisper')
      brew = join(home, 'brew')
      delete process.env.OPM_WHISPER_BIN
      delete process.env.OPM_WHISPER_MODEL
      process.env.HOME = home
      process.env.PATH = brew
      mkdirSync(join(own, 'models'), { recursive: true })
      mkdirSync(brew)
    })
    /** The binary transcribe runs, given that everything it needs exists. */
    const used = async (): Promise<string | undefined> => {
      writeFileSync(join(own, 'models', 'ggml-base.en.bin'), 'model')
      await transcribe(wav)
      return calls.at(-1)?.file
    }

    it('a missing binary: the message names the Mac path and Homebrew', async () => {
      const s = await voiceStatus()
      expect(!s.ready && s.reason).toBe(
        `whisper.cpp is not installed: run \`brew install whisper-cpp\`, or put whisper-cli at ${join(own, 'whisper-cli')}`
      )
    })
    it('a missing model: the message names its Mac path, also with the binary from Homebrew', async () => {
      writeFileSync(join(brew, 'whisper-cli'), '')
      const s = await voiceStatus()
      expect(!s.ready && s.reason).toContain(join(own, 'models', 'ggml-base.en.bin'))
    })
    it('uses the env override, then its own folder, then PATH', async () => {
      writeFileSync(join(brew, 'whisper-cli'), '')
      expect(await used()).toBe(join(brew, 'whisper-cli'))
      writeFileSync(join(own, 'whisper-cli'), '')
      expect(await used()).toBe(join(own, 'whisper-cli'))
      process.env.OPM_WHISPER_BIN = FAKE
      expect(await used()).toBe(FAKE)
    })
  })
})

async function run(mode: string): Promise<{ result: Awaited<ReturnType<typeof transcribe>>; args: string[]; existed: boolean }> {
  process.env.FAKE_WHISPER = mode
  rmSync(log, { force: true }) // a log from an earlier run must never satisfy this one (node:fs, so rmSpy is untouched)
  const result = await transcribe(wav)
  const logged = JSON.parse(await readFile(log, 'utf8')) as { args: string[]; existed: boolean }
  return { result, ...logged }
}

describe('transcribe', () => {
  it('runs the binary without a shell, with constant flags plus the temp path, and returns trimmed text', async () => {
    const { result, args, existed } = await run('ok')
    expect(result).toEqual({ text: 'Hello from the microphone.' })
    expect(calls).toHaveLength(1)
    expect(calls[0].file).toBe(FAKE)
    expect(calls[0].opts).toMatchObject({ shell: false, timeout: 60_000 })
    const temp = args[args.indexOf('-f') + 1]
    expect(args).toEqual(['-m', model, '-f', temp, '-t', expect.stringMatching(/^\d+$/), '-l', 'en', '-nt', '-np'])
    expect(temp.startsWith(tmpdir())).toBe(true)
    expect(existed).toBe(true)
    expect(existsSync(temp)).toBe(false)
  })
  it('returns the stderr tail on a non-zero exit and deletes the temp file', async () => {
    const { result, args } = await run('fail')
    expect(result).toEqual({ error: expect.stringContaining('failed to load model') })
    expect(existsSync(args[args.indexOf('-f') + 1])).toBe(false)
  })
  it('returns an error on timeout and deletes the temp file', async () => {
    const { result, args } = await run('hang')
    expect(result).toEqual({ error: expect.stringContaining('timed out') })
    expect(existsSync(args[args.indexOf('-f') + 1])).toBe(false)
  })
  it('still returns the result when deleting the temp folder fails', async () => {
    rmSpy.fail = true
    const { result } = await run('ok')
    expect(result).toEqual({ text: 'Hello from the microphone.' })
    expect(rmSpy.fail).toBe(false)
  })
  it('refuses oversized input without running anything', async () => {
    expect(await transcribe(new ArrayBuffer(10 * 1024 * 1024 + 1))).toEqual({ error: expect.stringContaining('too long') })
    expect(calls).toHaveLength(0)
  })
})
