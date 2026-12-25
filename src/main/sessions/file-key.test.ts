// The same session file under every spelling the app can meet, on the platform the test runs on (Windows CI included).
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { fileKey } from './file-key'

const root = mkdtempSync(join(tmpdir(), 'opm-key-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const dir = join(root, 'Sessions', '--proj--')
mkdirSync(dir, { recursive: true })
symlinkSync(join(root, 'Sessions'), join(root, 'link'), 'junction')
const FILE = join(dir, '2026-01-01_Ab12.jsonl') // never written: a new session's file isn't there yet either

describe('one key per session file', () => {
  const same: Record<string, string> = {
    'the real path, as a moved session has it': join(realpathSync.native(dir), '2026-01-01_Ab12.jsonl'),
    'dots in it': `${join(root, 'Sessions')}/x/../--proj--/2026-01-01_Ab12.jsonl`,
    'relative': relative(process.cwd(), FILE),
    'through a link': join(root, 'link', '--proj--', '2026-01-01_Ab12.jsonl')
  }
  if (process.platform === 'win32') {
    same['forward slashes'] = FILE.replaceAll('\\', '/')
    same['a lower-case drive and path'] = FILE.toLowerCase()
    same['an upper-case drive and path'] = FILE.toUpperCase()
    same['another drive case and forward slashes'] = (FILE[0].toLowerCase() + FILE.slice(1)).replaceAll('\\', '/')
  }
  if (process.platform === 'darwin') same['another letter case'] = join(root, 'SESSIONS', '--PROJ--', '2026-01-01_aB12.jsonl')
  for (const [name, path] of Object.entries(same)) it(name, () => expect(fileKey(path)).toBe(fileKey(FILE)))

  it('tells other files apart, and folds case only where the system does', () => {
    expect(fileKey(join(dir, '2026-01-01_Ab13.jsonl'))).not.toBe(fileKey(FILE))
    expect(fileKey(join(root, 'Sessions', '--other--', '2026-01-01_Ab12.jsonl'))).not.toBe(fileKey(FILE))
    expect(fileKey(FILE, 'linux')).toMatch(/_Ab12\.jsonl$/)
    for (const p of ['win32', 'darwin'] as const) expect(fileKey(FILE, p)).toMatch(/_ab12\.jsonl$/)
  })

  it('a folder made after the first look still matches', () => {
    const late = join(root, 'link', 'late', 'a.jsonl')
    fileKey(late)
    mkdirSync(join(root, 'Sessions', 'late'))
    expect(fileKey(late)).toBe(fileKey(join(root, 'Sessions', 'late', 'a.jsonl')))
  })
})
