// Remote control on and off, with made-up interface lists and a fake server: off by default, listening only on the
// Tailscale address and following it as it moves or goes, the power blocker held exactly while on, pairing asked at the
// computer, and Remove and quit closing every connection.
import type { NetworkInterfaceInfo } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RemoteInfo, RemotePairRequest } from '../../shared/ipc'
import { REMOTE_PORT, RemoteClose, type PairingCode } from '../../shared/remote'
import type { Interfaces } from './address'
import { ALLOW_MS, createRemoteControl, type ControlDeps, type RemoteControl } from './control'
import { createRemoteStore, type RemoteStore } from './pairing'
import type { RemoteServer, ServerDeps } from './server'

const v4 = (address: string): NetworkInterfaceInfo => ({ address, family: 'IPv4', internal: false, netmask: '255.255.255.255', mac: '00:00:00:00:00:00', cidr: `${address}/32` })
const v6 = (address: string): NetworkInterfaceInfo => ({ address, family: 'IPv6', internal: false, netmask: 'ffff:ffff:ffff:ffff::', mac: '00:00:00:00:00:00', cidr: `${address}/64`, scopeid: 0 })
const LAN: Interfaces = { en0: [v4('192.168.1.20')] }
const TS = (a: string): Interfaces => ({ ...LAN, utun4: [v4(a), v6('fd7a:115c:a1e0::6a01:6667')] })
const CARRIER: Interfaces = { ...LAN, pdp_ip0: [v4('100.72.14.9')] }

interface FakeServer extends RemoteServer {
  host: string
  closedWith?: number
  dropped: { phone: string; code: number }[]
  deps: ServerDeps
}

interface SetupOptions {
  env?: NodeJS.ProcessEnv
  isPackaged?: boolean
  ifaces?: Interfaces
  stored?: string
  listenError?: string
  listenMessage?: string
}

interface Harness {
  control: RemoteControl
  store: RemoteStore
  files: Map<string, string>
  servers: FakeServer[]
  live(): FakeServer[]
  blockers: Set<number>
  events: string[]
  infos: RemoteInfo[]
  pairRequests: RemotePairRequest[]
  pairEnded: string[]
  codeFiles: string[]
  setIfaces(i: Interfaces): void
  /** Set: writing the file fails with it. */
  writes: { error?: Error }
}

function setup(opts: SetupOptions = {}): Harness {
  let ifaces = opts.ifaces ?? TS('100.101.102.103')
  const files = new Map<string, string>(opts.stored ? [['/r.json', opts.stored]] : [])
  const writes: Harness['writes'] = {}
  const store = createRemoteStore({
    file: '/r.json',
    readFile: async (p) => {
      const v = files.get(p)
      if (v === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return v
    },
    writeFile: async (p, d) => {
      if (writes.error) throw writes.error
      files.set(p, d)
    }
  })
  const servers: FakeServer[] = []
  const blockers = new Set<number>()
  let nextBlocker = 1
  const events: string[] = []
  const infos: RemoteInfo[] = []
  const pairRequests: RemotePairRequest[] = []
  const pairEnded: string[] = []
  const codeFiles: string[] = []
  const deps: ControlDeps = {
    store,
    env: opts.env ?? {},
    isPackaged: opts.isPackaged ?? true,
    interfaces: () => ifaces,
    computer: () => ({ id: 'c-1', name: 'Studio', platform: 'mac', app: '1.0.0' }),
    host: {
      start: () => events.push('host start'),
      stop: () => events.push('host stop'),
      removed: (id) => events.push(`host removed ${id}`),
      handle: async () => ({}),
      caughtUp: () => {},
      sessionsChanged: () => {}
    },
    power: {
      start: () => {
        const id = nextBlocker++
        blockers.add(id)
        return id
      },
      stop: (id) => void blockers.delete(id)
    },
    window: { changed: (i) => infos.push(i), pairRequest: (r) => pairRequests.push(r), pairEnded: (id) => pairEnded.push(id) },
    writeCodeFile: (_p, text) => codeFiles.push(text),
    listen: async (host, port, sdeps) => {
      if (opts.listenError) throw Object.assign(new Error(opts.listenMessage ?? 'listen'), { code: opts.listenError })
      const s: FakeServer = {
        host,
        port,
        deps: sdeps,
        dropped: [],
        connections: () => [],
        drop: (phone, code) => void s.dropped.push({ phone, code }),
        close: async (code) => void (s.closedWith = code)
      }
      servers.push(s)
      return s
    },
    checkMs: 60_000
  }
  const control = createRemoteControl(deps)
  const live = (): FakeServer[] => servers.filter((s) => s.closedWith === undefined)
  return { writes, control, store, files, servers, live, blockers, events, infos, pairRequests, pairEnded, codeFiles, setIfaces: (i) => void (ifaces = i) }
}

const controls: { shutdown(): Promise<void> }[] = []
afterEach(async () => {
  for (const c of controls.splice(0)) await c.shutdown()
  vi.useRealTimers()
})
function make(opts: SetupOptions = {}): Harness {
  const t = setup(opts)
  controls.push(t.control)
  return t
}

describe('remote control on and off', () => {
  it('is off by default: nothing listens and no power blocker is held', async () => {
    const t = make()
    await t.control.init()
    expect(t.servers).toHaveLength(0)
    expect(t.blockers.size).toBe(0)
    expect(t.control.busy()).toBe(false)
    expect(t.control.info()).toEqual({ state: { status: 'off' }, computerName: 'Studio', phones: [] })
    expect(() => t.control.pairingCode()).toThrow(/isn't listening/)
  })

  it('listens only on the Tailscale address, on port 47615, and holds the power blocker while on', async () => {
    const t = make()
    await t.control.init()
    const info = await t.control.setEnabled(true)
    expect(info.state).toEqual({ status: 'on', host: '100.101.102.103', port: REMOTE_PORT })
    expect(t.servers.map((s) => [s.host, s.port])).toEqual([['100.101.102.103', REMOTE_PORT]])
    expect(t.blockers.size).toBe(1)
    expect(JSON.parse(t.files.get('/r.json')!)).toMatchObject({ enabled: true })

    await t.control.setEnabled(false)
    expect(t.servers[0].closedWith).toBe(RemoteClose.off)
    expect(t.blockers.size).toBe(0)
    expect(t.control.busy()).toBe(false)
    expect(t.events).toEqual(['host start', 'host stop'])
  })

  it('turns itself on at start when it was left on', async () => {
    const t = make({ stored: JSON.stringify({ computerId: 'c-1', enabled: true, phones: [] }) })
    await t.control.init()
    expect(t.live()).toHaveLength(1)
    expect(t.blockers.size).toBe(1)
  })

  it("says there is no Tailscale, and listens nowhere, with only a carrier's 100.64 address or none", async () => {
    for (const ifaces of [CARRIER, LAN, {}]) {
      const t = make({ ifaces })
      await t.control.init()
      expect((await t.control.setEnabled(true)).state).toEqual({ status: 'no-tailscale' })
      expect(t.servers).toHaveLength(0)
      // Still on, so the blocker is held and it keeps looking.
      expect(t.blockers.size).toBe(1)
    }
  })

  it('moves when the address changes and stops when it goes, then comes back', async () => {
    const t = make()
    await t.control.init()
    await t.control.setEnabled(true)
    t.setIfaces(TS('100.90.1.2'))
    await t.control.recheck()
    expect(t.servers[0].closedWith).toBe(RemoteClose.off)
    expect(t.live().map((s) => s.host)).toEqual(['100.90.1.2'])
    expect(t.control.info().state).toEqual({ status: 'on', host: '100.90.1.2', port: REMOTE_PORT })

    t.setIfaces(CARRIER)
    await t.control.recheck()
    expect(t.live()).toHaveLength(0)
    expect(t.control.info().state).toEqual({ status: 'no-tailscale' })

    t.setIfaces(TS('100.90.1.2'))
    await t.control.recheck()
    expect(t.live().map((s) => s.host)).toEqual(['100.90.1.2'])
    // An unchanged address is left alone.
    await t.control.recheck()
    expect(t.servers).toHaveLength(3)
  })

  it('checks the address on its own every few seconds', async () => {
    vi.useFakeTimers()
    const t = make()
    await t.control.init()
    await t.control.setEnabled(true)
    t.setIfaces(LAN)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(t.live()).toHaveLength(0)
    expect(t.infos.at(-1)?.state).toEqual({ status: 'no-tailscale' })
  })

  it('says when the port is in use', async () => {
    const t = make({ listenError: 'EADDRINUSE' })
    await t.control.init()
    expect((await t.control.setEnabled(true)).state).toEqual({ status: 'port-in-use', port: REMOTE_PORT })
  })

  it('says why it could not listen, whatever the reason (review 15)', async () => {
    const t = make({ listenError: 'EACCES', listenMessage: 'listen EACCES: permission denied 100.101.102.103:47615' })
    await t.control.init()
    expect((await t.control.setEnabled(true)).state).toEqual({ status: 'failed', host: '100.101.102.103', port: REMOTE_PORT, reason: 'permission denied 100.101.102.103:47615 (EACCES)' })
    expect(() => t.control.pairingCode()).toThrow(/isn't listening/)
  })

  it('lets only Tailscale addresses connect, and 127.0.0.1 only on the development switch (review 10)', async () => {
    const env = { OPM_REMOTE: '1', OPM_REMOTE_HOST: '127.0.0.1' }
    const packaged = make({ env })
    await packaged.control.init()
    await packaged.control.setEnabled(true)
    const allowed = packaged.live()[0].deps.peerAllowed
    for (const a of ['100.64.0.1', '100.127.255.254', '::ffff:100.101.1.1', 'fd7a:115c:a1e0::1']) expect(allowed(a), a).toBe(true)
    for (const a of ['127.0.0.1', '::1', '192.168.1.5', '10.0.0.2', '100.63.0.1', '100.128.0.1', '8.8.8.8', 'fe80::1', '']) expect(allowed(a), a).toBe(false)
    const dev = make({ env, isPackaged: false })
    await dev.control.init()
    expect(dev.live()[0].deps.peerAllowed('127.0.0.1')).toBe(true)
    expect(dev.live()[0].deps.peerAllowed('192.168.1.5')).toBe(false)
  })

  it('off stops the work in progress before it closes the connections (review 6)', async () => {
    const t = make()
    await t.control.init()
    await t.control.setEnabled(true)
    const s = t.live()[0]
    s.close = async (code) => void (t.events.push('server closed'), (s.closedWith = code))
    await t.control.setEnabled(false)
    expect(t.events).toEqual(['host start', 'host stop', 'server closed'])
  })

  it('Remove holds when it cannot be saved, and the window is told (review 8)', async () => {
    const t = make()
    await t.control.init()
    await t.control.setEnabled(true)
    const { phone, token } = await t.store.addPhone('iPhone')
    t.writes.error = new Error('ENOSPC: no space left on device, write')
    await t.control.removePhone(phone.id)
    expect(t.events).toContain(`host removed ${phone.id}`)
    expect(t.store.findByToken(token)).toBeUndefined()
    expect(t.infos.at(-1)).toMatchObject({ phones: [], unsaved: 'no space left on device (ENOSPC)' })
    t.writes.error = undefined
    await t.control.shutdown()
    expect(t.infos.at(-1)?.unsaved).toBeUndefined()
    expect(JSON.parse(t.files.get('/r.json')!).phones).toEqual([])
  })

  it('ignores the development switches in a packaged app', async () => {
    const env = { OPM_REMOTE: '1', OPM_REMOTE_ALLOW: '1', OPM_REMOTE_HOST: '127.0.0.1', OPM_REMOTE_PORT: '1234', OPM_REMOTE_CODE_FILE: '/x' }
    const packaged = make({ env, ifaces: LAN })
    await packaged.control.init()
    expect(packaged.servers).toHaveLength(0)
    await packaged.control.setEnabled(true)
    expect(packaged.control.info().state).toEqual({ status: 'no-tailscale' })
    expect(packaged.codeFiles).toEqual([])

    const dev = make({ env, ifaces: LAN, isPackaged: false })
    await dev.control.init()
    expect(dev.live().map((s) => [s.host, s.port])).toEqual([['127.0.0.1', 1234]])
    expect(dev.codeFiles).toHaveLength(1)
    expect(await dev.live()[0].deps.askAllow('Phone', new AbortController().signal)).toBe(true)
  })

  it('makes a pairing code for this address that the server takes once', async () => {
    const t = make()
    await t.control.init()
    await t.control.setEnabled(true)
    const { qr, expiresAt } = t.control.pairingCode()
    const code = JSON.parse(qr) as PairingCode
    expect(code).toMatchObject({ v: 1, host: '100.101.102.103', port: REMOTE_PORT, name: 'Studio' })
    expect(expiresAt).toBeGreaterThan(Date.now())
    expect(t.live()[0].deps.codes.take(code.code)).toBe(true)
    expect(t.live()[0].deps.codes.take(code.code)).toBe(false)
  })

  it('asks at the computer before a phone pairs: Allow, Don’t allow, no answer, and the phone giving up', async () => {
    vi.useFakeTimers()
    const t = make()
    await t.control.init()
    await t.control.setEnabled(true)
    const ask = t.live()[0].deps.askAllow
    const allowed = ask('Owner’s iPhone', new AbortController().signal)
    expect(t.pairRequests.at(-1)).toEqual({ id: 'p-1', phone: 'Owner’s iPhone' })
    t.control.answerPair('p-1', true)
    expect(await allowed).toBe(true)
    expect(t.pairEnded).toEqual(['p-1'])

    const denied = ask('x', new AbortController().signal)
    t.control.answerPair('p-2', false)
    expect(await denied).toBe(false)
    // A second answer to the same request changes nothing.
    t.control.answerPair('p-2', true)

    const unanswered = ask('x', new AbortController().signal)
    await vi.advanceTimersByTimeAsync(ALLOW_MS)
    expect(await unanswered).toBe(false)

    const ac = new AbortController()
    const gaveUp = ask('x', ac.signal)
    ac.abort()
    expect(await gaveUp).toBe(false)
    expect(t.pairEnded).toEqual(['p-1', 'p-2', 'p-3', 'p-4'])

    const pending = ask('x', new AbortController().signal)
    await t.control.setEnabled(false)
    expect(await pending).toBe(false)
    expect(() => t.control.answerPair(1 as unknown as string, true)).toThrow()
  })

  it('Remove closes that phone’s connections at once and forgets it', async () => {
    const t = make()
    await t.control.init()
    await t.control.setEnabled(true)
    const { phone, token } = await t.store.addPhone('iPhone')
    await t.control.removePhone(phone.id)
    expect(t.live()[0].dropped).toEqual([{ phone: phone.id, code: RemoteClose.removed }])
    expect(t.store.findByToken(token)).toBeUndefined()
    expect(t.control.info().phones).toEqual([])
  })

  it('quit closes every connection, stops listening, releases the blocker and will not turn on again', async () => {
    const t = make()
    await t.control.init()
    await t.control.setEnabled(true)
    const server = t.live()[0]
    await t.control.shutdown()
    expect(server.closedWith).toBe(RemoteClose.off)
    expect(t.blockers.size).toBe(0)
    expect(t.control.busy()).toBe(false)
    await t.control.setEnabled(true)
    expect(t.live()).toHaveLength(0)
    expect(t.blockers.size).toBe(0)
  })

  it('refuses a setting that is not true or false', async () => {
    const t = make()
    await t.control.init()
    await expect(t.control.setEnabled('yes' as unknown as boolean)).rejects.toThrow()
    expect(t.servers).toHaveLength(0)
  })
})

