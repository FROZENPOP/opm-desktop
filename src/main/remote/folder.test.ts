// The folder follows Pi: through the real registerIpc, PiProcess, sessions folder and remote host, with Electron faked
// and a scripted Pi at the other end of the lines.
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Channels, type SessionKey } from '../../shared/ipc'
import type { RemotePush, RemoteRequest, RemoteSession } from '../../shared/remote'
import { sessionDirFor } from '../sessions'
import { RemoteHost } from './host'
import { parseRequest } from './requests'
import { ThenReply, type Connection } from './server'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  startPi: vi.fn(),
  userData: '',
  toWindow: [] as [string, ...unknown[]][],
  shown: [] as string[]
}))
vi.mock('electron', () => ({
  app: { getPath: () => h.userData, quit: vi.fn() },
  BrowserWindow: class {},
  Notification: class {},
  clipboard: {},
  shell: { trashItem: () => Promise.reject(new Error('a test reached the real Trash')) },
  dialog: {},
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => h.handlers.set(channel, fn) }
}))
vi.mock('../web-preferences', () => ({ isHeadless: () => false }))
vi.mock('../voice', () => ({ voiceStatus: vi.fn(), transcribe: vi.fn() }))
vi.mock('../env', () => ({ getEnvironment: async (cwd: string) => ({ cwd, providers: [] }) }))
vi.mock('../pi/pi-process', async (orig) => ({ ...(await orig<typeof import('../pi/pi-process')>()), startPi: h.startPi }))

const { registerIpc, closeAll } = await import('../ipc')
const { createJsonlParser, PiProcess } = await import('../pi/pi-process')
type Pi = InstanceType<typeof PiProcess>

/** What the scripted Pi says of itself, and what it was sent. */
interface Script {
  file: string | undefined
  name?: string
  mute?: boolean
  got: Record<string, unknown>[]
  says(...lines: object[]): void
  dies(): void
}
let pis: Script[]
/** What the next Pi says before it is open. */
let early: object[]
/** Where an extension takes it right away; null: it names no file. */
let hops: string | null | undefined
let dir: string
let [A, B, sessions] = ['', '', '']
let host: RemoteHost | undefined
let access: ReturnType<typeof registerIpc>
const window = { isDestroyed: () => false, isFocused: () => false, webContents: { send: (...a: [string, ...unknown[]]) => h.toWindow.push(a) } }
const show = (n: { body: string }): { close(): void } => (h.shown.push(n.body), { close: () => {} })

function script(file: string | undefined): { pi: Pi; at: Script } {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: undefined, kill: () => true })
  const at: Script = {
    file,
    got: [],
    says: (...lines) => void child.stdout.write(lines.map((l) => JSON.stringify(l) + '\n').join('')),
    dies: () => void child.emit('close', 1)
  }
  child.stdin.on(
    'data',
    createJsonlParser(
      (r) => {
        const cmd = r as { id: string; type: string }
        at.got.push(cmd)
        if (cmd.type === 'extension_ui_response') return
        const data = cmd.type === 'get_state' ? { sessionFile: at.file, sessionName: at.name } : cmd.type === 'get_messages' ? { messages: [] } : { disposition: 'handled' }
        at.says({ type: 'response', id: cmd.id, success: !(at.mute && cmd.type === 'get_state'), data })
      },
      () => {}
    )
  )
  child.stdin.on('finish', () => at.dies())
  return { pi: new PiProcess(child as never), at }
}

const ipc = <T>(channel: string, ...args: unknown[]): Promise<T> => Promise.resolve(h.handlers.get(channel)!({}, ...args)) as Promise<T>
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
function saved(name: string, cwd: unknown, at = sessions): string {
  mkdirSync(at, { recursive: true })
  const file = join(at, name)
  writeFileSync(file, JSON.stringify({ type: 'session', version: 3, id: name, cwd }) + '\n')
  return file
}
async function opens(sessionFile?: string, cwd = A): Promise<{ key: SessionKey; pi: Script }> {
  const { key } = await ipc<{ key: SessionKey }>(Channels.open, { cwd, sessionFile })
  await sleep(20)
  return { key, pi: pis.at(-1)! }
}
const approval = (id: string, title = 'Allow bash: rm -rf build'): object => ({ type: 'extension_ui_request', id, method: 'select', title, options: ['Allow once', 'Allow bash for this session', 'Deny'] })
/** What opm-permissions says: when a conversation starts, and right before an approval. */
const says = (statusKey: string, cwd: string, file?: string): object => ({ type: 'extension_ui_request', id: statusKey, method: 'setStatus', statusKey, statusText: JSON.stringify({ cwd, file }) })
const starts = (cwd: string, file?: string): object => says('opm-folder', cwd, file)
const asksIn = (cwd: string, file?: string): object => says('opm-approval', cwd, file)
/** The folder on each question the window got. */
const folders = (): unknown[] => h.toWindow.flatMap(([c, , e]) => (c === Channels.event && 'cwd' in (e as object) ? [(e as { cwd: unknown }).cwd] : []))
/** What the window heard, in order: the folders and the questions. */
const heard = (): unknown[] =>
  h.toWindow.flatMap(([c, x, y]) => {
    if (c === Channels.sessionChanged) return [(x as { cwd?: unknown }).cwd]
    if (c === Channels.event) return [(y as { id?: string; type: string }).id ?? (y as { type: string }).type]
    return c === Channels.dialogSettled ? [`${String(y)} withdrawn`] : []
  })

/** The folder the watching phone showed as each question came up. */
function asked(pushes: RemotePush[], folder: string): string[] {
  const out: string[] = []
  for (const x of pushes) {
    if (x.t === 'snapshot') {
      folder = x.state.folder
      out.push(...x.dialogs.map(() => folder))
    }
    if (x.t !== 'update') continue
    for (const o of x.ops) {
      if (o.op === 'state') folder = o.state.folder
      if (o.op === 'dialog') out.push(folder)
    }
  }
  return out
}

type Ask = RemoteRequest extends infer R ? (R extends { id: string } ? Omit<R, 'id'> : never) : never
function phone(): { pushes: RemotePush[]; ask<T>(r: Ask): Promise<T>; row(): Promise<RemoteSession>; watch(): Promise<string> } {
  const pushes: RemotePush[] = []
  const c: Connection = { id: 1, phone: { id: 'p1', name: 'p', tokenHash: '', pairedAt: 0 }, wantsSessions: false, lagging: false, push: (j) => pushes.push(JSON.parse(j) as RemotePush) > 0 }
  host = new RemoteHost({ ...access, listSessions: () => access.manage.list(), isFolder: () => true, fallbackModels: async () => [], home: '/home', connections: () => [c], window: { opened: () => {}, dialogSettled: () => {}, model: () => {} } })
  host.start()
  host.setLevel('ask')
  let n = 0
  const ask = async <T>(req: Ask): Promise<T> => {
    const parsed = parseRequest(JSON.stringify({ ...req, id: `r${n++}` }))
    if (!parsed.ok) throw new Error(parsed.message)
    const r = await host!.handle(c, parsed.req)
    if (!(r instanceof ThenReply)) return r as T
    r.after() // as the server, once the reply is out
    return r.data as T
  }
  const row = async (): Promise<RemoteSession> => (await ask<{ sessions: RemoteSession[] }>({ t: 'sessions' })).sessions.find((s) => s.open)!
  const watch = async (): Promise<string> => {
    const { id } = await row()
    await ask({ t: 'watch', session: id })
    c.watching = id
    return id
  }
  return { pushes, ask, row, watch }
}

beforeEach(async () => {
  await closeAll()
  access?.hub.removeAllListeners()
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'opm-folder-')))
  ;[A, B, sessions] = ['shop', 'other', 'sessions'].map((n) => {
    mkdirSync(join(dir, n))
    return join(dir, n)
  })
  h.userData = dir
  h.toWindow = []
  h.shown = []
  pis = []
  early = []
  hops = undefined
  vi.stubEnv('PI_CODING_AGENT_SESSION_DIR', sessions)
  h.startPi.mockReset().mockImplementation(async (_cwd: string, file: string | undefined, opts: { onSpawn(p: Pi): void }) => {
    const { pi, at } = script(file ?? join(sessions, `new-${pis.length}.jsonl`))
    pis.push(at)
    at.file = hops === null ? undefined : (hops ?? at.file)
    opts.onSpawn(pi)
    at.says(...early.splice(0))
    await sleep(5)
    return pi
  })
  access = registerIpc(() => window as never, undefined, show, undefined, () => Promise.reject(new Error('no Trash here')))
})
afterEach(async () => {
  await closeAll()
  host?.stop()
  host = undefined
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

it('an approval after Pi moved by itself names its folder, in the window and on the phone; nothing overtakes it', async () => {
  const { key, pi } = await opens(saved('a.jsonl', A))
  const p = phone()
  await sleep(20)
  await p.watch()
  expect((await p.row()).folder).toBe('shop')
  h.toWindow = []
  p.pushes.length = 0
  pi.file = saved('b.jsonl', B)
  pi.says(approval('q1', `Allow edit: ${join(B, 'x.ts')}`), { type: 'turn_start' }, approval('q2', `Allow edit: ${join(A, 'x.ts')}`), { type: 'turn_end' })
  await sleep(60)
  expect(heard()).toEqual([B, 'q1', 'turn_start', 'q2', 'turn_end'])
  expect(h.toWindow[0][1]).toEqual({ file: pi.file, key, what: 'renamed', cwd: B })
  expect(await p.row()).toMatchObject({ folder: 'other', waiting: 2, activity: 'wants to edit x.ts' })
  expect(asked(p.pushes, 'shop')).toEqual(['other', 'other'])
  expect(h.shown.every((b) => b.startsWith('other: '))).toBe(true)
})

it('a folder that is not known is called that, and named once it is known', async () => {
  const { pi } = await opens(saved('a.jsonl', A))
  const p = phone()
  await sleep(20)
  h.toWindow = []
  pi.file = saved('b.jsonl', B)
  pi.mute = true
  pi.says(approval('q1'))
  await sleep(40)
  expect(heard()).toEqual([null, 'q1'])
  expect(await p.row()).toMatchObject({ folder: 'Folder not known', activity: 'wants to run rm -rf build' })
  expect(h.shown).toEqual(['A session: needs your approval'])
  pi.mute = false
  pi.says({ type: 'agent_settled' })
  await sleep(60)
  expect(heard()).toEqual([null, 'q1', 'agent_settled', B])
  expect((await p.row()).folder).toBe('other')
})

it.each([
  ['no folder', undefined],
  ['a relative one', 'other']
])('a file that says %s: not known', async (_what, cwd) => {
  const { pi } = await opens(saved('a.jsonl', A))
  h.toWindow = []
  pi.file = saved('b.jsonl', cwd)
  pi.says(approval('q1'))
  await sleep(40)
  expect(heard()).toEqual([null, 'q1'])
  // Without a question too, as soon as Pi says where it is.
  const other = await opens(saved('c.jsonl', A))
  h.toWindow = []
  other.pi.file = pi.file
  await ipc(Channels.send, other.key, { type: 'prompt', message: '/hop' })
  expect(heard()).toEqual([null])
})

it('a session that is new runs where it was started; a new conversation after it is known only from what is written or said', async () => {
  const { key, pi } = await opens() // no file yet
  h.toWindow = []
  pi.says(approval('q0'))
  await sleep(40)
  expect(folders()).toEqual([A])
  // Through b, unseen, to a new one: that is in b's folder, and nothing says so until its file is there.
  pi.file = join(sessions, 'c.jsonl')
  await ipc(Channels.send, key, { type: 'prompt', message: '/fresh' })
  pi.says(approval('q1'))
  await sleep(40)
  expect(heard()).toEqual(['q0', null, 'q1'])
  saved('c.jsonl', B)
  pi.says(approval('q2'))
  await sleep(40)
  // q0 was asked in the first folder; q1 where it wasn't known, and is asked still.
  expect(heard()).toEqual(['q0', null, 'q1', B, 'q0 withdrawn', 'q2'])
  expect(folders()).toEqual([A, null, B])
  // Back on the first, which still has no file: Pi has been elsewhere since.
  pi.file = join(sessions, 'new-0.jsonl')
  pi.says(approval('q3'))
  await sleep(40)
  expect(folders().at(-1)).toBe(null)
})

it.each([true, false])('a file missing from the folder it was in: Pi goes on where it was started (it says so: %s)', async (tells) => {
  const { key, pi } = await opens(saved('a.jsonl', A))
  const p = phone()
  await sleep(20)
  await p.watch()
  pi.file = saved('b.jsonl', B)
  if (tells) pi.says(starts(B, pi.file))
  await ipc(Channels.send, key, { type: 'prompt', message: '/go b' })
  h.toWindow = []
  p.pushes.length = 0
  pi.file = join(sessions, 'missing.jsonl')
  if (tells) pi.says(starts(A, pi.file))
  await ipc(Channels.getEnvironment, key) // asks where it is before the file is written
  pi.says(...(tells ? [asksIn(A, pi.file)] : []), approval('q1'))
  await sleep(60)
  expect(heard()).toEqual([tells ? A : null, 'q1'])
  expect(folders()).toEqual([tells ? A : null])
  expect(asked(p.pushes, 'other')).toEqual([tells ? 'shop' : 'Folder not known'])
})

it.each([true, false])('two folders that share one sessions folder are not taken for each other (it says so: %s)', async (tells) => {
  vi.stubEnv('PI_CODING_AGENT_SESSION_DIR', '')
  vi.stubEnv('PI_CODING_AGENT_DIR', dir)
  const [flat, deep] = [join(dir, 'w', 'a-b'), join(dir, 'w', 'a', 'b')]
  for (const f of [flat, deep]) mkdirSync(f, { recursive: true })
  expect(sessionDirFor(flat)).toBe(sessionDirFor(deep))
  const { pi } = await opens(saved('a.jsonl', flat, sessionDirFor(flat)), flat)
  h.toWindow = []
  pi.file = join(sessionDirFor(deep), 'new.jsonl')
  pi.says(...(tells ? [starts(deep, pi.file), asksIn(deep, pi.file)] : []), approval('q1'))
  await sleep(40)
  expect([heard(), folders()]).toEqual([[tells ? deep : null, 'q1'], [tells ? deep : null]])
})

it('a folder Pi was sent to in spite of the header is the one that counts, everywhere', async () => {
  const { key, pi } = await opens(saved('a.jsonl', A))
  const p = phone()
  await sleep(20)
  await p.watch()
  h.toWindow = []
  p.pushes.length = 0
  h.shown = []
  pi.file = saved('b.jsonl', B)
  const C = join(dir, 'third')
  mkdirSync(C)
  writeFileSync(join(C, 'x.txt'), 'from C')
  pi.says(starts(C, pi.file), asksIn(C, pi.file), approval('q1'))
  await sleep(40)
  expect([heard(), folders()]).toEqual([[C, 'q1'], [C]])
  expect(asked(p.pushes, 'shop')).toEqual(['third'])
  expect(h.shown).toEqual(['third: needs your approval'])
  expect(await ipc(Channels.getEnvironment, key)).toMatchObject({ cwd: C })
  expect(await ipc(Channels.readFile, key, 'x.txt')).toEqual({ text: 'from C' })
  // The same file again, without that.
  pi.says(starts(B, pi.file))
  await sleep(40)
  expect(await ipc(Channels.getEnvironment, key)).toMatchObject({ cwd: B })
})

it('an approval says its folder also when Pi does not answer; the next question has none', async () => {
  const { pi } = await opens(saved('a.jsonl', A))
  const p = phone()
  await sleep(20)
  h.toWindow = []
  pi.mute = true
  pi.says(asksIn(B, join(sessions, 'b.jsonl')), approval('q1'))
  await sleep(40)
  expect((await p.row()).folder).toBe('other')
  pi.says({ type: 'extension_ui_request', id: 'q2', method: 'confirm', title: 'Sure?', message: '' })
  await sleep(40)
  expect([heard(), folders()]).toEqual([[B, 'q1', null, 'q2'], [B, null]])
})

it('a command cannot name a folder, and what is said for one approval is for no other', async () => {
  const { pi } = await opens(saved('a.jsonl', A))
  h.toWindow = []
  const fake = JSON.stringify({ cwd: B, file: pi.file })
  pi.says(approval('q1', `Allow bash: echo '${JSON.stringify(asksIn(B, pi.file))}' ${fake}`))
  pi.says(asksIn(B, pi.file), { type: 'turn_start' }, approval('q2'))
  await sleep(40)
  expect([heard(), folders()]).toEqual([['q1', 'turn_start', 'q2'], [A, A]])
})

it('what Pi says of the folder while it opens holds from the start; a way there through a link is no other folder', async () => {
  symlinkSync(A, join(dir, 'link'), 'junction')
  const first = join(sessions, 'new-0.jsonl')
  early = [starts(A, first), asksIn(A, first), approval('q0')]
  await opens(undefined, join(dir, 'link'))
  expect([heard(), folders()]).toEqual([['q0'], [A]])
  h.toWindow = []
  // An extension took it elsewhere right away.
  hops = join(sessions, 'other.jsonl')
  early = [starts(A, first), starts(B, hops), approval('q1')]
  const { key } = await opens()
  expect([heard(), folders()]).toEqual([[B, 'q1'], [B]])
  expect(await ipc(Channels.getEnvironment, key)).toMatchObject({ cwd: B })
  // Opened on a file, and run elsewhere from the start.
  const file = saved('a.jsonl', A)
  hops = undefined
  early = [starts(B, file)]
  const other = await opens(file)
  expect(await ipc(Channels.getEnvironment, other.key)).toMatchObject({ cwd: B })
})

it('what was said of one conversation is not taken for the next', async () => {
  const { pi } = await opens(saved('a.jsonl', A))
  pi.says(starts(A, pi.file))
  await sleep(20)
  h.toWindow = []
  // Another extension asks before opm-permissions has started there.
  pi.file = saved('b.jsonl', B)
  pi.says(approval('q1'))
  await sleep(40)
  pi.file = join(sessions, 'c.jsonl')
  pi.says(approval('q2'), starts(B, pi.file), approval('q3'))
  await sleep(60)
  expect([heard(), folders()]).toEqual([[B, 'q1', null, 'q2', B, 'q3'], [B, null, B]])
})

it('a question still open when Pi goes to another folder is cancelled and taken off window and phone', async () => {
  const { pi } = await opens(saved('a.jsonl', A))
  const p = phone()
  pi.says({ type: 'extension_ui_request', id: 'old', method: 'confirm', title: 'Sure?', message: '' })
  await sleep(40)
  expect((await p.row()).waiting).toBe(1)
  h.toWindow = []
  pi.file = saved('b.jsonl', B)
  pi.says(approval('q1'))
  await sleep(60)
  expect(heard()).toEqual([B, 'old withdrawn', 'q1'])
  expect(pi.got.filter((c) => c.type === 'extension_ui_response')).toEqual([{ type: 'extension_ui_response', id: 'old', cancelled: true }])
  expect((await p.row()).waiting).toBe(1)
  expect((await p.row()).activity).toBe('wants to run rm -rf build')
})

it('files, pictures and the environment come from the folder Pi is in now, and from nowhere when that is not known', async () => {
  for (const [folder, text] of [[A, 'from A'], [B, 'from B']]) writeFileSync(join(folder, 'x.txt'), text)
  writeFileSync(join(A, 'p.png'), Buffer.from('89504e470d0a1a0a', 'hex'))
  const { key, pi } = await opens(saved('a.jsonl', A))
  const read = (path: string): Promise<unknown> => ipc(Channels.readFile, key, path)
  expect(await read('x.txt')).toEqual({ text: 'from A' })
  pi.file = saved('b.jsonl', B)
  expect(await read('x.txt')).toEqual({ text: 'from B' })
  expect(await read(join(A, 'x.txt'))).toEqual({ error: expect.any(String) })
  expect(await ipc(Channels.readImage, key, join(A, 'p.png'))).toEqual({ error: expect.any(String) })
  expect(await ipc(Channels.getEnvironment, key)).toMatchObject({ cwd: B })
  pi.mute = true
  const unknown = { error: "The folder this session runs in isn't known right now. Try again." }
  for (const c of [Channels.readFile, Channels.readImage, Channels.getEnvironment]) expect(await ipc(c, key, 'x.txt')).toEqual(unknown)
  pi.mute = false
  expect(await read('x.txt')).toEqual({ text: 'from B' })
})

it('a session whose file names another folder than it is opened with: the window hears that first', async () => {
  early = [approval('q0')] // while it opens, when it can't be asked yet
  const { key, pi } = await opens(saved('b.jsonl', B), A)
  expect(heard()).toEqual([B, 'q0'])
  pi.name = 'Its name'
  await ipc(Channels.send, key, { type: 'prompt', message: '/x' })
  pi.says(approval('q1'))
  await sleep(40)
  expect([heard(), h.shown]).toEqual([[B, 'q0', 'q1'], ['other: needs your approval', 'Its name: needs your approval']])
})

const texts = (pi: Script): unknown[] => pi.got.flatMap((c) => (typeof c.message === 'string' && !c.message.startsWith('/opm-permissions') ? [`${String(c.type)}: ${c.message}`] : []))
const changes = (): unknown[] => h.toWindow.flatMap(([c, x]) => (c === Channels.sessionChanged ? [x] : []))

it('Pi goes to another conversation in the same folder: the window hears of it once, before anything from there', async () => {
  const { key, pi } = await opens(saved('a.jsonl', A))
  pi.says(starts(A, pi.file))
  await sleep(20)
  expect(changes()).toEqual([])
  h.toWindow = []
  pi.file = saved('b.jsonl', A)
  pi.says(starts(A, pi.file), { type: 'turn_start' }, asksIn(A, pi.file), approval('q1'))
  await sleep(40)
  expect(h.toWindow.slice(0, 1)).toEqual([[Channels.sessionChanged, { file: pi.file, key, what: 'renamed', cwd: A }]])
  expect(heard()).toEqual([A, 'turn_start', 'q1'])
  // Without opm-permissions: at the next question.
  h.toWindow = []
  pi.file = saved('c.jsonl', A)
  pi.says(approval('q2'))
  await sleep(40)
  expect(heard()).toEqual([A, 'q2'])
  expect(changes()).toEqual([{ file: pi.file, key, what: 'renamed', cwd: A }])
})

it.each(['prompt', 'steer', 'follow_up'])('a %s for the conversation the window shows is refused once Pi is in another, and reaches it in its own', async (type) => {
  const a = saved('a.jsonl', A)
  const { key, pi } = await opens(a)
  const send = (message: string, ...on: unknown[]): Promise<unknown> => ipc(Channels.send, key, { type, message }, ...on)
  pi.file = saved('b.jsonl', A)
  pi.says(starts(A, pi.file))
  await sleep(20)
  expect(await send('for a', a)).toEqual({ ok: false, error: "Pi went on in another conversation, so the message wasn't sent." })
  expect(texts(pi)).toEqual([])
  // Its own, written another way too; and one from a window that knows of no file yet.
  for (const [message, ...on] of [['for b', pi.file], ['other slashes', `${sessions}/./b.jsonl`], ['new']]) expect(await send(message!, ...on)).toMatchObject({ ok: true })
  expect(texts(pi)).toEqual([`${type}: for b`, `${type}: other slashes`, `${type}: new`])
})

it('only messages are refused: Stop and what is read still reach Pi', async () => {
  const a = saved('a.jsonl', A)
  const { key, pi } = await opens(a)
  pi.file = saved('b.jsonl', A)
  pi.says(starts(A, pi.file))
  await sleep(20)
  for (const type of ['abort', 'clear_queue', 'get_messages']) expect(await ipc(Channels.send, key, { type }, a)).toMatchObject({ ok: true })
})

it('the folder Pi says it is in holds although its get_state still names the file before', async () => {
  const a = saved('a.jsonl', A)
  const { key, pi } = await opens(a)
  const p = phone()
  await sleep(20)
  h.toWindow = []
  pi.says(starts(B, saved('b.jsonl', B)), asksIn(B, join(sessions, 'b.jsonl')), approval('q1'))
  await sleep(40)
  expect([heard(), folders()]).toEqual([[B, 'q1'], [B]])
  expect((await p.row()).folder).toBe('other')
  expect(changes()).toEqual([{ file: a, key, what: 'renamed', cwd: B }])
})

it('the phone hears of a switch within the folder, and shows the new conversation', async () => {
  const { key, pi } = await opens(saved('a.jsonl', A))
  const p = phone()
  await ipc(Channels.send, key, { type: 'prompt', message: '/opm-permissions ask' })
  const id = await p.watch()
  const shown = (): string[] => p.pushes.flatMap((x) => (x.t === 'snapshot' ? [x.epoch] : []))
  const first = shown().at(-1)
  p.pushes.length = 0
  pi.file = saved('b.jsonl', A)
  pi.says(starts(A, pi.file))
  await sleep(60)
  expect(shown()).toHaveLength(1)
  expect(shown()[0]).not.toBe(first)
  // Now that it shows the new one, a message goes there.
  await p.ask({ t: 'send', session: id, text: 'for b', mode: 'prompt' })
  expect(texts(pi)).toEqual(['prompt: for b'])
})

describe("a phone's message names the epoch it shows", () => {
  const OLD = { code: 'failed', message: "The session went on in another conversation before this message reached Pi, so it wasn't sent." }
  const said = (pi: Script): unknown[] => pi.got.filter((c) => 'message' in c)
  type Phone = ReturnType<typeof phone>
  const epochs = (p: Phone): string[] => p.pushes.flatMap((x) => (x.t === 'snapshot' ? [x.epoch] : []))
  const send = (p: Phone, session: string, text: string, epoch?: string, mode: 'prompt' | 'steer' | 'followUp' = 'prompt'): Promise<unknown> =>
    p.ask({ t: 'send', session, epoch, text, mode })
  /** Open in the window, watched by the phone. */
  async function shown(file?: string): Promise<{ key: SessionKey; pi: Script; p: Phone; id: string; epoch: string }> {
    const { key, pi } = await opens(file)
    const p = phone()
    await ipc(Channels.send, key, { type: 'prompt', message: '/opm-permissions ask' })
    const id = await p.watch()
    return { key, pi, p, id, epoch: epochs(p).at(-1)! }
  }

  it.each(['prompt', 'steer', 'followUp'] as const)('a %s for the conversation before is refused before anything reaches Pi; the next one, and one without an epoch, go', async (mode) => {
    const { pi, p, id, epoch } = await shown(saved('a.jsonl', A))
    pi.file = saved('b.jsonl', A)
    pi.says(starts(A, pi.file))
    await sleep(60)
    const before = said(pi).length
    await expect(send(p, id, 'for a', epoch, mode)).rejects.toMatchObject(OLD)
    expect(said(pi)).toHaveLength(before)
    await send(p, id, 'for b', epochs(p).at(-1), mode)
    await send(p, id, 'from an older app', undefined, mode)
    const type = mode === 'followUp' ? 'follow_up' : mode
    expect(texts(pi)).toEqual([`${type}: for b`, `${type}: from an older app`])
    // Back in the first one: what was written for it goes there.
    pi.file = join(sessions, 'a.jsonl')
    pi.says(starts(A, pi.file))
    await sleep(60)
    await send(p, id, 'for a', epoch, mode)
    expect(texts(pi).at(-1)).toBe(`${type}: for a`)
  })

  it('a new epoch of the same conversation refuses nothing: remote control off and on, closed and opened again', async () => {
    const { key, p, id, pi, epoch } = await shown(saved('a.jsonl', A))
    host!.stop()
    host!.start()
    await sleep(20)
    await p.watch()
    expect(epochs(p).at(-1)).not.toBe(epoch)
    await send(p, id, 'after off and on', epoch)
    expect(texts(pi)).toEqual(['prompt: after off and on'])
    await ipc(Channels.close, key)
    await p.ask({ t: 'watch', session: id })
    expect(pis).toHaveLength(2)
    await send(p, id, 'after opening it again', epoch)
    expect(texts(pis[1])).toEqual(['prompt: after opening it again'])
  })

  it('the first message of a new session goes, before and after its file is there', async () => {
    saved('a.jsonl', A)
    const p = phone()
    const { folders: known } = await p.ask<{ folders: { id: string; name: string }[] }>({ t: 'folders' })
    const { session } = await p.ask<{ session: string }>({ t: 'start', folder: known[0].id })
    await p.ask({ t: 'watch', session })
    const [epoch] = epochs(p)
    const pi = pis.at(-1)!
    pi.says(starts(A, pi.file))
    await send(p, session, 'first', epoch)
    saved('new-0.jsonl', A)
    pi.says({ type: 'agent_start' }, { type: 'agent_settled' })
    await sleep(40)
    await send(p, session, 'second', epoch)
    expect(texts(pi)).toEqual(['prompt: first', 'prompt: second'])
    expect(epochs(p)).toEqual([epoch])
  })

  it("around the window's Clone: one from the page before waits and is refused, one from the new page goes; a cancelled Clone changes nothing", async () => {
    const { key, pi, p, id, epoch } = await shown(saved('a.jsonl', A))
    pi.file = saved('b.jsonl', A)
    const clone = ipc(Channels.send, key, { type: 'clone' })
    const old = expect(send(p, id, 'for a', epoch)).rejects.toMatchObject(OLD)
    await clone
    await old
    await vi.waitFor(() => expect(epochs(p)).toHaveLength(2))
    await send(p, id, 'for the copy', epochs(p)[1]) // at once
    expect(texts(pi)).toEqual(['prompt: for the copy'])
    // Pi stays where it is.
    const cancelled = ipc(Channels.send, key, { type: 'clone' })
    const next = send(p, id, 'still for the copy', epochs(p)[1])
    await Promise.all([cancelled, next])
    expect(texts(pi).at(-1)).toBe('prompt: still for the copy')
  })

  it('while Pi names no file, before or now, nothing is taken for another conversation', async () => {
    hops = null
    const { key, pi, p, id, epoch } = await shown()
    await send(p, id, 'one', epoch)
    pi.file = join(sessions, 'a.jsonl')
    await ipc(Channels.send, key, { type: 'prompt', message: '/x' })
    await send(p, id, 'two', epoch)
    host!.stop()
    host!.start()
    await sleep(20)
    await p.watch()
    const named = epochs(p).at(-1)
    pi.file = undefined
    await ipc(Channels.send, key, { type: 'prompt', message: '/x' })
    host!.stop()
    host!.start()
    await sleep(20)
    await send(p, id, 'three', named)
    expect(texts(pi).filter((t) => t !== 'prompt: /x')).toEqual(['prompt: one', 'prompt: two', 'prompt: three'])
  })

  it('an epoch this computer never gave, or one that is no text, is refused', async () => {
    const { pi, p, id } = await shown(saved('a.jsonl', A))
    await expect(send(p, id, 'x', 'e-other')).rejects.toMatchObject({ code: 'invalid' })
    await expect(send(p, id, 'x', 7 as never)).rejects.toThrow('The epoch')
    expect(texts(pi)).toEqual([])
  })
})
