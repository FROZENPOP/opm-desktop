// The list of archived sessions: what survives a restart, what two changes at once leave, and that a list that can't be
// read is never replaced by an empty one.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createArchive, type Archive, type ArchiveDeps } from './archive'
import { fileKey } from './file-key'

let dir: string
let file: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'opm-archive-'))
  file = join(dir, 'opm-archive.json')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))
const make = (over: Partial<ArchiveDeps> = {}): Archive => createArchive({ file: () => file, ...over })
const at = (name: string): string => join(dir, 'sessions', name)
const on = (name: string): { file: string; archived: boolean } => ({ file: at(name), archived: true })
const off = (name: string): { file: string; archived: boolean } => ({ file: at(name), archived: false })

it('keeps the marks across a restart, and leaves no half-written file', async () => {
  expect(await make().change([on('a.jsonl')])).toBe(true)
  expect(await make().change([on('b.jsonl')])).toBe(true)
  expect(await make().has(at('a.jsonl'))).toBe(true)
  expect([...(await make().all()).values()]).toEqual([at('a.jsonl'), at('b.jsonl')])
  expect(readdirSync(dir)).toEqual(['opm-archive.json'])
})

it('says whether something changed, and writes only then', async () => {
  const a = make()
  expect(await a.change([off('a.jsonl')])).toBe(false)
  expect(existsSync(file)).toBe(false)
  expect([await a.change([on('a.jsonl')]), await a.change([on('a.jsonl')]), await a.change([off('a.jsonl')]), await a.has(at('a.jsonl'))]).toEqual([true, false, true, false])
})

it('compares paths as fileKey does on each system', async () => {
  for (const platform of ['win32', 'darwin'] as const) {
    const deps = { platform, root: platform === 'win32' ? 'C:\\Sessions' : '/sessions', realpath: (p: string) => p }
    let text = ''
    const a = make({ keyOf: (f) => fileKey(f, deps), readFile: async () => text || '{"files":[]}', writeFile: async (_p, d) => void (text = d) })
    const [one, other] = platform === 'win32' ? ['C:\\Sessions\\p\\A.jsonl', 'c:/sessions/P/a.jsonl'] : ['/sessions/p/A.jsonl', '/Sessions/P/a.jsonl']
    await a.change([{ file: one, archived: true }])
    expect(await a.has(other)).toBe(true)
    expect(await a.change([{ file: other, archived: false }])).toBe(true)
    expect(await a.has(one)).toBe(false)
  }
})

it('changes at the same time lose none', async () => {
  const slow = make({ writeFile: async (p, d) => (await new Promise((r) => setTimeout(r, Math.random() * 5)), writeFileSync(p, d)) })
  const names = Array.from({ length: 20 }, (_, i) => `${i}.jsonl`)
  await Promise.all(names.map((n) => slow.change([on(n)])))
  await Promise.all(names.slice(0, 10).map((n, i) => (i % 2 ? slow.change([off(n)]) : slow.change([on(n)]))))
  const kept = names.filter((_, i) => i >= 10 || i % 2 === 0).map(at)
  expect([...(await make().all()).values()].sort()).toEqual(kept.sort())
})

it.each([
  ['cut short', '{"files":["/a.js'],
  ['another shape', '{"files":"no"}'],
  ['a list with something else in it', '{"files":["/a.jsonl",1]}'],
  ['empty', ''],
  ['null', 'null']
])('a damaged list (%s) shows nothing as archived, and is not overwritten', async (_what, text) => {
  writeFileSync(file, text)
  const a = make()
  expect((await a.all()).size).toBe(0)
  await expect(a.change([on('a.jsonl')])).rejects.toThrow('is damaged, so nothing in it was changed')
  expect(readFileSync(file, 'utf8')).toBe(text)
  // Put right by hand: it works again without a restart.
  writeFileSync(file, JSON.stringify({ files: [at('b.jsonl')] }))
  expect(await a.change([on('a.jsonl')])).toBe(true)
  expect([...(await make().all()).values()]).toEqual([at('b.jsonl'), at('a.jsonl')])
})

it('a list that cannot be read is not overwritten either, and says why', async () => {
  const written: string[] = []
  const a = make({ readFile: () => Promise.reject(Object.assign(new Error('no'), { code: 'EACCES' })), writeFile: async (_p, d) => void written.push(d) })
  expect((await a.all()).size).toBe(0)
  await expect(a.change([on('a.jsonl')])).rejects.toThrow("couldn't be read (EACCES)")
  expect(written).toEqual([])
})

it('a change that cannot be saved did not happen', async () => {
  let full = false
  const a = make({ writeFile: async (p, d) => (full ? Promise.reject(Object.assign(new Error('no'), { code: 'ENOSPC' })) : writeFileSync(p, d)) })
  await a.change([on('a.jsonl')])
  full = true
  await expect(a.change([on('b.jsonl')])).rejects.toThrow("couldn't be saved (ENOSPC)")
  await expect(a.change([off('a.jsonl')])).rejects.toThrow('ENOSPC')
  expect([await a.has(at('a.jsonl')), await a.has(at('b.jsonl'))]).toEqual([true, false])
  full = false
  expect(await a.change([on('b.jsonl')])).toBe(true)
})
