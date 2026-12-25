// Remote control on a computer with a Tailscale address, without the 127.0.0.1 switch the other remote tests use: the
// app finds the address itself, listens there and nowhere else, and a phone pairs through it. CI gives its Windows
// machine such an address (.github/workflows/test.yml) and names it in OPM_TEST_TAILNET; elsewhere this is skipped, so
// it never listens on the owner's own Tailscale network.
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { connect } from 'node:net'
import { networkInterfaces, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { RemoteClient } from '../../src/main/remote/client'
import type { PairingCode } from '../../src/shared/remote'

const address = process.env.OPM_TEST_TAILNET ?? ''
const port = 47716

let app: ElectronApplication | undefined
let dir = ''
test.afterEach(async () => {
  await app?.close().catch(() => {})
  if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

/** 'open', or why a plain connection failed. */
const reach = (host: string): Promise<string> =>
  new Promise((done) => {
    const s = connect({ host, port, timeout: 5000 })
    s.once('connect', () => (s.destroy(), done('open')))
    s.once('timeout', () => (s.destroy(), done('timeout')))
    s.once('error', (e: NodeJS.ErrnoException) => done(e.code ?? e.message))
  })

test('finds the Tailscale address, listens only there, and a phone pairs through it', async () => {
  test.skip(!address, 'needs OPM_TEST_TAILNET, an address of this machine in the Tailscale range')
  dir = mkdtempSync(join(tmpdir(), 'opm-desktop-e2e-'))
  const env = { ...process.env } as Record<string, string>
  delete env.OPM_REMOTE_HOST
  app = await electron.launch({
    args: [resolve('out/main/index.js'), `--user-data-dir=${join(dir, 'profile')}`],
    env: {
      ...env,
      OPM_PI_BIN: `node "${resolve('test/fake-pi/fake-pi.mjs')}"`,
      PI_CODING_AGENT_SESSION_DIR: join(dir, 'sessions'),
      OPM_REMOTE_PORT: String(port)
    }
  })
  const win = await app.firstWindow()
  await win.evaluate(() => window.pi.setRemote!(true))
  await expect.poll(() => win.evaluate(async () => (await window.pi.getRemote!()).state)).toMatchObject({ status: 'on' })

  const { qr } = await win.evaluate(() => window.pi.remotePairingCode!())
  const code = JSON.parse(qr) as PairingCode
  expect(code).toMatchObject({ host: address, port })

  await win.evaluate(() => window.pi.onRemotePairRequest!((req) => void window.pi.answerRemotePair!(req.id, true)))
  const phone = await RemoteClient.connect(`ws://${address}:${port}`)
  const reply = await phone.request('pair', { protocol: 1, app: '1.0', code: code.code, phone: 'Test iPhone' })
  expect(reply).toMatchObject({ t: 'ok', data: { computer: { platform: process.platform === 'win32' ? 'windows' : 'mac' } } })
  phone.close()

  const others = Object.values(networkInterfaces()).flatMap((list) => (list ?? []).filter((a) => a.family === 'IPv4' && a.address !== address))
  expect(others.length).toBeGreaterThan(0)
  for (const a of others) expect(await reach(a.address), a.address).not.toBe('open')

  await win.evaluate(() => window.pi.setRemote!(false))
  await expect.poll(() => reach(address)).not.toBe('open')
})
