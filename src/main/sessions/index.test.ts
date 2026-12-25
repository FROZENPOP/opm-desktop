import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '../../shared/ipc'

const fsCalls = vi.hoisted(() => ({ failWrite: false, unlink: 0, failRead: new Set<string>(), failDir: new Set<string>(), open: 0, maxOpen: 0, read: [] as string[] }))
vi.mock('node:fs', async (orig) => {
  const real = await orig<typeof import('node:fs')>()
  return {
    ...real,
    createReadStream: (path: string, opts: Parameters<typeof real.createReadStream>[1]) => {
      if ([...fsCalls.failRead].some((f) => path.endsWith(f))) throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' })
      fsCalls.read.push(path)
      const stream = real.createReadStream(path, opts)
      fsCalls.maxOpen = Math.max(fsCalls.maxOpen, ++fsCalls.open)
      stream.on('close', () => fsCalls.open--)
      return stream
    }
  }
})
vi.mock('electron', () => ({ shell: { trashItem: vi.fn() } }))
vi.mock('node:fs/promises', async (orig) => {
  const real = await orig<typeof import('node:fs/promises')>()
  return {
    ...real,
    unlink: (...a: Parameters<typeof real.unlink>) => {
      fsCalls.unlink++
      return real.unlink(...a)
    },
    writeFile: ((...a: Parameters<typeof real.writeFile>) =>
      fsCalls.failWrite ? Promise.reject(Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' })) : real.writeFile(...a)) as typeof real.writeFile,
    readdir: ((path: string, ...rest: unknown[]) => {
      if ([...fsCalls.failDir].some((d) => path.endsWith(d))) return Promise.reject(Object.assign(new Error('EACCES'), { code: 'EACCES' }))
      return (real.readdir as (...a: unknown[]) => unknown)(path, ...rest)
    }) as typeof real.readdir,
    rm: (...a: Parameters<typeof real.rm>) => {
      fsCalls.unlink++
      return real.rm(...a)
    }
  }
})

import { deleteSession, listSessions as scanSessions, moveSession, renameSession, sessionDirFor, sessionsRoot } from '.'

const listSessions = async (root: string): Promise<SessionSummary[]> => (await scanSessions(root)).sessions

let root: string
const header = (id: string, cwd: string): string =>
  JSON.stringify({ type: 'session', version: 3, id, timestamp: '2026-01-01T00:00:00.000Z', cwd })
const msg = (id: string, parentId: string | null, role: string, content: unknown): string =>
  JSON.stringify({ type: 'message', id, parentId, timestamp: '2026-01-01T00:00:01.000Z', message: { role, content, timestamp: 1 } })
const info = (id: string, parentId: string, name: string): string =>
  JSON.stringify({ type: 'session_info', id, parentId, timestamp: '2026-01-01T00:00:02.000Z', name })

function write(dir: string, name: string, lines: string[], mtimeSec: number): string {
  mkdirSync(join(root, dir), { recursive: true })
  const file = join(root, dir, name)
  writeFileSync(file, lines.length ? lines.join('\n') + '\n' : '')
  utimesSync(file, mtimeSec, mtimeSec)
  return file
}

beforeEach(() => {
  // .native expands a short Windows name (GitHub's temp folder is under RUNNER~1), as the app does.
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'opm-sessions-')))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('listSessions', () => {
  it('cuts a long first prompt between characters', async () => {
    write('p', 'a.jsonl', [header('a', 'C:\\a'), msg('m1', null, 'user', 'x'.repeat(119) + '😀 and more')], 1000)
    expect((await listSessions(root))[0].firstPrompt).toBe('x'.repeat(119))
  })

  it('returns summaries newest first, with the latest name and the first prompt', async () => {
    const long = 'x'.repeat(200)
    const a = write('--C--proj-a--', '1_a.jsonl', [
      header('a', 'C:\\proj\\a'),
      msg('m0', null, 'system', ''),
      msg('m1', 'm0', 'user', [{ type: 'text', text: `  ${long}  ` }]),
      msg('m2', 'm1', 'user', 'second'),
      info('i1', 'm2', 'Old name'),
      info('i2', 'i1', 'New name')
    ], 1000)
    const b = write('--C--proj-b--', '2_b.jsonl', [header('b', 'C:\\proj\\b'), msg('m1', null, 'user', 'hello\nworld')], 3000)
    const c = write('--C--proj-a--', '3_c.jsonl', [header('c', 'C:\\proj\\a')], 2000)

    const list = await listSessions(root)
    expect(list.map((s) => s.id)).toEqual(['b', 'c', 'a'])
    expect(list[2]).toEqual({ file: a, id: 'a', cwd: 'C:\\proj\\a', name: 'New name', firstPrompt: 'x'.repeat(120), updatedAt: 1000_000 })
    expect(list[0]).toMatchObject({ file: b, cwd: 'C:\\proj\\b', firstPrompt: 'hello world', updatedAt: 3000_000 })
    expect(list[1]).toMatchObject({ file: c }); expect(list[1].firstPrompt ?? list[0].name).toBeUndefined()
  })

  it('skips empty, broken and non-jsonl files and returns [] for a missing dir', async () => {
    write('--d--', 'empty.jsonl', [], 1)
    write('--d--', 'noheader.jsonl', [msg('m1', null, 'user', 'hi')], 1)
    write('--d--', 'broken.jsonl', ['{not json', header('x', 'C:\\x')], 1)
    write('--d--', 'notes.txt', [header('t', 'C:\\t')], 1)
    write('--d--', 'ok.jsonl', [header('ok', 'C:\\ok'), '{"type":"message","id":"zz", broken "user"', msg('m', null, 'user', 'fine')], 1)
    const list = await listSessions(root)
    expect(list.map((s) => s.id)).toEqual(['ok'])
    expect(list[0].firstPrompt).toBe('fine')
    expect(await scanSessions(join(root, 'nope'))).toEqual({ sessions: [], unreadable: 0 })
  })

  it('stays fast with a few hundred sessions, and on repeat reads only what changed', async () => {
    for (let i = 0; i < 300; i++) write(`--p${i % 10}--`, `${i}.jsonl`, [header(`s${i}`, `C:\\p${i % 10}`), msg('m', null, 'user', 'p')], i + 1)
    fsCalls.read = []
    const t = performance.now()
    const first = await listSessions(root)
    expect(performance.now() - t).toBeLessThan(3000)
    expect([first.length, fsCalls.read.length]).toEqual([300, 300])
    fsCalls.read = []
    expect(await listSessions(root)).toEqual(first)
    expect(fsCalls.read).toEqual([])
    const changed = write('--p7--', '7.jsonl', [header('s7', 'C:\\p7'), msg('m', null, 'user', 'now something else')], 8)
    expect((await listSessions(root)).find((s) => s.id === 's7')?.firstPrompt).toBe('now something else')
    expect(fsCalls.read).toEqual([changed])
  })

  it('reports I/O failures without hiding the rest, never caches them, and bounds open files', async () => {
    for (let i = 0; i < 60; i++) write('--p--', `${i}.jsonl`, [header(`s${i}`, 'C:\\p')], i + 1)
    write('--locked--', 'x.jsonl', [header('locked', 'C:\\l')], 1)
    fsCalls.failRead = new Set([join('--p--', '7.jsonl'), join('--p--', '8.jsonl')])
    fsCalls.failDir = new Set(['--locked--'])
    fsCalls.maxOpen = 0
    try {
      const scan = await scanSessions(root)
      expect(scan.unreadable).toBe(3)
      expect(scan.sessions).toHaveLength(58)
      expect(fsCalls.maxOpen).toBeLessThanOrEqual(16)
    } finally {
      fsCalls.failRead = new Set()
      fsCalls.failDir = new Set()
    }
    // Same files, same mtime and size: the failures were not cached, so they show up now.
    const again = await scanSessions(root)
    expect(again).toMatchObject({ unreadable: 0 })
    expect(again.sessions).toHaveLength(61)
  })

  it('reads a line far longer than one read chunk', async () => {
    const big = 'y'.repeat(3_000_000)
    write('--p--', 'big.jsonl', [header('big', 'C:\\p'), msg('m1', null, 'user', big), info('i1', 'm1', 'After the long line')], 1)
    const t = performance.now()
    const [s] = await listSessions(root)
    expect(s).toMatchObject({ id: 'big', firstPrompt: 'y'.repeat(120), name: 'After the long line' })
    expect(performance.now() - t).toBeLessThan(2000)
  })

  it('lists files directly in the root (PI_CODING_AGENT_SESSION_DIR layout) alongside per-cwd folders', async () => {
    const flatOld = write('', '2026-12-09T04-02-32-337Z_old.jsonl', [header('flat-old', 'C:\\f')], 1000)
    const nested = write('--C--p--', '1_n.jsonl', [header('nested', 'C:\\p')], 2000)
    const flatNew = write('', '2026-12-09T05-00-00-000Z_new.jsonl', [header('flat-new', 'C:\\f'), msg('m', null, 'user', 'hi')], 3000)
    write('', 'notes.txt', [header('t', 'C:\\t')], 4000)
    write('', 'broken.jsonl', ['{not json'], 4000)
    const { sessions, unreadable } = await scanSessions(root)
    expect(sessions.map((s) => s.file)).toEqual([flatNew, nested, flatOld])
    expect(sessions[0]).toMatchObject({ id: 'flat-new', cwd: 'C:\\f', firstPrompt: 'hi', updatedAt: 3000_000 })
    expect(unreadable).toBe(0)
  })

  it('honours PI_CODING_AGENT_SESSION_DIR', () => {
    expect(sessionsRoot({ PI_CODING_AGENT_SESSION_DIR: root })).toBe(root)
    expect(sessionsRoot({ PI_CODING_AGENT_DIR: root })).toBe(join(root, 'sessions'))
  })
})

describe('renameSession', () => {
  it('appends a session_info child of the last entry and changes nothing before it', async () => {
    const file = write('--p--', '1.jsonl', [header('s', 'C:\\p'), msg('m1', null, 'user', 'hi'), msg('m2', 'm1', 'assistant', [])], 1)
    const before = readFileSync(file, 'utf8')
    await renameSession(file, 'Renamed\nsession ', root)
    const after = readFileSync(file, 'utf8')
    expect(after.startsWith(before)).toBe(true)
    const lines = after.trim().split('\n').map((l) => JSON.parse(l))
    const e = lines.at(-1)
    expect(e).toMatchObject({ type: 'session_info', parentId: 'm2', name: 'Renamed session' })
    expect(e.id).toMatch(/^[0-9a-f]{8}$/)
    expect(new Date(e.timestamp).toString()).not.toBe('Invalid Date')
    expect((await listSessions(root))[0].name).toBe('Renamed session')
  })
})

describe('path guard', () => {
  it('rejects paths outside the root and non-jsonl paths for rename and delete', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'opm-outside-'))
    try {
      const out = join(outside, 'x.jsonl')
      writeFileSync(out, header('o', 'C:\\o') + '\n')
      const txt = write('--p--', 'notes.txt', [header('t', 'C:\\t')], 1)
      const dirJsonl = join(root, '--p--', 'folder.jsonl')
      mkdirSync(dirJsonl)
      const bad = [
        out,
        join(root, '--p--', '..', '..', outside.split(/[\\/]/).pop() ?? '', 'x.jsonl'),
        'Z:\\elsewhere\\x.jsonl',
        txt,
        'relative.jsonl',
        dirJsonl
      ]
      const trash = vi.fn(async () => undefined)
      for (const p of bad) {
        await expect(renameSession(p, 'n', root)).rejects.toThrow()
        await expect(deleteSession(p, root, trash)).rejects.toThrow()
      }
      expect(trash).not.toHaveBeenCalled()
      expect(readFileSync(out, 'utf8')).toBe(header('o', 'C:\\o') + '\n')
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  })
})

describe('a session file directly in the root', () => {
  it('can be renamed and deleted, including a name that starts with two dots', async () => {
    for (const name of ['2026-12-09T04-02-32-337Z_x.jsonl', '..dots.jsonl']) {
      const file = write('', name, [header('s', 'C:\\p')], 1)
      await renameSession(file, 'Flat', root)
      expect((await listSessions(root)).find((s) => s.file === file)?.name).toBe('Flat')
      const trash = vi.fn(async () => undefined)
      await deleteSession(file, root, trash)
      expect(trash).toHaveBeenCalledWith(file)
    }
  })

  it('still refuses a file beside the root rather than in it', async () => {
    const sibling = root + '-sibling.jsonl' // in the root's parent, its name starting with the root's name
    const text = header('o', 'C:\\o') + '\n'
    writeFileSync(sibling, text)
    try {
      const trash = vi.fn(async () => undefined)
      await expect(renameSession(sibling, 'n', root)).rejects.toThrow('Not a session file.')
      await expect(deleteSession(sibling, root, trash)).rejects.toThrow('Not a session file.')
      expect(trash).not.toHaveBeenCalled()
      expect(readFileSync(sibling, 'utf8')).toBe(text)
    } finally {
      rmSync(sibling, { force: true })
    }
  })
})

describe('deleteSession', () => {
  it('moves the file with the trash function and never unlinks', async () => {
    const file = write('--p--', '1.jsonl', [header('s', 'C:\\p')], 1)
    const trash = vi.fn(async () => undefined)
    fsCalls.unlink = 0
    await deleteSession(file, root, trash)
    expect(trash).toHaveBeenCalledWith(file)
    expect(fsCalls.unlink).toBe(0)
    expect(existsSync(file)).toBe(true) // the injected trash did nothing, so nothing else removed it
  })
})

describe('moveSession', () => {
  // Stands in for the Recycle Bin.
  const trash = vi.fn(async (p: string) => rmSync(p))
  beforeEach(() => {
    trash.mockClear()
    fsCalls.failWrite = false
  })

  it("rewrites only the header's cwd, writes it into that folder's sessions folder and recycles the old file", async () => {
    const file = write('--C--old--', '1.jsonl', [header('s', 'C:\\old'), msg('m1', null, 'user', 'hi')], 1)
    const target = mkdtempSync(join(tmpdir(), 'opm-target-'))
    fsCalls.unlink = 0
    try {
      const { file: dest, leftover } = await moveSession(file, target, root, trash)
      expect(leftover).toBeUndefined()
      expect(trash).toHaveBeenCalledWith(file)
      expect(dest).toBe(join(sessionDirFor(target, root), '1.jsonl'))
      expect(existsSync(file)).toBe(false)
      const lines = readFileSync(dest, 'utf8').split('\n')
      expect(JSON.parse(lines[0])).toMatchObject({ type: 'session', id: 's', version: 3, cwd: target })
      expect(lines[1]).toBe(msg('m1', null, 'user', 'hi'))
      expect(fsCalls.unlink).toBe(0)
      expect((await listSessions(root)).map((x) => x.cwd)).toEqual([target])
    } finally {
      rmSync(target, { recursive: true, force: true })
    }
  })

  it('refuses a destination name already taken there and leaves the session untouched', async () => {
    const target = mkdtempSync(join(tmpdir(), 'opm-target-'))
    try {
      const before = [header('s', 'C:\\old'), msg('m1', null, 'user', 'hi')]
      const file = write('--C--old--', '1.jsonl', before, 1)
      const taken = join(sessionDirFor(target, root), '1.jsonl')
      mkdirSync(sessionDirFor(target, root), { recursive: true })
      writeFileSync(taken, 'other\n')
      await expect(moveSession(file, target, root, trash)).rejects.toThrow('already in that folder')
      expect(readFileSync(file, 'utf8')).toBe(before.join('\n') + '\n')
      expect(readFileSync(taken, 'utf8')).toBe('other\n')
    } finally {
      rmSync(target, { recursive: true, force: true })
    }
  })

  it.skipIf(process.platform !== 'win32')('names the folder the way Pi does', () => {
    expect(sessionDirFor('C:\\Users\\me\\proj', 'R')).toBe(join('R', '--C--Users-me-proj--'))
  })
  it.skipIf(process.platform === 'win32')('names the folder the way Pi does on macOS', () => {
    expect(sessionDirFor('/Users/me/proj', 'R')).toBe(join('R', '--Users-me-proj--'))
  })

  it('keeps a file in a flat sessions folder where it is, and refuses a file outside the root', async () => {
    const file = write('', 'flat.jsonl', [header('s', 'C:\\old')], 1)
    expect(await moveSession(file, tmpdir(), root, trash)).toEqual({ file })
    expect(JSON.parse(readFileSync(file, 'utf8').split('\n')[0]).cwd).toBe(tmpdir())
    expect(trash).not.toHaveBeenCalled()
    await expect(moveSession(join(tmpdir(), 'x.jsonl'), tmpdir(), root, trash)).rejects.toThrow()
  })

  it('a failed write changes nothing; a failed recycle leaves the old copy whole and the move done', async () => {
    const lines = [header('s', 'C:\\old'), msg('m1', null, 'user', 'hi')]
    const file = write('--C--old--', '1.jsonl', lines, 1)
    const target = mkdtempSync(join(tmpdir(), 'opm-target-'))
    try {
      mkdirSync(sessionDirFor(target, root), { recursive: true })
      writeFileSync(join(sessionDirFor(target, root), '1.jsonl.moving'), 'stale') // a crash's leftover is no obstacle
      fsCalls.failWrite = true
      await expect(moveSession(file, target, root, trash)).rejects.toThrow('ENOSPC')
      expect(readFileSync(file, 'utf8')).toBe(lines.join('\n') + '\n')
      expect(existsSync(join(sessionDirFor(target, root), '1.jsonl'))).toBe(false)
      expect(existsSync(join(sessionDirFor(target, root), '1.jsonl.moving'))).toBe(false)
      expect(trash).not.toHaveBeenCalled()

      fsCalls.failWrite = false
      trash.mockRejectedValueOnce(new Error('busy'))
      const { file: dest, leftover } = await moveSession(file, target, root, trash)
      expect(leftover).toBe(file) // reported, never hidden
      expect(JSON.parse(readFileSync(dest, 'utf8').split('\n')[0]).cwd).toBe(target)
      expect(readFileSync(file, 'utf8')).toBe(lines.join('\n') + '\n')
    } finally {
      rmSync(target, { recursive: true, force: true })
    }
  })
})
