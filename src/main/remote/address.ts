// Where remote control listens (ARCHITECTURE.md v13, Connection and pairing): only this computer's Tailscale IPv4
// address, never 0.0.0.0 and never another interface.
import type { NetworkInterfaceInfo } from 'node:os'

export type Interfaces = NodeJS.Dict<NetworkInterfaceInfo[]>

/** Where to listen, or why nothing can. */
export type ListenAddress = { ok: true; host: string } | { ok: false; reason: 'no-tailscale' }

function ipv4Bytes(address: string): number[] | undefined {
  const parts = address.split('.')
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p))) return undefined
  const bytes = parts.map(Number)
  return bytes.every((b) => b <= 255) ? bytes : undefined
}

/** 100.64.0.0/10: Tailscale's range, and also the carrier-grade NAT range a mobile carrier can hand out. */
export function isCgnat(address: string): boolean {
  const b = ipv4Bytes(address)
  return b !== undefined && b[0] === 100 && (b[1] & 0xc0) === 64
}

/** The eight 16-bit groups of an IPv6 address (zone id dropped), or undefined. */
function ipv6Groups(address: string): number[] | undefined {
  const bare = address.split('%')[0].toLowerCase()
  if (!/^[0-9a-f:.]+$/.test(bare)) return undefined
  const halves = bare.split('::')
  if (halves.length > 2) return undefined
  const parse = (s: string): number[] | undefined => {
    if (!s) return []
    const out: number[] = []
    for (const g of s.split(':')) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return undefined
      out.push(parseInt(g, 16))
    }
    return out
  }
  const head = parse(halves[0])
  const tail = halves.length === 2 ? parse(halves[1]) : []
  if (!head || !tail) return undefined
  if (halves.length === 1) return head.length === 8 ? head : undefined
  const fill = 8 - head.length - tail.length
  return fill >= 1 ? [...head, ...Array<number>(fill).fill(0), ...tail] : undefined
}

/** fd7a:115c:a1e0::/48, the IPv6 range only Tailscale uses. */
export function isTailscaleV6(address: string): boolean {
  const g = ipv6Groups(address)
  return g !== undefined && g[0] === 0xfd7a && g[1] === 0x115c && g[2] === 0xa1e0
}

/**
 * The 100.64.0.0/10 address of an interface that also has an address in fd7a:115c:a1e0::/48. A carrier's 100.64
 * address alone is not Tailscale. With more than one such interface, the first by name, so the choice is stable.
 */
export function tailscaleAddress(interfaces: Interfaces): ListenAddress {
  for (const name of Object.keys(interfaces).sort()) {
    const list = interfaces[name] ?? []
    const v4 = list.find((a) => a.family === 'IPv4' && !a.internal && isCgnat(a.address))
    const v6 = list.some((a) => a.family === 'IPv6' && !a.internal && isTailscaleV6(a.address))
    if (v4 && v6) return { ok: true, host: v4.address }
  }
  return { ok: false, reason: 'no-tailscale' }
}

/**
 * The address to listen on. An unpackaged build (development and tests) takes OPM_REMOTE_HOST when it is exactly
 * 127.0.0.1; a packaged build ignores it, so nothing outside the app can move the server off the Tailscale address.
 */
export function listenAddress(env: NodeJS.ProcessEnv, isPackaged: boolean, interfaces: Interfaces): ListenAddress {
  if (!isPackaged && env.OPM_REMOTE_HOST === '127.0.0.1') return { ok: true, host: '127.0.0.1' }
  return tailscaleAddress(interfaces)
}

/**
 * Whether a peer may connect to the server listening on `host`. Tailscale gives every device an address in its own
 * ranges, so anything else reached the port another way. Only the development switch listens on 127.0.0.1.
 */
export function peerAllowed(peer: string, host: string): boolean {
  const address = peer.replace(/^::ffff:/i, '')
  if (host === '127.0.0.1') return address === '127.0.0.1'
  return isCgnat(address) || isTailscaleV6(address)
}
