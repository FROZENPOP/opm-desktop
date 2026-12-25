import type { NetworkInterfaceInfo } from 'node:os'
import { describe, expect, it } from 'vitest'
import { isCgnat, isTailscaleV6, listenAddress, tailscaleAddress, type Interfaces } from './address'

const v4 = (address: string, internal = false): NetworkInterfaceInfo => ({ address, family: 'IPv4', internal, netmask: '255.255.255.255', mac: '00:00:00:00:00:00', cidr: `${address}/32` })
const v6 = (address: string): NetworkInterfaceInfo => ({ address, family: 'IPv6', internal: false, netmask: 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', mac: '00:00:00:00:00:00', cidr: `${address}/128`, scopeid: 0 })

const lan: Interfaces = { lo0: [v4('127.0.0.1', true)], en0: [v4('192.168.1.20'), v6('fe80::1c2b:3a4d:5e6f:7081%en0')] }

describe('the Tailscale address rule', () => {
  it('knows 100.64.0.0/10 and fd7a:115c:a1e0::/48', () => {
    expect(['100.64.0.1', '100.100.100.100', '100.127.255.254'].every(isCgnat)).toBe(true)
    expect(['100.63.255.255', '100.128.0.1', '10.0.0.1', '100.64.0', '100.64.0.1.2', '100.064.0.300'].some(isCgnat)).toBe(false)
    expect(['fd7a:115c:a1e0::1', 'fd7a:115c:a1e0:ab12:4843:cd96:6258:b240', 'FD7A:115C:A1E0::5%utun4'].every(isTailscaleV6)).toBe(true)
    expect(['fd7a:115c:a1e1::1', 'fd7a:115c::1', 'fe80::1', '::1', 'fd7a:115c:a1e0:::1', 'not an address'].some(isTailscaleV6)).toBe(false)
  })

  it('listens on the 100.64 address of the interface that also has the Tailscale IPv6', () => {
    const ifaces: Interfaces = { ...lan, utun4: [v4('100.101.102.103'), v6('fd7a:115c:a1e0::6a01:6667')] }
    expect(tailscaleAddress(ifaces)).toEqual({ ok: true, host: '100.101.102.103' })
  })

  it("refuses a carrier's 100.64 address without the Tailscale IPv6, even beside Tailscale's IPv6 on another interface", () => {
    expect(tailscaleAddress({ ...lan, pdp_ip0: [v4('100.72.14.9'), v6('2607:fb90::1')] })).toEqual({ ok: false, reason: 'no-tailscale' })
    expect(tailscaleAddress({ pdp_ip0: [v4('100.72.14.9')], utun4: [v6('fd7a:115c:a1e0::1')] })).toEqual({ ok: false, reason: 'no-tailscale' })
  })

  it('says why when there is no Tailscale', () => {
    expect(tailscaleAddress(lan)).toEqual({ ok: false, reason: 'no-tailscale' })
    expect(tailscaleAddress({})).toEqual({ ok: false, reason: 'no-tailscale' })
  })

  it('takes OPM_REMOTE_HOST=127.0.0.1 only in an unpackaged build, and nothing else from it', () => {
    expect(listenAddress({ OPM_REMOTE_HOST: '127.0.0.1' }, false, lan)).toEqual({ ok: true, host: '127.0.0.1' })
    expect(listenAddress({ OPM_REMOTE_HOST: '127.0.0.1' }, true, lan)).toEqual({ ok: false, reason: 'no-tailscale' })
    expect(listenAddress({ OPM_REMOTE_HOST: '0.0.0.0' }, false, lan)).toEqual({ ok: false, reason: 'no-tailscale' })
    expect(listenAddress({ OPM_REMOTE_HOST: '192.168.1.20' }, false, lan)).toEqual({ ok: false, reason: 'no-tailscale' })
  })
})
