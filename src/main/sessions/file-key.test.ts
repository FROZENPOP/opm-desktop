// The same session file under every spelling the app can meet, on the platform the test runs on (Windows CI included),
// and never a look at the disk outside the app's own sessions folder.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { fileKey, type FileKeyDeps } from './file-key'

const base = mkdtempSync(join(tmpdir(), 'opm-key-'))
afterAll(() => rmSync(base, { recursive: true, force: true }))
mkdirSync(join(base, 'Real', '--proj--'), { recursive: true })
symlinkSync(join(base, 'Real'), join(base, 'Sessions'), 'junction')
const root = join(base, 'Sessions') // a link, as when the owner keeps Pi's folder elsewhere
const NAME = '2026-01-01_Ab12.jsonl'
const FILE = join(root, '--proj--', NAME) // never written: a new session's file isn't there yet either
const key = (file: string): string => fileKey(file, { root })

describe('one key per session file', () => {
  const same: Record<string, string> = {
    'the real path, as a moved session has it': join(realpathSync.native(root), '--proj--', NAME),
    'dots in it': `${root}/x/../--proj--/${NAME}`,
    relative: relative(process.cwd(), FILE)
  }
  if (process.platform === 'win32') {
    same['forward slashes'] = FILE.replaceAll('\\', '/')
    same['a lower-case drive and path'] = FILE.toLowerCase()
    same['an upper-case drive and path'] = FILE.toUpperCase()
    same['another drive case and forward slashes'] = (FILE[0].toLowerCase() + FILE.slice(1)).replaceAll('\\', '/')
  }
  if (process.platform === 'darwin') same['another letter case'] = join(base, 'SESSIONS', '--PROJ--', '2026-01-01_aB12.jsonl')
  for (const [name, path] of Object.entries(same)) it(name, () => expect(key(path)).toBe(key(FILE)))

  it('tells other files apart, and folds case only where the system does', () => {
    expect(key(join(root, '--proj--', '2026-01-01_Ab13.jsonl'))).not.toBe(key(FILE))
    expect(key(join(root, '--other--', NAME))).not.toBe(key(FILE))
    const on = (platform: NodeJS.Platform, file: string, r: string): string => fileKey(file, { platform, root: r, realpath: (p) => p })
    expect(on('linux', '/s/Ab.jsonl', '/s')).toBe('/s/Ab.jsonl')
    expect(on('darwin', '/S/Ab.jsonl', '/s')).toBe('/s/ab.jsonl')
    expect(on('win32', 'C:/S/Ab.jsonl', 'c:\\s')).toBe('c:\\s\\ab.jsonl')
  })

  it('a sessions folder made after the first look still matches', () => {
    const late = join(root, 'late')
    fileKey(join(late, NAME), { root: late })
    mkdirSync(join(base, 'Real', 'late'))
    expect(fileKey(join(realpathSync.native(root), 'late', NAME), { root: late })).toBe(fileKey(join(late, NAME), { root: late }))
  })
})

describe('what it looks at on disk', () => {
  for (const [platform, r, local, shares] of [
    ['win32', 'C:\\s1', 'C:\\elsewhere\\link\\a.jsonl', ['\\\\host\\share\\a.jsonl', '//host/share/a.jsonl', '\\\\?\\UNC\\host\\share\\a.jsonl', '\\/host/share/a.jsonl']],
    ['darwin', '/s1', '/Volumes/share/a.jsonl', ['//host/share/a.jsonl', '\\\\host\\share\\a.jsonl']]
  ] as const)
    it(`${platform}: a share comes back as given, untouched; any other path only ever has the sessions folder resolved`, () => {
      const touched: string[] = []
      const deps: FileKeyDeps = { platform, root: r, realpath: (p) => (touched.push(p), p) }
      for (const s of shares) expect(fileKey(s, deps)).toBe(s)
      expect(touched).toEqual([])
      fileKey(local, deps)
      expect(touched).toEqual([r])
      // The sessions folder on a share is not resolved either.
      const onShare = shares[0].replace(/.a\.jsonl$/, '')
      fileKey(shares[0], { ...deps, root: onShare })
      fileKey(local, { ...deps, root: onShare })
      expect(touched).toEqual([r])
    })
})
