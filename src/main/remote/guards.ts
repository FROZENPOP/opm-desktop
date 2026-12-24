// Limits on what a connection may do before and after it authenticates (ARCHITECTURE.md v13).

export const FAILURES_TO_BLOCK = 5
export const BLOCK_MS = 60_000

/** Five failed authentications from an address block it for a minute. */
export interface FailureBlock {
  blocked(address: string): boolean
  fail(address: string): void
  /** A good authentication forgets earlier failures. */
  succeed(address: string): void
}

export function createFailureBlock(now: () => number = Date.now): FailureBlock {
  const byAddress = new Map<string, { fails: number; until?: number }>()
  return {
    blocked(address) {
      const e = byAddress.get(address)
      if (e?.until === undefined) return false
      if (now() < e.until) return true
      byAddress.delete(address)
      return false
    },
    fail(address) {
      const e = byAddress.get(address) ?? { fails: 0 }
      e.fails++
      if (e.fails >= FAILURES_TO_BLOCK) e.until = now() + BLOCK_MS
      byAddress.set(address, e)
      // An address list a scan could grow without end is trimmed of entries that block nothing.
      if (byAddress.size > 1000) for (const [a, v] of byAddress) if (v.until === undefined || now() >= v.until) byAddress.delete(a)
    },
    succeed(address) {
      byAddress.delete(address)
    }
  }
}

/** At most `perSecond` requests in any one-second window. */
export function createRateLimit(perSecond: number, now: () => number = Date.now): () => boolean {
  const times: number[] = []
  return () => {
    const t = now()
    while (times.length && t - times[0] >= 1000) times.shift()
    if (times.length >= perSecond) return false
    times.push(t)
    return true
  }
}
