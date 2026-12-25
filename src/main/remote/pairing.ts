// Pairing codes and paired phones (ARCHITECTURE.md v13, Connection and pairing). Main keeps only each token's SHA-256,
// the phone's name and when it last connected, in <userData>/opm-remote.json.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { reasonOf } from './errors'

export const CODE_MS = 2 * 60_000
const NAME_MAX = 40
/** How soon a failed save is tried again; twice as long each time, up to a minute. */
export const RETRY_MS = 5000

export const b64url = (b: Buffer): string => b.toString('base64url')
export const sha256 = (s: string): Buffer => createHash('sha256').update(s, 'utf8').digest()

/** Constant-time: both sides are hashed first, so neither length nor content leaks through timing. */
export function sameSecret(given: string, expectedHash: Buffer): boolean {
  return timingSafeEqual(sha256(given), expectedHash)
}

/**
 * A phone's name as the person at the computer sees it, in the Allow dialog too: one line of at most 40 characters,
 * without control, direction, invisible or unassigned ones, or marks piled up over the lines around it.
 */
export function cleanName(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const visible = v
    .replace(/[\t\n\v\f\r\u0085\u2028\u2029]/g, ' ')
    .replace(/[\p{C}\p{Default_Ignorable_Code_Point}\u2800]/gu, '')
    .replace(/(\p{M}{2})\p{M}+/gu, '$1')
  return [...visible.replace(/\s+/g, ' ').trim()].slice(0, NAME_MAX).join('').trim() || undefined
}

export interface PairingCodes {
  /** A new code (base64url of 32 random bytes), replacing any earlier one. Valid once and for 2 minutes. */
  make(): string
  /** True once for the current code, within 2 minutes of making it; a wrong guess doesn't spend it. */
  take(code: string): boolean
  clear(): void
}

export function createPairingCodes(now: () => number = Date.now, random: (n: number) => Buffer = randomBytes): PairingCodes {
  let current: { hash: Buffer; expires: number } | undefined
  return {
    make() {
      const code = b64url(random(32))
      current = { hash: sha256(code), expires: now() + CODE_MS }
      return code
    },
    take(code) {
      const c = current
      if (!c || now() > c.expires) {
        current = undefined
        return false
      }
      if (!sameSecret(code, c.hash)) return false
      current = undefined
      return true
    },
    clear() {
      current = undefined
    }
  }
}

export interface PairedPhone {
  id: string
  name: string
  /** SHA-256 of the token, hex. */
  tokenHash: string
  pairedAt: number
  lastConnected?: number
}

export interface RemoteFile {
  /** Random, made once per install. */
  computerId: string
  /** Remote control stays on across restarts once turned on. */
  enabled: boolean
  phones: PairedPhone[]
}

export interface RemoteStoreDeps {
  /** <userData>/opm-remote.json */
  file: string
  readFile(path: string): Promise<string>
  /** Should replace the file atomically. */
  writeFile(path: string, data: string): Promise<void>
  now?: () => number
  random?: (n: number) => Buffer
}

export interface RemoteStore {
  load(): Promise<RemoteFile>
  get(): RemoteFile
  setEnabled(on: boolean): Promise<void>
  /** Stores a new phone and returns its token, which exists nowhere else on this computer afterwards. */
  addPhone(name: string): Promise<{ phone: PairedPhone; token: string }>
  /** The phone this token belongs to. Every stored hash is compared, in constant time each. */
  findByToken(token: string): PairedPhone | undefined
  /** Forgets the phone at once, whether or not the file can be written. */
  removePhone(id: string): Promise<boolean>
  touch(id: string): Promise<void>
  /** Why the file doesn't hold the latest state, while it doesn't. Saving is tried again until it does. */
  unsaved(): string | undefined
  onUnsaved(cb: () => void): void
  /** One last try, on quit. */
  flush(): Promise<void>
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function parsePhones(v: unknown): PairedPhone[] {
  if (!Array.isArray(v)) return []
  return v.flatMap((p): PairedPhone[] => {
    if (!isObj(p) || typeof p.id !== 'string' || typeof p.tokenHash !== 'string' || !/^[0-9a-f]{64}$/.test(p.tokenHash)) return []
    const name = cleanName(p.name) ?? 'iPhone'
    const pairedAt = typeof p.pairedAt === 'number' ? p.pairedAt : 0
    const lastConnected = typeof p.lastConnected === 'number' ? p.lastConnected : undefined
    return [{ id: p.id, name, tokenHash: p.tokenHash, pairedAt, lastConnected }]
  })
}

export function createRemoteStore(deps: RemoteStoreDeps): RemoteStore {
  const now = deps.now ?? Date.now
  const random = deps.random ?? randomBytes
  let data: RemoteFile = { computerId: b64url(random(16)), enabled: false, phones: [] }
  let problem: string | undefined
  let heard = (): void => {}
  let retry: NodeJS.Timeout | undefined
  let wait = RETRY_MS
  const told = (now: string | undefined): void => {
    if (problem === now) return
    problem = now
    heard()
  }
  // Writes go one after another, each with the state of that moment, so an older state never lands last.
  let writing = Promise.resolve()
  const write = (): Promise<void> => {
    const next = writing.then(() => deps.writeFile(deps.file, JSON.stringify(data, null, 2)))
    writing = next.catch(() => {})
    return next
  }
  /** Saves; a failure is reported through `unsaved` and tried again, since what changed already holds in this run. */
  const save = async (): Promise<void> => {
    clearTimeout(retry)
    retry = undefined
    try {
      await write()
      wait = RETRY_MS
      told(undefined)
    } catch (e) {
      clearTimeout(retry)
      retry = setTimeout(() => void save(), wait)
      retry.unref?.()
      wait = Math.min(wait * 2, 60_000)
      told(reasonOf(e))
    }
  }
  return {
    async load() {
      let text: string | undefined
      try {
        text = await deps.readFile(deps.file)
      } catch {
        text = undefined // missing or unreadable: off, nothing paired
      }
      let v: unknown
      try {
        v = text === undefined ? undefined : JSON.parse(text)
      } catch {
        v = undefined
      }
      if (isObj(v)) {
        data = {
          computerId: typeof v.computerId === 'string' && v.computerId ? v.computerId : data.computerId,
          enabled: v.enabled === true,
          phones: parsePhones(v.phones)
        }
      }
      return data
    },
    get: () => data,
    async setEnabled(on) {
      data = { ...data, enabled: on }
      await save()
    },
    async addPhone(name) {
      const token = b64url(random(32))
      const phone: PairedPhone = {
        id: b64url(random(9)),
        name: cleanName(name) ?? 'iPhone',
        tokenHash: sha256(token).toString('hex'),
        pairedAt: now()
      }
      data = { ...data, phones: [...data.phones, phone] }
      try {
        await write()
      } catch (e) {
        // Not paired: a phone that was let in but is forgotten at the next start would look like a fault of its own.
        data = { ...data, phones: data.phones.filter((p) => p.id !== phone.id) }
        throw e
      }
      return { phone, token }
    },
    findByToken(token) {
      let hit: PairedPhone | undefined
      for (const p of data.phones) if (sameSecret(token, Buffer.from(p.tokenHash, 'hex')) && !hit) hit = p
      return hit
    },
    async removePhone(id) {
      const before = data.phones.length
      data = { ...data, phones: data.phones.filter((p) => p.id !== id) }
      if (data.phones.length === before) return false
      await save()
      return true
    },
    async touch(id) {
      data = { ...data, phones: data.phones.map((p) => (p.id === id ? { ...p, lastConnected: now() } : p)) }
      await save()
    },
    unsaved: () => problem,
    onUnsaved: (cb) => void (heard = cb),
    async flush() {
      if (problem === undefined) return
      await save()
      clearTimeout(retry)
    }
  }
}
