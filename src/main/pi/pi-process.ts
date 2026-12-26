import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import type { ExitInfo, ExtensionUiResponse, PiEvent, RpcCommandInput, RpcResult } from '../../shared/ipc'
import { DIALOG_METHODS } from '../remote/projection'
import { lastChars } from '../text'

const STDERR_TAIL = 4096
const CLOSE_TIMEOUT_MS = 5000
/** How long what close() does first may take: a Pi that answers needs a few milliseconds. */
const BEFORE_END_MS = 500
/** How long close() waits for a killed Pi to be gone, so a kill that fails can't hold up quitting for ever. */
const KILL_WAIT_MS = 5000

export const MAX_LINE = 128 * 1024 * 1024

/**
 * Strict JSONL: split on LF only, strip one trailing CR. Never readline (it also splits on U+2028/U+2029).
 * Linear: each chunk is scanned once, and an unfinished line is kept as parts joined once when its LF arrives.
 * A line longer than `maxLine` characters calls `onTooLong` once; after that the parser ignores its input.
 */
export function createJsonlParser(
  onRecord: (record: unknown) => void,
  onBadLine: (line: string) => void,
  onTooLong: () => void = () => {},
  maxLine = MAX_LINE
) {
  const decoder = new StringDecoder('utf8')
  let parts: string[] = []
  let length = 0
  let dead = false
  const emit = (line: string): void => {
    if (line.endsWith('\r')) line = line.slice(0, -1)
    if (!line.trim()) return
    try {
      onRecord(JSON.parse(line))
    } catch {
      onBadLine(line)
    }
  }
  return (chunk: Buffer | string): void => {
    if (dead) return
    const text = typeof chunk === 'string' ? chunk : decoder.write(chunk)
    let start = 0
    for (;;) {
      const nl = text.indexOf('\n', start)
      const end = nl === -1 ? text.length : nl
      length += end - start
      if (length > maxLine) {
        dead = true
        parts = []
        onTooLong()
        return
      }
      if (nl === -1) {
        if (end > start) parts.push(text.slice(start))
        return
      }
      parts.push(text.slice(start, nl))
      const line = parts.length === 1 ? parts[0] : parts.join('')
      parts = []
      length = 0
      start = nl + 1
      emit(line)
    }
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** Child-process surface PiProcess needs; tests pass a fake. */
export type PiChild = Pick<ChildProcess, 'stdin' | 'stdout' | 'stderr' | 'pid' | 'on' | 'kill'>

interface Pending {
  command: RpcCommandInput
  ahead: boolean
  resolve: (r: RpcResult<unknown>) => void
  reject: (e: Error) => void
  /** Runs as the response line is read, before any line after it. */
  mark?: () => void
}

/** What a Pi still does before its input ends. */
export interface BeforeEndRun {
  done: Promise<unknown>
  /** Its time is up; what is written now is the last. */
  late(): void
}

export interface PiProcessEvents {
  event: [PiEvent]
  /** A command is on its way to Pi. */
  sent: [RpcCommandInput]
  /** Pi's answer to it, in order with the events; `ahead`: before some that came earlier (see `asking`). */
  answer: [RpcCommandInput, RpcResult<unknown>, ahead: boolean]
  exit: [ExitInfo]
}

type Send = <T = unknown>(command: RpcCommandInput, mark?: () => void) => Promise<RpcResult<T>>

const isQuestion = (r: Record<string, unknown>): boolean => r.type === 'extension_ui_request' && typeof r.method === 'string' && DIALOG_METHODS.has(r.method)

/** The folder Pi runs in and the file of the conversation it is on, as opm-permissions says them. */
export interface Told {
  cwd: string
  file?: string
}

/** What opm-permissions says of the folder: with every conversation that starts, or right before an approval. */
function toldIn(r: Record<string, unknown>): { told: Told | undefined; approval: boolean } | undefined {
  if (r.type !== 'extension_ui_request' || r.method !== 'setStatus' || (r.statusKey !== 'opm-folder' && r.statusKey !== 'opm-approval')) return undefined
  const approval = r.statusKey === 'opm-approval'
  try {
    const t: unknown = JSON.parse(String(r.statusText))
    if (isRecord(t) && typeof t.cwd === 'string' && isAbsolute(t.cwd)) return { told: { cwd: t.cwd, file: typeof t.file === 'string' ? t.file : undefined }, approval }
  } catch {
    // Not what opm-permissions writes: it tells nothing.
  }
  return { told: undefined, approval }
}

export class PiProcess extends EventEmitter<PiProcessEvents> {
  /**
   * Runs when Pi asks the person something, or says where a conversation runs, before that goes on; the answer is the
   * folder Pi is in, undefined when that isn't known. All that Pi says after it waits too, in order, answers to commands
   * included; only what is sent through `ask` is answered at once.
   */
  asking?: (ask: Send, told?: Told) => Promise<string | undefined>
  /** What `asking` runs for, what came after it, and when. */
  private held: { record: Record<string, unknown>; at: number }[] | undefined
  /** Said with the approval that comes next. */
  private told: Told | undefined
  /** The ids sent through `ask`. */
  private ahead = new Set<string>()
  private nextId = 1
  private pending = new Map<string, Pending>()
  private stderrTail = ''
  private exitInfo: ExitInfo | undefined
  private exited: Promise<void>
  private fatal = ''
  private ended = false

  constructor(
    private child: PiChild,
    maxLine = MAX_LINE
  ) {
    super()
    const feed = createJsonlParser(
      (r) => this.onRecord(r),
      (line) => this.appendStderr(`[bad stdout line] ${line}\n`),
      () => {
        this.fatal = `Pi sent a line over ${maxLine / 2 ** 20} MB`
        void killTree(child)
      },
      maxLine
    )
    child.stdout?.on('data', feed)
    child.stderr?.on('data', (d: Buffer | string) => this.appendStderr(d.toString()))
    child.stdin?.on('error', () => {}) // EPIPE after exit; the exit handler reports it
    this.exited = new Promise((resolve) => {
      const done = (code: number | null): void => {
        if (this.exitInfo) return
        // Kept apart from the rolling tail so stderr written while dying can't push the reason out.
        const stderrTail = this.fatal ? `${this.stderrTail.trimEnd()}\n${this.fatal}`.trimStart() : this.stderrTail
        this.exitInfo = { code, stderrTail }
        const rest = this.held ?? []
        this.held = undefined
        for (const { record: r } of rest) if (!isQuestion(r) && !toldIn(r)) this.handle(r) // nobody can answer a question any more
        const err = new Error(`Pi exited (code ${code ?? 'none'}). ${stderrTail.trim()}`.trim())
        for (const p of this.pending.values()) p.reject(err)
        this.pending.clear()
        this.emit('exit', this.exitInfo)
        resolve()
      }
      // close, not exit: by then stdout and stderr have drained, so what Pi wrote just before dying is in the tail.
      child.on('close', (code) => done(code))
      child.on('error', (e) => {
        this.appendStderr(`${e.message}\n`)
        done(null)
      })
    })
  }

  get exit(): ExitInfo | undefined {
    return this.exitInfo
  }

  /**
   * `mark` runs synchronously when Pi's response is read, before any event Pi wrote after it: a caller that takes a
   * snapshot (get_messages) and also listens to events knows exactly which events came after the snapshot.
   */
  send<T = unknown>(command: RpcCommandInput, mark?: () => void): Promise<RpcResult<T>> {
    return this.request(command, mark, false)
  }

  private request<T>(command: RpcCommandInput, mark: (() => void) | undefined, ahead: boolean): Promise<RpcResult<T>> {
    if (this.exitInfo || this.ended) return Promise.resolve({ ok: false, error: 'Pi is not running.' })
    const id = String(this.nextId++)
    if (ahead) this.ahead.add(id)
    return new Promise<RpcResult<T>>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (r: RpcResult<unknown>) => void, reject, mark, command, ahead })
      this.write({ ...command, id })
      this.emit('sent', command)
    })
  }

  /** Answer an extension dialog: one extension_ui_response line. The caller validated the shape. */
  respondExtensionUi(response: ExtensionUiResponse): void {
    if (!this.exitInfo && !this.ended) this.write({ ...response, type: 'extension_ui_response' })
  }

  /**
   * End stdin, wait up to 5 s, then kill the process tree. Always resolves, at most 5 s after the kill. `first` runs
   * before stdin ends, for half a second at most; the 5 s count from its start.
   */
  async close(timeoutMs = CLOSE_TIMEOUT_MS, first?: BeforeEndRun): Promise<void> {
    if (this.exitInfo) return
    const end = (): void => {
      clearTimeout(limit)
      this.ended = true
      this.child.stdin?.end()
    }
    const limit =
      first &&
      setTimeout(() => {
        first.late()
        end()
      }, BEFORE_END_MS)
    if (first) void first.done.then(end, end)
    else end()
    let timer: NodeJS.Timeout | undefined
    const gaveUp = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        void killTree(this.child)
        timer = setTimeout(resolve, KILL_WAIT_MS)
      }, timeoutMs)
    })
    await Promise.race([this.exited, gaveUp])
    clearTimeout(timer)
  }

  private write(record: object): void {
    this.child.stdin?.write(JSON.stringify(record) + '\n')
  }

  private appendStderr(text: string): void {
    this.stderrTail = lastChars(this.stderrTail + text, STDERR_TAIL)
  }

  private onRecord(record: unknown, at = performance.now()): void {
    if (!isRecord(record) || typeof record.type !== 'string') return
    // The answer to what was sent through `ask`: at once.
    if (record.type === 'response' && typeof record.id === 'string' && this.ahead.delete(record.id)) return this.handle(record)
    if (this.held) return void this.held.push({ record, at })
    const before = this.told
    this.told = undefined
    const says = toldIn(record)
    if (says?.approval) return void (this.told = says.told)
    const question = isQuestion(record)
    if (!this.asking || !(question || says?.told)) return says ? undefined : this.handle(record)
    this.held = [{ record, at }]
    const go = (cwd?: string): void => {
      const rest = this.held?.slice(1)
      this.held = undefined
      if (!rest) return // Pi ended meanwhile
      if (question) this.ask(record, at, cwd)
      for (const r of rest) this.onRecord(r.record, r.at) // another question among them holds up what follows it
    }
    this.asking((command, mark) => this.request(command, mark, true), question ? before : says?.told).then(go, () => go())
  }

  /** A question goes on, with the folder it comes from. Pi settles one with a timeout by itself, also while it is held. */
  private ask(record: Record<string, unknown>, at: number, cwd: string | undefined): void {
    const q = { ...record, cwd: cwd ?? null }
    if (typeof record.timeout !== 'number' || record.timeout <= 0) return this.handle(q)
    const timeout = Math.ceil(record.timeout - (performance.now() - at))
    if (timeout > 0) this.handle({ ...q, timeout })
  }

  private handle(record: Record<string, unknown>): void {
    if (record.type === 'response' && typeof record.id === 'string' && this.pending.has(record.id)) {
      const p = this.pending.get(record.id)!
      this.pending.delete(record.id)
      p.mark?.()
      const r: RpcResult<unknown> =
        record.success === true ? { ok: true, data: record.data } : { ok: false, error: typeof record.error === 'string' ? record.error : 'Command failed.' }
      this.emit('answer', p.command, r, p.ahead)
      p.resolve(r)
      return
    }
    // extension_ui_request included: the renderer answers dialogs through respondExtensionUi.
    this.emit('event', record as PiEvent)
  }
}

/**
 * `root` and its descendants, parents first, from `ps -axo pid=,ppid=` output. Empty when `root` isn't a child of
 * `parent` any more: it has exited, and its pid may be another program's by now.
 */
export function processTree(ps: string, root: number, parent: number): number[] {
  const children = new Map<number, number[]>()
  for (const line of ps.split('\n')) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number)
    if (pid) children.set(ppid, [...(children.get(ppid) ?? []), pid])
  }
  if (!children.get(parent)?.includes(root)) return []
  const tree = [root]
  for (const pid of tree) tree.push(...(children.get(pid) ?? [])) // grows while it is walked
  return tree
}

/** How long a killed child's output may stay open before it is closed from this side. */
const DRAIN_MS = 1000

/** Kills a child of this process and everything under it. Resolves once the kills are sent. */
export async function killTree(child: Pick<PiChild, 'pid' | 'kill' | 'stdout' | 'stderr'>): Promise<void> {
  const { pid } = child
  if (!pid) {
    child.kill('SIGKILL')
    return
  }
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    return
  }
  // Read before anything is killed: Pi's tools and helpers are in process groups of their own, and once a parent is
  // gone its children belong to launchd.
  await new Promise<void>((resolve) => {
    execFile('/bin/ps', ['-axo', 'pid=,ppid='], { timeout: 2000, maxBuffer: 16 * 1024 * 1024 }, (err, out) => {
      const tree = err ? [pid] : processTree(out, pid, process.pid)
      for (const p of tree) {
        try {
          if (p === pid) child.kill('SIGKILL')
          else process.kill(p, 'SIGKILL')
        } catch {
          // Already gone.
        }
      }
      // A program Pi left behind earlier can hold Pi's output open; 'close', which quitting waits for, must still come.
      setTimeout(() => {
        child.stdout?.destroy()
        child.stderr?.destroy()
      }, DRAIN_MS)
      resolve()
    })
  })
}

export function findOnPath(name: string): string | undefined {
  const exts = process.platform === 'win32' ? ['.cmd', '.exe', ''] : ['']
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    for (const ext of exts) {
      const candidate = join(dir, name + ext)
      if (dir && existsSync(candidate)) return candidate
    }
  }
  return undefined
}

/**
 * Where the bundled Pi extensions live. Pi is a separate process and can't read inside app.asar, so a packaged app
 * ships them as extraResources next to it; otherwise they sit in the app's own folder.
 */
export function extensionsDir(isPackaged: boolean, resourcesPath: string, appPath: string): string {
  return isPackaged ? join(resourcesPath, 'pi-extensions') : join(appPath, 'resources', 'pi-extensions')
}

// Main sets it once at startup. Tests run from the repo root.
let extDir = extensionsDir(false, '', process.cwd())
export function setExtensionsDir(dir: string): void {
  extDir = dir
}

export const EXTENSIONS = [
  'opm-permissions.ts',
  join('opm-subagents', 'index.ts'),
  'opm-web.ts',
  'opm-context.ts',
  'opm-todo.ts',
  'opm-undo.ts',
  'opm-move.ts'
]

/**
 * The whole Pi command line. Nothing from the renderer, the model or a session (prompts, session paths, model ids)
 * is ever on it; those go over stdin. OPM_PI_BIN is the owner's own setting, the extension paths are the app's.
 */
export function piCommand(): string {
  const exts = EXTENSIONS.map((e) => join(extDir, e))
  const bad = exts.find((e) => /["%]/.test(e))
  if (bad) throw new Error(`Pi can't be started from a folder whose path contains " or %: ${bad}. Move the app to another folder.`)
  const args = `--mode rpc ${exts.map((e) => `--extension "${e}"`).join(' ')}`
  const override = process.env.OPM_PI_BIN?.trim()
  if (override) return `${override} ${args}`
  const bin = findOnPath('pi')
  if (!bin) throw new Error('Could not find `pi` on PATH. Install Pi 1.8+ or set OPM_PI_BIN.')
  return `"${bin}" ${args}`
}

/**
 * Spawn Pi in `cwd`. One constant command string through the shell (pi.cmd needs one on Windows).
 * NoDefaultCurrentDirectoryInExePath stops cmd.exe (pi.cmd, and commands Pi's tools run through cmd) from picking a
 * program such as node.exe out of the session folder before PATH.
 */
export function spawnPi(cwd: string): PiProcess {
  const env = { ...process.env, NoDefaultCurrentDirectoryInExePath: '1' }
  return new PiProcess(spawn(piCommand(), { cwd, env, shell: true, stdio: 'pipe', windowsHide: true }))
}

const OPEN_TIMEOUT_MS = 30_000

export interface StartOptions {
  /** Called right after spawn, so the caller can track (and shut down) the child before it has answered. */
  onSpawn?: (pi: PiProcess) => void
  timeoutMs?: number
}

/**
 * Spawn Pi and wait until it answers, so a Pi that cannot start fails here with its real reason.
 * Resuming goes through `switch_session` over stdin. No answer within the timeout kills the child.
 */
export async function startPi(cwd: string, sessionFile?: string, opts: StartOptions = {}): Promise<PiProcess> {
  const timeoutMs = opts.timeoutMs ?? OPEN_TIMEOUT_MS
  const pi = spawnPi(cwd)
  opts.onSpawn?.(pi)
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Pi did not answer within ${timeoutMs / 1000} s.`)), timeoutMs)
  })
  const handshake = async (): Promise<void> => {
    if (sessionFile !== undefined) {
      const r = await pi.send<{ cancelled?: boolean }>({ type: 'switch_session', sessionPath: sessionFile })
      if (!r.ok) throw new Error(`Could not resume the session: ${r.error}`)
      if (r.data?.cancelled) throw new Error('Resuming the session was cancelled by an extension.')
    } else {
      const r = await pi.send({ type: 'get_state' })
      if (!r.ok) throw new Error(r.error)
    }
  }
  try {
    await Promise.race([handshake(), timeout])
    return pi
  } catch (e) {
    await pi.close(0)
    const tail = pi.exit?.stderrTail.trim()
    const msg = e instanceof Error ? e.message : String(e)
    throw new Error(tail && !msg.includes(tail) ? `${msg}\n${tail}` : msg, { cause: e })
  } finally {
    clearTimeout(timer)
  }
}
