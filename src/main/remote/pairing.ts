// Pairing codes and paired phones (ARCHITECTURE.md v13, Connection and pairing). Main keeps only each token's SHA-256,
// the phone's name and when it last connected, in <userData>/opm-remote.json.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

export const CODE_MS = 2 * 60_000
const NAME_MAX = 64

export const b64url = (b: Buffer): string => b.toString('base64url')
export const sha256 = (s: string): Buffer => createHash('sha256').update(s, 'utf8').digest()

/** Constant-time: both sides are hashed first, so neither length nor content leaks through timing. */
export function sameSecret(given: string, expectedHash: Buffer): boolean {
  return timingSafeEqual(sha256(given), expectedHash)
}

/** A phone's name as the person at the computer sees it: no control or format characters, at most 64 characters. */
export function cleanName(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const name = [...v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').replace(/\s+/g, ' ').trim()].slice(0, NAME_MAX).join('')
  return name || undefined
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
  removePhone(id: string): Promise<boolean>
  touch(id: string): Promise<void>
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
  // Writes go one after another, so a later state never loses to an earlier write that finished last.
  let writing = Promise.resolve()
  const save = (): Promise<void> => {
    const text = JSON.stringify(data, null, 2)
    const next = writing.then(() => deps.writeFile(deps.file, text))
    writing = next.catch(() => {})
    return next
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
      await save()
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
    }
  }
}
