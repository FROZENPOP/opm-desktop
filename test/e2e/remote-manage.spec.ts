// Managing sessions from a phone, end to end: rename, archive and delete on a session the window opened, what they are
// refused for, what the window does reaching the phone, and a run's subagents. The Trash is a folder of the test's.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { RemoteClient } from '../../src/main/remote/client'
import type { PairingCode, RemoteItem, RemotePush, RemoteSession, RemoteSubagentDetail } from '../../src/shared/remote'

const created: string[] = []
const apps: ElectronApplication[] = []
const clients: RemoteClient[] = []
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'opm-desktop-e2e-'))
  created.push(dir)
  return dir
}

test.afterEach(async () => {
  for (const c of clients.splice(0)) c.close()
  for (const app of apps.splice(0)) await app.close().catch(() => {})
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

const freePort = (): Promise<number> =>
  new Promise((done, fail) => {
    const s = createServer()
    s.once('error', fail)
    s.listen(0, '127.0.0.1', () => {
      const a = s.address()
      s.close(() => (typeof a === 'object' && a ? done(a.port) : fail(new Error('no port'))))
    })
  })

interface Rig {
  port: number
  profile: string
  sessions: string
  trash: string
}
async function rig(): Promise<Rig> {
  const dir = temp()
  const r = { port: await freePort(), profile: join(dir, 'profile'), sessions: join(dir, 'sessions'), trash: join(dir, 'trash') }
  mkdirSync(r.sessions, { recursive: true })
  mkdirSync(r.trash)
  return r
}

/** A session on disk, whose last run ended with this stopReason. */
function seed(r: Rig, name: string, stopReason = 'stop'): string {
  const file = join(r.sessions, `${name}.jsonl`)
  const at = new Date().toISOString()
  const lines = [
    { type: 'session', version: 3, id: name, timestamp: at, cwd: temp() },
    { type: 'message', id: 'm1', parentId: null, timestamp: at, message: { role: 'user', content: `Work on ${name}`, timestamp: Date.now() } },
    { type: 'message', id: 'm2', parentId: 'm1', timestamp: at, message: { role: 'assistant', content: [{ type: 'text', text: 'Yes.' }], stopReason, timestamp: Date.now() } }
  ]
  writeFileSync(file, lines.map((l) => JSON.stringify(l) + '\n').join(''))
  return file
}

// Own profile, own sessions folder, the fake Pi and a stand-in for the Trash: nothing of the owner's is touched.
async function launch(r: Rig, env: Record<string, string> = {}): Promise<{ app: ElectronApplication; win: Page }> {
  const app = await electron.launch({
    args: [resolve('out/main/index.js'), `--user-data-dir=${r.profile}`],
    env: {
      ...process.env,
      OPM_PI_BIN: `node "${resolve('test/fake-pi/fake-pi.mjs')}"`,
      PI_CODING_AGENT_SESSION_DIR: r.sessions,
      OPM_REMOTE: '1',
      OPM_REMOTE_HOST: '127.0.0.1',
      OPM_REMOTE_PORT: String(r.port),
      ...env
    }
  })
  apps.push(app)
  await app.evaluate(({ shell }, trash) => {
    shell.trashItem = async (path) => {
      const { renameSync } = process.getBuiltinModule('node:fs')
      const { basename, join: at } = process.getBuiltinModule('node:path')
      renameSync(path, at(trash, basename(path)))
    }
  }, r.trash)
  return { app, win: await app.firstWindow() }
}

class Phone {
  constructor(readonly client: RemoteClient, readonly features: string[]) {}

  static async pair(r: Rig, win: Page): Promise<Phone> {
    await win.evaluate(() => {
      window.pi.onRemotePairRequest!((req) => void window.pi.answerRemotePair!(req.id, true))
    })
    const { qr } = await win.evaluate(() => window.pi.remotePairingCode!())
    const client = await RemoteClient.connect(`ws://127.0.0.1:${r.port}`)
    clients.push(client)
    const reply = await client.request('pair', { protocol: 1, app: '1.0', code: (JSON.parse(qr) as PairingCode).code, phone: 'Test iPhone' })
    expect(reply.t).toBe('ok')
    return new Phone(client, (reply as unknown as { data: { computer: { features: string[] } } }).data.computer.features)
  }

  /** The answer's data, or the error's code. */
  async ask<T = object>(t: string, params: object = {}): Promise<T | string> {
    const r = (await this.client.request(t as 'sessions', params)) as unknown as { t: string; data?: T; code?: string }
    return r.t === 'ok' ? (r.data ?? ({} as T)) : r.code!
  }

  async rows(): Promise<RemoteSession[]> {
    return ((await this.ask('sessions')) as { sessions: RemoteSession[] }).sessions
  }

  async row(title: string): Promise<RemoteSession> {
    const s = (await this.rows()).find((x) => x.title === title)
    expect(s, title).toBeDefined()
    return s!
  }

  /** Waits for a sessions push, sent after `from`, that looks like this. */
  async pushed(from: number, like: (s: RemoteSession[]) => boolean): Promise<void> {
    await this.client.waitFor((p) => p.t === 'sessions' && like(p.sessions), 10_000, from)
  }

  async watch(session: string): Promise<void> {
    expect(await this.ask('watch', { session })).toEqual({})
    await this.client.waitFor((p) => p.t === 'snapshot' && p.session === session)
  }
}

const status = (s: string) => (p: RemotePush): boolean => p.t === 'update' && p.ops.some((o) => o.op === 'state' && o.state.status === s)

test('a phone renames, archives, brings back and deletes a session it has open; asked twice, no harm', async () => {
  const r = await rig()
  const file = seed(r, 'one')
  const { win } = await launch(r)
  const phone = await Phone.pair(r, win)
  expect(phone.features).toEqual(expect.arrayContaining(['manage', 'subagents', 'messageKeys']))
  const changes = win.evaluateHandle(() => {
    const seen: string[] = []
    window.pi.onSessionChanged!((c) => void seen.push(c.what))
    return seen
  })
  await changes
  const { id } = await phone.row('Work on one')
  await phone.watch(id)

  expect(await phone.ask('rename', { session: id, name: '  A new\nname ' })).toEqual({})
  expect(await phone.row('A new name')).toMatchObject({ id, open: true })

  let from = phone.client.pushes.length
  expect(await phone.ask('archive', { session: id })).toEqual({})
  await phone.client.waitFor((p) => p.t === 'ended' && p.session === id, 10_000, from)
  await phone.pushed(from, (s) => s.some((x) => x.id === id && x.archived === true && !x.open))
  expect(await phone.ask('archive', { session: id })).toEqual({})
  expect(existsSync(file)).toBe(true)

  expect(await phone.ask('unarchive', { session: id })).toEqual({})
  expect((await phone.rows()).find((s) => s.id === id)?.archived).toBeUndefined()

  from = phone.client.pushes.length
  expect(await phone.ask('delete', { session: id })).toEqual({})
  await phone.pushed(from, (s) => !s.some((x) => x.id === id))
  expect(await phone.ask('delete', { session: id })).toEqual({})
  expect([existsSync(file), readdirSync(r.trash)]).toEqual([false, ['one.jsonl']])
  expect(await (await changes).jsonValue()).toEqual(['renamed', 'archived', 'unarchived', 'deleted'])
})

test('a session that works is busy; Stop gives back what was queued; a failed Trash leaves the file', async () => {
  const r = await rig()
  const file = seed(r, 'one')
  const { app, win } = await launch(r)
  const phone = await Phone.pair(r, win)
  const { id } = await phone.row('Work on one')
  await phone.watch(id)
  const from = phone.client.pushes.length
  expect(await phone.ask('send', { session: id, key: 'go-0123456789abcdef', text: 'slow: go', mode: 'prompt' })).toEqual({})
  await phone.client.waitFor(status('running'), 10_000, from)
  expect([await phone.ask('archive', { session: id }), await phone.ask('delete', { session: id })]).toEqual(['busy', 'busy'])
  expect(await phone.ask('send', { session: id, text: 'later', mode: 'followUp' })).toEqual({})
  const [go, sooner, photos] = ['go', 'sooner', 'photos'].map((k) => `${k}-0123456789abcdef`)
  for (let i = 0; i < 2; i++) expect(await phone.ask('send', { session: id, key: sooner, text: 'sooner', mode: 'steer' })).toEqual({})
  // A message of photos only has no text, but it waited too.
  const photo = { mimeType: 'image/png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]).toString('base64') }
  expect(await phone.ask('send', { session: id, key: photos, text: '', images: [photo], mode: 'steer' })).toEqual({})
  expect(await phone.ask('stop', { session: id })).toEqual({ queued: ['sooner', '', 'later'], keys: [sooner, photos, null] })
  // Pushed after that answer, for a phone it didn't reach; and it can be asked for.
  await phone.client.waitFor((p) => p.t === 'fates' && p.fates[sooner] === 'returned' && p.fates[photos] === 'returned', 10_000, from)
  expect(await phone.ask('fates', { keys: [go, sooner, 'never-0123456789abcdef'] })).toEqual({ fates: { [go]: 'taken', [sooner]: 'returned', ['never-0123456789abcdef']: 'unknown' } })
  await expect.poll(async () => (await phone.rows())[0]).toMatchObject({ status: 'idle', ended: 'stopped', open: true })

  await app.evaluate(({ shell }) => {
    shell.trashItem = () => Promise.reject(new Error('no Trash here'))
  })
  expect(await phone.client.request('delete', { session: id })).toMatchObject({ t: 'error', code: 'failed', message: expect.stringContaining('no Trash here') })
  expect(existsSync(file)).toBe(true)
})

test('what the window archives reaches the phone at once and survives a restart; a message brings it back', async () => {
  const r = await rig()
  const one = seed(r, 'one')
  seed(r, 'two', 'aborted')
  seed(r, 'three', 'error')
  const first = await launch(r)
  const phone = await Phone.pair(r, first.win)
  expect((await phone.rows()).map((s) => [s.title, s.ended]).sort()).toEqual([
    ['Work on one', undefined],
    ['Work on three', 'failed'],
    ['Work on two', 'stopped']
  ])
  const from = phone.client.pushes.length
  await first.win.evaluate((f) => window.pi.archiveSession!(f, true), one)
  await phone.pushed(from, (s) => s.some((x) => x.title === 'Work on one' && x.archived === true))
  await first.app.close()
  apps.splice(apps.indexOf(first.app), 1)

  const second = await launch(r)
  const again = await Phone.pair(r, second.win)
  const { id, archived } = await again.row('Work on one')
  expect(archived).toBe(true)
  await again.watch(id)
  expect((await again.rows()).find((s) => s.id === id)?.archived).toBe(true) // opening it doesn't
  expect(await again.ask('send', { session: id, text: 'hello', mode: 'prompt' })).toEqual({})
  await expect.poll(async () => (await again.rows()).find((s) => s.id === id)?.archived).toBeUndefined()
})

test('the list says what a session waits for; a run shows its subagent, and one is read in full', async () => {
  const r = await rig()
  seed(r, 'one')
  const { win } = await launch(r)
  const phone = await Phone.pair(r, win)
  const { id } = await phone.row('Work on one')
  await phone.watch(id)
  expect(await phone.ask('send', { session: id, text: 'select: go', mode: 'prompt' })).toEqual({})
  await expect.poll(async () => (await phone.rows())[0]).toMatchObject({ waiting: 1, waitingFor: 'approval', activity: 'wants to run rm -rf build?' })
  expect(await phone.ask('delete', { session: id })).toBe('busy')
  await phone.ask('stop', { session: id })
  await expect.poll(async () => (await phone.rows())[0].status).toBe('idle')

  const from = phone.client.pushes.length
  expect(await phone.ask('send', { session: id, text: 'busy: go', mode: 'prompt' })).toEqual({})
  await phone.client.waitFor(status('idle'), 20_000, from)
  const puts = phone.client.pushes.slice(from).flatMap((p) => (p.t === 'update' ? p.ops : [])).flatMap((o) => (o.op === 'put' && o.item.kind === 'tool' && o.item.name === 'subagent' ? [o.item] : []))
  const states = puts.map((i: Extract<RemoteItem, { kind: 'tool' }>) => i.subagents?.list[0].state)
  // At first the model is still writing the call: whom it asks isn't known yet.
  expect(states.find((x) => x !== undefined)).toBe('running')
  expect(states.at(-1)).toBe('done')
  const detail = (await phone.ask<RemoteSubagentDetail>('subagent', { session: id, item: puts[0].id, index: 0 })) as RemoteSubagentDetail
  expect(detail).toMatchObject({ kind: 'scout', task: 'Find the entry point', state: 'done' })
  expect(await phone.ask('subagent', { session: id, item: puts[0].id, index: 1 })).toBe('not-found')
})
