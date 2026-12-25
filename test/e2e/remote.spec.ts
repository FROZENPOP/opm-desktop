// Remote control end to end, through the unpackaged build's development switches: it listens on 127.0.0.1 instead of
// the Tailscale address (OPM_REMOTE_HOST) so a test phone can reach it. Off by default; pairing through the window's
// Allow; watch, send and stop on a session the window opened; a session the phone opens takes the window's level
// first; a paired phone reconnects after a restart; turning off and quitting close every connection, and no Pi
// outlives the app.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { RemoteClient } from '../../src/main/remote/client'
import { RemoteClose, type PairingCode, type RemotePush, type RemoteSession } from '../../src/shared/remote'

const created: string[] = []
const apps: ElectronApplication[] = []
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'opm-desktop-e2e-'))
  created.push(dir)
  return dir
}
const clients: RemoteClient[] = []

test.afterEach(async () => {
  for (const c of clients.splice(0)) c.close()
  for (const app of apps.splice(0)) await app.close().catch(() => {})
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const s = createServer()
    s.once('error', fail)
    s.listen(0, '127.0.0.1', () => {
      const a = s.address()
      s.close(() => (typeof a === 'object' && a ? done(a.port) : fail(new Error('no port'))))
    })
  })
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

interface Rig {
  port: number
  profile: string
  sessions: string
  log: string
  pidFile: string
}

async function rig(): Promise<Rig> {
  const dir = temp()
  return { port: await freePort(), profile: join(dir, 'profile'), sessions: join(dir, 'sessions'), log: join(dir, 'messages.jsonl'), pidFile: join(dir, 'pi.pid') }
}

// Own profile, own sessions folder and the fake Pi: nothing of the owner's is read or written, and nothing listens
// beyond this machine.
async function launch(r: Rig, env: Record<string, string> = {}): Promise<{ app: ElectronApplication; win: Page }> {
  const app = await electron.launch({
    args: [resolve('out/main/index.js'), `--user-data-dir=${r.profile}`],
    env: {
      ...process.env,
      OPM_PI_BIN: `node "${resolve('test/fake-pi/fake-pi.mjs')}"`,
      PI_CODING_AGENT_SESSION_DIR: r.sessions,
      FAKE_PI_EAGER_SESSION: '1',
      FAKE_PI_MESSAGE_LOG: r.log,
      FAKE_PI_PID_FILE: r.pidFile,
      OPM_REMOTE_HOST: '127.0.0.1',
      OPM_REMOTE_PORT: String(r.port),
      ...env
    }
  })
  apps.push(app)
  return { app, win: await app.firstWindow() }
}

const url = (r: Rig): string => `ws://127.0.0.1:${r.port}`
async function connect(r: Rig): Promise<RemoteClient> {
  const c = await RemoteClient.connect(url(r))
  clients.push(c)
  return c
}

/** Opens a session in a new folder through the window's own Choose folder. */
async function openInWindow(app: ElectronApplication, win: Page): Promise<string> {
  const folder = temp()
  await app.evaluate(({ dialog }, d) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [d] })
  }, folder)
  await win.getByRole('button', { name: 'Choose folder' }).click()
  await expect(win.getByTestId('session-folder')).toBeVisible()
  await expect(win.getByText('Starting Pi…')).toBeHidden()
  return folder
}

/** Pairs a phone, answering Allow at the window. */
async function pair(r: Rig, win: Page): Promise<{ client: RemoteClient; token: string }> {
  await expect(win.getByRole('button', { name: 'Settings' })).toBeVisible() // the page has loaded: it can show the dialog
  const { qr } = await win.evaluate(() => window.pi.remotePairingCode!())
  const code = JSON.parse(qr) as PairingCode
  expect(code).toMatchObject({ v: 1, host: '127.0.0.1', port: r.port })
  const client = await connect(r)
  const asked = client.request('pair', { protocol: 1, app: '1.0', code: code.code, phone: 'Test iPhone' })
  await win.getByRole('alertdialog').getByRole('button', { name: 'Allow' }).click()
  const reply = await asked
  expect(reply.t).toBe('ok')
  return { client, token: (reply as { data: { token: string } }).data.token }
}

const isState = (status: string) => (p: RemotePush): boolean => p.t === 'update' && p.ops.some((o) => o.op === 'state' && o.state.status === status)
const messages = (r: Rig): { type: string; message: string }[] =>
  existsSync(r.log)
    ? readFileSync(r.log, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as { type: string; message: string })
    : []

test('is off by default: nothing listens until it is turned on, and off again closes every connection', async () => {
  const r = await rig()
  const { win } = await launch(r)
  expect(await win.evaluate(() => window.pi.getRemote!())).toMatchObject({ state: { status: 'off' }, phones: [] })
  await expect(connect(r)).rejects.toThrow(/ECONNREFUSED/)

  const info = await win.evaluate(() => window.pi.setRemote!(true))
  expect(info.state).toEqual({ status: 'on', host: '127.0.0.1', port: r.port })
  const { client } = await pair(r, win)
  expect((await win.evaluate(() => window.pi.getRemote!())).phones).toEqual([expect.objectContaining({ name: 'Test iPhone', connected: true })])

  await win.evaluate(() => window.pi.setRemote!(false))
  expect((await client.closed).code).toBe(RemoteClose.off)
  await expect(connect(r)).rejects.toThrow(/ECONNREFUSED/)
})

test("nothing pairs when the window says Don't allow", async () => {
  const r = await rig()
  const { win } = await launch(r, { OPM_REMOTE: '1' })
  await win.evaluate(() => {
    window.pi.onRemotePairRequest!((req) => void window.pi.answerRemotePair!(req.id, false))
  })
  const { qr } = await win.evaluate(() => window.pi.remotePairingCode!())
  const client = await connect(r)
  const reply = client.request('pair', { protocol: 1, app: '1.0', code: (JSON.parse(qr) as PairingCode).code, phone: 'Stranger' })
  expect((await client.closed).code).toBe(1000)
  void reply
  expect((await win.evaluate(() => window.pi.getRemote!())).phones).toEqual([])
})

test('a paired phone watches a session the window opened, sends, is refused a slash command, and stops a run', async () => {
  const r = await rig()
  const { app, win } = await launch(r, { OPM_REMOTE: '1' })
  await openInWindow(app, win)
  const { client } = await pair(r, win)
  const list = await client.request('sessions')
  expect(list.t).toBe('ok')
  const sessions = (list as { data: { sessions: RemoteSession[] } }).data.sessions
  const live = sessions.find((s) => s.open)!
  expect(live).toMatchObject({ status: 'idle', waiting: 0 })

  expect((await client.request('watch', { session: live.id })).t).toBe('ok')
  await client.waitFor((p) => p.t === 'snapshot' && p.session === live.id)

  const from = client.pushes.length
  expect((await client.request('send', { session: live.id, text: 'hello', mode: 'prompt' })).t).toBe('ok')
  await client.waitFor(isState('idle'), 10_000, from)
  const ops = client.pushes.slice(from).flatMap((p) => (p.t === 'update' ? p.ops : []))
  expect(ops).toContainEqual(expect.objectContaining({ op: 'put', item: expect.objectContaining({ kind: 'user', text: 'hello' }) }))
  expect(ops).toContainEqual(expect.objectContaining({ op: 'put', item: expect.objectContaining({ kind: 'tool', name: 'bash', title: 'ls' }) }))
  // The window shows what the phone sent.
  await expect(win.getByText('All done: the folder has a README and a src directory.')).toBeVisible()

  for (const text of ['/opm-permissions full', '\u200b/opm-permissions full', ' \t/compact']) {
    const refused = await client.request('send', { session: live.id, text, mode: 'prompt' })
    expect(refused).toMatchObject({ t: 'error', code: 'invalid', message: "Commands can't be run from the phone." })
  }
  expect(messages(r).filter((m) => m.message?.includes('full') || m.message?.includes('compact'))).toEqual([])

  const running = client.pushes.length
  await client.request('send', { session: live.id, text: 'slow: go', mode: 'prompt' })
  await client.waitFor(isState('running'), 10_000, running)
  expect((await client.request('stop', { session: live.id })).t).toBe('ok')
  await client.waitFor((p) => p.t === 'update' && p.ops.some((o) => o.op === 'put' && o.item.kind === 'note' && o.item.text === 'Stopped.'), 10_000, running)
})

test("a session the phone starts takes the window's permission level before the phone's first message", async () => {
  const r = await rig()
  const { app, win } = await launch(r, { OPM_REMOTE: '1' })
  await win.evaluate(() => localStorage.setItem('opm.permissionLevel', 'read-only'))
  await win.reload()
  const folder = await openInWindow(app, win)
  await expect.poll(() => messages(r).some((m) => m.message === '/opm-permissions read-only')).toBe(true)
  // The window's session writes its file once it has a prompt, so the folder is one the phone can pick.
  const box = win.getByRole('combobox', { name: 'Message' })
  await box.fill('hi')
  await box.press('Enter')
  await expect(win.getByText('All done: the folder has a README and a src directory.')).toBeVisible()

  const { client } = await pair(r, win)
  const folders = (await client.request('folders')) as { t: 'ok'; data: { folders: { id: string; name: string }[] } }
  // By name: Pi reports the real path (/private/var on macOS) of the temp folder.
  const f = folders.data.folders.find((x) => x.name === basename(folder))
  expect(f, JSON.stringify(folders)).toBeDefined()
  const opened = win.evaluate(() => new Promise((done) => window.pi.onRemoteOpened!(done)))
  const started = (await client.request('start', { folder: f!.id })) as { t: 'ok'; data: { session: string } }
  expect(started.t).toBe('ok')
  expect(await opened).toMatchObject({ cwd: expect.stringContaining(basename(folder)) })
  await client.request('watch', { session: started.data.session })
  const before = messages(r).length
  await client.request('send', { session: started.data.session, text: 'from the phone', mode: 'prompt' })
  await expect.poll(() => messages(r).length).toBeGreaterThan(before)
  const all = messages(r).map((m) => m.message)
  const phone = all.lastIndexOf('from the phone')
  expect(all.slice(0, phone).lastIndexOf('/opm-permissions read-only')).toBeGreaterThan(all.indexOf('hi'))

  expect((await client.request('start', { folder: 'f-999' })).t).toBe('error')
})

test('a session the phone opens takes the saved level the window told main at start, then the one it was changed to', async () => {
  const r = await rig()
  const folder = temp()
  mkdirSync(r.sessions, { recursive: true })
  const at = new Date().toISOString()
  const lines = [
    { type: 'session', version: 3, id: 'seed', timestamp: at, cwd: folder },
    { type: 'message', id: 'm1', parentId: null, timestamp: at, message: { role: 'user', content: 'Fix the build', timestamp: Date.now() } }
  ]
  writeFileSync(join(r.sessions, 'seed.jsonl'), lines.map((l) => JSON.stringify(l) + '\n').join(''))
  const { win } = await launch(r, { OPM_REMOTE: '1' })
  await win.evaluate(() => localStorage.setItem('opm.permissionLevel', 'auto-edit'))
  await win.reload()
  const { client } = await pair(r, win)
  const list = (await client.request('sessions')) as { data: { sessions: RemoteSession[] } }
  expect((await client.request('watch', { session: list.data.sessions[0].id })).t).toBe('ok')
  // Main sends it, and so does the window when the session appears there. (Until main has heard one it is read-only:
  // host.test.ts.)
  const levels = (): Set<string> => new Set(messages(r).map((m) => m.message))
  expect(levels()).toEqual(new Set(['/opm-permissions auto-edit']))

  expect(await win.evaluate(() => window.pi.setRemoteLevel!('everything' as 'full').then(() => 'taken', (e: Error) => e.message))).toContain('A permission level is one of')
  await win.getByRole('button', { name: /^Permissions:/ }).click()
  await win.getByRole('option', { name: /^Read only/ }).click()
  const { data } = (await client.request('folders')) as { data: { folders: { id: string }[] } }
  expect((await client.request('start', { folder: data.folders[0].id })).t).toBe('ok')
  await expect.poll(() => messages(r).at(-1)?.message).toBe('/opm-permissions read-only')
  expect(levels()).toEqual(new Set(['/opm-permissions auto-edit', '/opm-permissions read-only']))
})

test('a paired phone reconnects after the app restarts; removed, its connection closes and its token never works again', async () => {
  const r = await rig()
  const first = await launch(r)
  await first.win.evaluate(() => window.pi.setRemote!(true))
  const { token, client } = await pair(r, first.win)
  await first.app.close()
  apps.splice(apps.indexOf(first.app), 1)
  expect((await client.closed).code).toBe(RemoteClose.off)

  // Turned on in the first run, so it is on again without OPM_REMOTE.
  const second = await launch(r)
  await expect.poll(async () => (await second.win.evaluate(() => window.pi.getRemote!())).state.status).toBe('on')
  const again = await connect(r)
  expect(await again.request('hello', { protocol: 1, app: '1.0', token })).toMatchObject({ t: 'ok', data: { protocol: 1 } })

  const [phone] = (await second.win.evaluate(() => window.pi.getRemote!())).phones
  await second.win.evaluate((id) => window.pi.removeRemotePhone!(id), phone.id)
  expect((await again.closed).code).toBe(RemoteClose.removed)
  const stranger = await connect(r)
  expect(await stranger.request('hello', { protocol: 1, app: '1.0', token })).toMatchObject({ t: 'error', code: 'unauthorized' })
})

test('a dialog open before remote control is turned on reaches the phone, and Clone in the window takes the phone along', async () => {
  const r = await rig()
  const { app, win } = await launch(r)
  await openInWindow(app, win)
  const box = win.getByRole('combobox', { name: 'Message' })
  await box.fill('hi')
  await box.press('Enter')
  await expect(win.getByText('All done: the folder has a README and a src directory.')).toBeVisible()
  await box.fill('select: go')
  await box.press('Enter')
  await expect(win.getByRole('button', { name: 'Deny' })).toBeVisible()

  await win.evaluate(() => window.pi.setRemote!(true))
  const { client } = await pair(r, win)
  const list = (await client.request('sessions')) as { data: { sessions: RemoteSession[] } }
  const id = list.data.sessions.find((s) => s.open)!.id
  expect((await client.request('watch', { session: id })).t).toBe('ok')
  const snap = await client.waitFor((p): p is Extract<RemotePush, { t: 'snapshot' }> => p.t === 'snapshot')
  expect(snap.dialogs).toHaveLength(1)
  const from = client.pushes.length
  expect((await client.request('answer', { session: id, dialog: snap.dialogs[0].id, answer: { value: 'Deny' } })).t).toBe('ok')
  await client.waitFor(isState('idle'), 10_000, from)

  await box.fill('/clone')
  await box.press('Enter')
  await expect(win.getByText('Cloned. The original is still in the sidebar.')).toBeVisible()
  const moved = await client.waitFor((p): p is Extract<RemotePush, { t: 'snapshot' }> => p.t === 'snapshot' && p.epoch !== snap.epoch)
  expect(moved.session).toBe(id)
  expect(moved.items.some((i) => i.kind === 'user' && i.text === 'hi')).toBe(true)
  // The clone's Pi starts at its own default level: it has the window's again before the phone's message.
  expect((await client.request('send', { session: id, text: 'from the phone', mode: 'prompt' })).t).toBe('ok')
  await expect.poll(() => messages(r).map((m) => m.message).slice(-2)).toEqual(['/opm-permissions ask', 'from the phone'])
  const after = (await client.request('sessions')) as { data: { sessions: RemoteSession[] } }
  expect(after.data.sessions.filter((s) => s.open).map((s) => s.id)).toEqual([id])
  expect(after.data.sessions.length).toBe(2)
})

test('quitting closes every connection and leaves no Pi running', async () => {
  const r = await rig()
  const { app, win } = await launch(r, { OPM_REMOTE: '1' })
  await openInWindow(app, win)
  await expect.poll(() => existsSync(r.pidFile)).toBe(true)
  const pid = Number(readFileSync(r.pidFile, 'utf8'))
  const { client } = await pair(r, win)
  await app.close()
  apps.splice(apps.indexOf(app), 1)
  expect((await client.closed).code).toBe(RemoteClose.off)
  await expect.poll(() => alive(pid)).toBe(false)
})
