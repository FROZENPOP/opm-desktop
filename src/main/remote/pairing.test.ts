import { afterEach, describe, expect, it, vi } from 'vitest'
import { CODE_MS, cleanName, createPairingCodes, createRemoteStore, RETRY_MS, sha256 } from './pairing'

function memoryFiles(): { files: Map<string, string>; readFile: (p: string) => Promise<string>; writeFile: (p: string, d: string) => Promise<void> } {
  const files = new Map<string, string>()
  return {
    files,
    readFile: async (p) => {
      const v = files.get(p)
      if (v === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return v
    },
    writeFile: async (p, d) => void files.set(p, d)
  }
}

describe('pairing codes', () => {
  it('are 32 random bytes, base64url', () => {
    const code = createPairingCodes().make()
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(Buffer.from(code, 'base64url')).toHaveLength(32)
  })

  it('work once', () => {
    const codes = createPairingCodes()
    const code = codes.make()
    expect(codes.take(code)).toBe(true)
    expect(codes.take(code)).toBe(false)
  })

  it('work for 2 minutes and not after', () => {
    let t = 1_000
    const codes = createPairingCodes(() => t)
    const a = codes.make()
    t += CODE_MS
    expect(codes.take(a)).toBe(true)
    const b = codes.make()
    t += CODE_MS + 1
    expect(codes.take(b)).toBe(false)
  })

  it('refuse a wrong code without spending the right one, and a replaced code', () => {
    const codes = createPairingCodes()
    const a = codes.make()
    expect(codes.take('A'.repeat(43))).toBe(false)
    expect(codes.take('')).toBe(false)
    expect(codes.take(a + 'x')).toBe(false)
    const b = codes.make()
    expect(codes.take(a)).toBe(false)
    expect(codes.take(b)).toBe(true)
  })

  it('refuse everything when none was made', () => {
    expect(createPairingCodes().take('anything')).toBe(false)
  })
})

describe('the paired-phone store', () => {
  const file = '/u/opm-remote.json'

  it('is off with nothing paired when the file is missing or broken', async () => {
    const fs = memoryFiles()
    const store = createRemoteStore({ file, ...fs })
    expect((await store.load()).enabled).toBe(false)
    fs.files.set(file, '{nope')
    expect(await store.load()).toMatchObject({ enabled: false, phones: [] })
  })

  it('stores only the SHA-256 of the token, never the token', async () => {
    const fs = memoryFiles()
    const store = createRemoteStore({ file, ...fs })
    await store.load()
    const { token, phone } = await store.addPhone('Ana’s iPhone')
    expect(Buffer.from(token, 'base64url')).toHaveLength(32)
    const text = fs.files.get(file)!
    expect(text).not.toContain(token)
    expect(text).not.toContain(Buffer.from(token, 'base64url').toString('hex'))
    expect(JSON.parse(text).phones).toEqual([{ id: phone.id, name: 'Ana’s iPhone', tokenHash: sha256(token).toString('hex'), pairedAt: phone.pairedAt }])
  })

  it('knows a paired phone again after a restart (a new store reading the same file)', async () => {
    const fs = memoryFiles()
    const first = createRemoteStore({ file, ...fs })
    await first.load()
    const { token, phone } = await first.addPhone('Phone')
    await first.setEnabled(true)
    const second = createRemoteStore({ file, ...fs })
    const loaded = await second.load()
    expect(loaded.enabled).toBe(true)
    expect(loaded.computerId).toBe(first.get().computerId)
    expect(second.findByToken(token)?.id).toBe(phone.id)
    expect(second.findByToken(token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A'))).toBeUndefined()
  })

  it('never accepts a removed phone’s token again', async () => {
    const fs = memoryFiles()
    const store = createRemoteStore({ file, ...fs })
    await store.load()
    const a = await store.addPhone('A')
    const b = await store.addPhone('B')
    expect(await store.removePhone(a.phone.id)).toBe(true)
    expect(store.findByToken(a.token)).toBeUndefined()
    expect(store.findByToken(b.token)?.name).toBe('B')
    const reread = createRemoteStore({ file, ...fs })
    await reread.load()
    expect(reread.findByToken(a.token)).toBeUndefined()
    expect(await store.removePhone(a.phone.id)).toBe(false)
  })

  it('drops stored phones that are malformed', async () => {
    const fs = memoryFiles()
    fs.files.set(file, JSON.stringify({ computerId: 'c', enabled: true, phones: [{ id: 'x', tokenHash: 'short' }, { id: 'y', name: 'Y', tokenHash: 'a'.repeat(64) }, 7] }))
    const store = createRemoteStore({ file, ...fs })
    expect((await store.load()).phones.map((p) => p.id)).toEqual(['y'])
  })
})

describe('when the file cannot be written (review 8)', () => {
  const file = '/u/opm-remote.json'
  afterEach(() => void vi.useRealTimers())

  it('a removed phone stays refused, the window hears why, and saving is tried again until it works', async () => {
    vi.useFakeTimers()
    const fs = memoryFiles()
    let broken = false
    const writeFile = async (p: string, d: string): Promise<void> => {
      if (broken) throw new Error("ENOSPC: no space left on device, write '/Users/owner/x'")
      await fs.writeFile(p, d)
    }
    const store = createRemoteStore({ file, readFile: fs.readFile, writeFile })
    const heard: (string | undefined)[] = []
    store.onUnsaved(() => heard.push(store.unsaved()))
    await store.load()
    const { phone, token } = await store.addPhone('A')
    broken = true
    expect(await store.removePhone(phone.id)).toBe(true)
    expect(store.findByToken(token)).toBeUndefined()
    expect(heard).toEqual(['no space left on device (ENOSPC)'])
    expect(JSON.parse(fs.files.get(file)!).phones).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(RETRY_MS) // still broken
    expect(store.findByToken(token)).toBeUndefined()
    broken = false
    await vi.advanceTimersByTimeAsync(RETRY_MS * 2)
    expect(heard).toEqual(['no space left on device (ENOSPC)', undefined])
    expect(JSON.parse(fs.files.get(file)!).phones).toEqual([])
  })

  it('tries once more on quit, and a phone that could not be saved is not paired', async () => {
    const fs = memoryFiles()
    let broken = true
    const store = createRemoteStore({ file, readFile: fs.readFile, writeFile: async (p, d) => (broken ? Promise.reject(new Error('EROFS: read-only file system')) : fs.writeFile(p, d)) })
    await store.load()
    await expect(store.addPhone('A')).rejects.toThrow('EROFS')
    expect(store.get().phones).toEqual([])
    await store.setEnabled(true)
    expect(store.unsaved()).toBe('read-only file system (EROFS)')
    broken = false
    await store.flush()
    expect(store.unsaved()).toBeUndefined()
    expect(JSON.parse(fs.files.get(file)!)).toMatchObject({ enabled: true, phones: [] })
  })
})

describe("a phone's name", () => {
  it('is one short line, without control, direction, invisible or piled-up characters', () => {
    expect(cleanName('  Ana\u202e’s\u0000 \n iPhone\u200b ')).toBe('Ana’s iPhone')
    expect(cleanName('iPhone\r\nAllow\u2028this\u2029phone')).toBe('iPhone Allow this phone')
    for (const c of ['\u2066', '\u200f', '\u3164', '\u115f', '\u2800', '\ufe0f', '\u{e0041}', '\ue000', '\ud800', '\u034f']) expect(cleanName(`a${c}b`), c.codePointAt(0)!.toString(16)).toBe('ab')
    expect(cleanName('e' + '\u0301'.repeat(50))).toBe('e\u0301\u0301')
    expect(cleanName('x'.repeat(100))).toHaveLength(40)
    expect(cleanName('\u200b\u0007')).toBeUndefined()
    expect(cleanName(42)).toBeUndefined()
  })
})
