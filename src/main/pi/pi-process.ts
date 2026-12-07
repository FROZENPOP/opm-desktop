import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import type { ExitInfo, PiEvent, RpcCommandInput, RpcResult } from '../../shared/ipc'

const STDERR_TAIL = 4096
const CLOSE_TIMEOUT_MS = 5000
const DIALOG_METHODS = new Set(['select', 'confirm', 'input', 'editor'])

/** Strict JSONL: split on LF only, strip one trailing CR. Never readline (it also splits on U+2028/U+2029). */
export function createJsonlParser(onRecord: (record: unknown) => void, onBadLine: (line: string) => void) {
  const decoder = new StringDecoder('utf8')
  let buffer = ''
  return (chunk: Buffer | string): void => {
    buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk)
    let nl: number
    while ((nl = buffer.indexOf('\n')) !== -1) {
      let line = buffer.slice(0, nl)
      buffer = buffer.slice(nl + 1)
      if (line.endsWith('\r')) line = line.slice(0, -1)
      if (!line.trim()) continue
      try {
        onRecord(JSON.parse(line))
      } catch {
        onBadLine(line)
      }
    }
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** Child-process surface PiProcess needs; tests pass a fake. */
export type PiChild = Pick<ChildProcess, 'stdin' | 'stdout' | 'stderr' | 'pid' | 'on' | 'kill'>

interface Pending {
  resolve: (r: RpcResult<unknown>) => void
  reject: (e: Error) => void
}

export interface PiProcessEvents {
  event: [PiEvent]
  exit: [ExitInfo]
}

export class PiProcess extends EventEmitter<PiProcessEvents> {
  private nextId = 1
  private pending = new Map<string, Pending>()
  private stderrTail = ''
  private exitInfo: ExitInfo | undefined
  private exited: Promise<void>

  constructor(private child: PiChild) {
    super()
    const feed = createJsonlParser(
      (r) => this.onRecord(r),
      (line) => this.appendStderr(`[bad stdout line] ${line}\n`)
    )
    child.stdout?.on('data', feed)
    child.stderr?.on('data', (d: Buffer | string) => this.appendStderr(d.toString()))
    child.stdin?.on('error', () => {}) // EPIPE after exit; the exit handler reports it
    this.exited = new Promise((resolve) => {
      const done = (code: number | null): void => {
        if (this.exitInfo) return
        this.exitInfo = { code, stderrTail: this.stderrTail }
        const err = new Error(`Pi exited (code ${code ?? 'none'}). ${this.stderrTail.trim()}`.trim())
        for (const p of this.pending.values()) p.reject(err)
        this.pending.clear()
        this.emit('exit', this.exitInfo)
        resolve()
      }
      child.on('exit', (code) => done(code))
      child.on('error', (e) => {
        this.appendStderr(`${e.message}\n`)
        done(null)
      })
    })
  }

  get exit(): ExitInfo | undefined {
    return this.exitInfo
  }

  send<T = unknown>(command: RpcCommandInput): Promise<RpcResult<T>> {
    if (this.exitInfo) return Promise.resolve({ ok: false, error: 'Pi is not running.' })
    const id = String(this.nextId++)
    return new Promise<RpcResult<T>>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (r: RpcResult<unknown>) => void, reject })
      this.write({ ...command, id })
    })
  }

  /** End stdin, wait up to 5 s, then kill the process tree. */
  async close(): Promise<void> {
    if (this.exitInfo) return
    this.child.stdin?.end()
    const timer = setTimeout(() => killTree(this.child), CLOSE_TIMEOUT_MS)
    await this.exited
    clearTimeout(timer)
  }

  private write(record: object): void {
    this.child.stdin?.write(JSON.stringify(record) + '\n')
  }

  private appendStderr(text: string): void {
    this.stderrTail = (this.stderrTail + text).slice(-STDERR_TAIL)
  }

  private onRecord(record: unknown): void {
    if (!isRecord(record) || typeof record.type !== 'string') return
    if (record.type === 'response' && typeof record.id === 'string' && this.pending.has(record.id)) {
      const p = this.pending.get(record.id)!
      this.pending.delete(record.id)
      p.resolve(
        record.success === true
          ? { ok: true, data: record.data }
          : { ok: false, error: typeof record.error === 'string' ? record.error : 'Command failed.' }
      )
      return
    }
    // v1 has no extension dialogs: answer them "cancelled" so Pi never blocks on us.
    if (record.type === 'extension_ui_request' && typeof record.id === 'string' && DIALOG_METHODS.has(String(record.method))) {
      this.write({ type: 'extension_ui_response', id: record.id, cancelled: true })
    }
    this.emit('event', record as PiEvent)
  }
}

function killTree(child: PiChild): void {
  if (process.platform === 'win32' && child.pid) {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  } else {
    child.kill('SIGKILL')
  }
}

export interface SpawnOptions {
  cwd: string
  sessionFile?: string
  model?: string
}

// Arguments reach cmd.exe on Windows (pi.cmd needs a shell), so only allow characters cmd treats literally inside quotes.
const SAFE_PATH = /^[^"%^!&|<>\r\n]+$/
const SAFE_MODEL = /^[\w.:/@+-]+$/

export function buildArgs(opts: SpawnOptions): string[] {
  const args = ['--mode', 'rpc']
  if (opts.sessionFile) {
    if (!isAbsolute(opts.sessionFile) || !SAFE_PATH.test(opts.sessionFile)) throw new Error('Invalid session file path.')
    args.push('--session', opts.sessionFile)
  }
  if (opts.model) {
    if (!SAFE_MODEL.test(opts.model)) throw new Error('Invalid model id.')
    args.push('--model', opts.model)
  }
  return args
}

function findOnPath(name: string): string | undefined {
  const exts = process.platform === 'win32' ? ['.cmd', '.exe', ''] : ['']
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    for (const ext of exts) {
      const candidate = join(dir, name + ext)
      if (dir && existsSync(candidate)) return candidate
    }
  }
  return undefined
}

export function spawnPi(opts: SpawnOptions): PiProcess {
  const args = buildArgs(opts)
  const base = { cwd: opts.cwd, stdio: 'pipe' as const, windowsHide: true }
  const override = process.env.OPM_PI_BIN?.trim()
  if (override) {
    const [cmd, ...pre] = override.split(/\s+/)
    return new PiProcess(spawn(cmd, [...pre, ...args], base))
  }
  const bin = findOnPath('pi')
  if (!bin) throw new Error('Could not find `pi` on PATH. Install Pi 1.8+ or set OPM_PI_BIN.')
  if (/\.cmd$/i.test(bin)) {
    // Every argument is validated above and quoted here; prompts only ever go over stdin.
    const quoted = [bin, ...args].map((a) => `"${a}"`)
    return new PiProcess(spawn(quoted[0], quoted.slice(1), { ...base, shell: true }))
  }
  return new PiProcess(spawn(bin, args, base))
}
