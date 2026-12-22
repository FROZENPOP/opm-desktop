// The permission gate on macOS: mounted shares, /net and links to them, each attack in the form it takes on a Mac.
// The mount table is made up; no test touches a real network, and every one checks that the gate doesn't either.
import * as fs from 'node:fs'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { ExtensionAPI, ToolCallEvent, ToolCallEventResult } from '@earendil-works/pi-coding-agent'
import { MOUNT_TABLE, foldMac, forgetMounts, parseMounts } from './opm-mac-paths'
import opmPermissions, { DENY, isInside } from './opm-permissions'

const SPIED = ['readdirSync', 'statSync', 'lstatSync', 'readlinkSync', 'openSync', 'readFileSync', 'realpathSync'] as const
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>()
  const spy = <F extends (...a: never[]) => unknown>(f: F): Mock<F> => vi.fn(f)
  return {
    ...real,
    readdirSync: spy(real.readdirSync),
    statSync: spy(real.statSync),
    lstatSync: spy(real.lstatSync),
    readlinkSync: spy(real.readlinkSync),
    openSync: spy(real.openSync),
    readFileSync: spy(real.readFileSync),
    realpathSync: Object.assign(spy(real.realpathSync), { native: spy(real.realpathSync.native) })
  }
})

const isMac = process.platform === 'darwin'
const made = mkdtempSync(join(tmpdir(), 'opm-mac-'))
const root = isMac ? fs.realpathSync.native(made) : made
afterAll(() => rmSync(root, { recursive: true, force: true }))

/** A plain local folder the made-up table calls an SMB share, so touching it would work and would be seen. */
const mounted = isMac ? join(root, 'mnt', 'share (old) on nas') : '/private/mnt/share (old) on nas'
const TABLE = `/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)
devfs on /dev (devfs, local, nobrowse)
/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse, protect, root data)
map auto_home on /System/Volumes/Data/home (autofs, automounted, nobrowse)
//me@nas.invalid/My%20Share on /Volumes/My Share (smbfs, nodev, nosuid, mounted by me)
macfuse@macfuse0 on /Volumes/ssh (macfuse, nodev, nosuid, synchronous, mounted by me)
/dev/disk9s1 on /Volumes/Disk Image (hfs, local, nodev, nosuid, read-only, noowners, quarantine, mounted by me)
//me@nas.invalid/x on ${mounted} (smbfs, nodev, nosuid, mounted by me)
`
const realRead = MOUNT_TABLE.read
const useTable = (read: () => string): void => {
  MOUNT_TABLE.read = read
  forgetMounts()
}

describe('the mount table', () => {
  const of = (text: string): Record<string, boolean> => Object.fromEntries(parseMounts(text).map((m) => [m.key, m.network]))
  it('tells network from local mounts, by type or by a missing local flag, and reads mount points with spaces', () => {
    expect(of(TABLE)).toEqual({
      '/': false,
      '/dev': false,
      '/home': true,
      '/volumes/my share': true,
      '/volumes/ssh': true,
      '/volumes/disk image': false,
      [foldMac(mounted)]: true
    })
    for (const type of ['smbfs', 'nfs', 'afpfs', 'webdav', 'ftp']) {
      expect(of(`/dev/d on / (apfs, local)\nx on /Volumes/a (${type}, local, nodev)`)['/volumes/a']).toBe(true)
    }
  })
  it('all of /Volumes counts as network when the table is empty, has no /, or has a line that cannot be read for certain', () => {
    const ok = '/dev/d on / (apfs, local)\n/dev/e on /Volumes/USB (apfs, local)\n'
    expect(of(ok)).toEqual({ '/': false, '/volumes/usb': false })
    expect(of('')).toEqual({ '/volumes': true })
    expect(of('/dev/e on /Volumes/USB (apfs, local)')).toEqual({ '/volumes': true })
    // A volume name with a line break splits its line, and could make up a local mount.
    expect(of(`${ok}/dev/f on /Volumes/a\nb on /Volumes/share (apfs, local)`)).toEqual({ '/volumes': true })
    // " on /" twice: a local mount isn't believed, a network one counts both ways.
    expect(of(`${ok}//h/a on /b on /mnt (apfs, local)`)).toEqual({ '/volumes': true })
    expect(of(`${ok}//h/a on /b on /mnt (smbfs)`)).toEqual({ '/b on /mnt': true, '/mnt': true, '/volumes': true })
  })
  it.skipIf(!isMac)('reads this Mac’s real table: / is there and local', () => {
    expect(of(realRead())['/']).toBe(false)
  })
})

describe('letter case and look-alike characters', () => {
  it('folds what macOS volumes open as the same name', () => {
    expect(['.GIT', '.g\u200cit', '\ufeff.git'].map(foldMac)).toEqual(['.git', '.git', '.git'])
    expect(['ID_RSA', 'id_r\u017fa'].map(foldMac)).toEqual(['id_rsa', 'id_rsa'])
    expect(foldMac('Pip\ufb01le.lock')).toBe('pipfile.lock')
    expect(foldMac('yarn.loc\u212a')).toBe('yarn.lock')
    expect(foldMac('\u00c9')).toBe(foldMac('e\u0301'))
  })
})

describe.skipIf(!isMac)('the permission gate on macOS', () => {
  type Handler = (event: ToolCallEvent, ctx: unknown) => Promise<ToolCallEventResult | undefined>
  type Select = (title: string, options: string[]) => Promise<string | undefined>
  interface Gate {
    call: (tool: string, input: Record<string, unknown>) => Promise<ToolCallEventResult | undefined>
    select: Mock<Select>
  }
  async function gate(level: string, cwd: string, answer: Select = async () => DENY): Promise<Gate> {
    let onCall: Handler | undefined
    let setLevel: ((args: string, ctx: unknown) => Promise<void>) | undefined
    opmPermissions({
      on: (name: string, h: Handler) => void (name === 'tool_call' && (onCall = h)),
      registerCommand: (_n: string, o: { handler: typeof setLevel }) => void (setLevel = o.handler)
    } as unknown as ExtensionAPI)
    const select = vi.fn(answer)
    const ctx = { cwd, hasUI: true, ui: { select, notify: vi.fn() } }
    await setLevel!(level, ctx)
    return { call: (toolName, input) => onCall!({ type: 'tool_call', toolCallId: 't', toolName, input } as ToolCallEvent, ctx), select }
  }

  let folders = 0
  /** A fresh folder with these files; a value { to } makes a link. */
  function tree(files: Record<string, string | { to: string }>): string {
    const dir = join(root, `t${folders++}`)
    mkdirSync(dir)
    for (const [name, what] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, name)), { recursive: true })
      if (typeof what === 'string') writeFileSync(join(dir, name), what)
      else symlinkSync(what.to, join(dir, name))
    }
    return dir
  }

  beforeAll(() => {
    mkdirSync(join(mounted, 'dir'), { recursive: true })
    writeFileSync(join(mounted, 'dir', 'commondir'), '')
  })
  beforeEach(() => useTable(() => TABLE))
  afterEach(() => {
    vi.useRealTimers()
    useTable(realRead)
  })

  const spies = (): Mock[] => [...SPIED.map((k) => fs[k] as unknown as Mock), fs.realpathSync.native as unknown as Mock]
  const follows = new Set<unknown>(['readdirSync', 'statSync', 'openSync', 'readFileSync', 'realpathSync'].map((k) => fs[k as 'statSync']))
  /** The paths the gate gave to fs that are on a "share", spelled out or through one of `links` (paths of links to one). */
  function touched(links: string[]): string[] {
    const shares = ['/net', '/network', '/home', '/volumes/my share', '/volumes/ssh', '/.vol', '/.nofollow', '/.resolve', foldMac(mounted)]
    const found: string[] = []
    for (const spy of spies()) {
      const opens = follows.has(spy) || spy === (fs.realpathSync.native as unknown as Mock)
      for (const [arg] of spy.mock.calls) {
        const p = foldMac(String(arg)).replace(/^\/system\/volumes\/data(?=\/)/, '')
        // lstat and readlink look at a link itself; /home is one, to an automounter folder.
        const at = (top: string, itself: boolean): boolean => (itself && p === top) || p.startsWith(`${top}/`)
        if (/^[\\/]{2}/.test(p) || shares.some((s) => at(s, opens || s !== '/home')) || links.some((l) => at(foldMac(l), opens))) found.push(String(arg))
      }
    }
    return found
  }

  /** run, ask or block; fails when the gate itself touched a share below full. */
  async function outcome(level: string, tool: string, input: Record<string, unknown>, cwd: string, links: string[] = []): Promise<string> {
    const g = await gate(level, cwd)
    for (const spy of spies()) spy.mockClear()
    const r = await g.call(tool, { pattern: 'x', ...input })
    expect(touched(links.map((l) => join(cwd, l)))).toEqual([])
    return g.select.mock.calls.length > 0 ? 'ask' : r?.block ? 'block' : 'run'
  }

  /** Every read tool given asks at each level below full, runs at full, and "Allow for session" never covers it. */
  async function asks(tools: string[], input: Record<string, unknown>, cwd: string, links: string[] = []): Promise<void> {
    for (const tool of tools) {
      for (const [level, want] of Object.entries({ 'read-only': 'ask', ask: 'ask', 'auto-edit': 'ask', full: 'run' })) {
        expect(`${level} ${tool} ${JSON.stringify(input)}: ${await outcome(level, tool, input, cwd, links)}`).toBe(`${level} ${tool} ${JSON.stringify(input)}: ${want}`)
      }
      const g = await gate('auto-edit', cwd, async (_t, options) => options[1])
      await g.call(tool, { pattern: 'x', ...input })
      await g.call(tool, { pattern: 'x', ...input })
      expect(g.select).toHaveBeenCalledTimes(2)
    }
  }
  async function runs(tools: string[], input: Record<string, unknown>, cwd: string): Promise<void> {
    for (const tool of tools) {
      for (const level of ['read-only', 'ask', 'auto-edit']) {
        expect(`${level} ${tool} ${JSON.stringify(input)}: ${await outcome(level, tool, input, cwd)}`).toBe(`${level} ${tool} ${JSON.stringify(input)}: run`)
      }
    }
  }
  const ALL = ['read', 'grep', 'find', 'ls']
  const SEARCH = ['grep', 'find']

  const SHARES: [string, string][] = [
    ['two slashes', '//host.invalid/share'],
    ['two backslashes', String.raw`\\host.invalid\share`],
    ['/net', '/net/host.invalid/share'],
    ['/Network', '/Network/Servers/host.invalid'],
    ['a mounted share', '/Volumes/My Share/dir'],
    ['a mount without the local flag', '/Volumes/ssh'],
    ['a share mounted elsewhere', join(mounted, 'dir')]
  ]

  describe.each(SHARES)('%s', (_name, share) => {
    it('typed as it is, or below it', async () => {
      await asks(ALL, { path: share }, tree({}))
      await asks(ALL, { path: `${share}/x` }, tree({}))
    })
    it('through a link, two links, and a link that leaves the share again with ..', async () => {
      const cwd = tree({ l: { to: share }, hop: { to: 'l' }, back: { to: 'l/../x' }, 'sub/a': '' })
      const links = ['l', 'hop', 'back']
      for (const path of ['l', 'l/x', 'hop', 'hop/x', 'back']) await asks(ALL, { path }, cwd, links)
      await runs(ALL, { path: 'sub' }, cwd)
    })
    it('ls of a folder with a link to it; the folder above stays quiet', async () => {
      const cwd = tree({ 'a/l': { to: share }, 'a/b.ts': '' })
      await asks(['ls'], { path: 'a' }, cwd, ['a/l'])
      await runs(['ls'], {}, cwd)
      await runs(SEARCH, { path: 'a' }, cwd) // rg and fd don't follow links
    })
    it("read's curly-quote variant", async () => {
      await asks(['read'], { path: "foo'/x" }, tree({ 'foo’': { to: share } }), ['foo’'])
    })
    it('edit and write ask, without looking at the share first', async () => {
      const cwd = tree({ l: { to: share } })
      for (const path of [`${share}/x`, 'l/x', 'l', 'l/.env']) {
        for (const tool of ['edit', 'write']) {
          expect(await outcome('ask', tool, { path }, cwd, ['l'])).toBe('ask')
          expect(await outcome('auto-edit', tool, { path }, cwd, ['l'])).toBe('ask')
          expect(await outcome('read-only', tool, { path }, cwd, ['l'])).toBe('block')
        }
      }
    })

    // What rg and fd open on their own, in the search folder (.), below it (nested) and above it (parent).
    const places: [string, string, string][] = [
      ['in the search folder', '', '.'],
      ['nested', 'vendor/lib/', '.'],
      ['in a parent', '', 'src']
    ]
    describe.each(places)('%s', (_place, at, path) => {
      const plant = (files: Record<string, string | { to: string }>): string =>
        tree({ 'src/a.ts': '', ...Object.fromEntries(Object.entries(files).map(([name, what]) => [at + name, what])) })
      it('a .git file’s gitdir', async () => {
        await asks(SEARCH, { path }, plant({ '.git': `gitdir: ${share}/wt\n` }))
        await asks(SEARCH, { path }, plant({ '.git': `gitdir: ${share}/wt\r\n` }))
      })
      it('a .git that is a link to a local gitdir file', async () => {
        await asks(SEARCH, { path }, plant({ '.git': { to: 'file' }, file: `gitdir: ${share}/wt\n` }))
      })
      it('a gitdir through a link, with .. after it', async () => {
        const cwd = plant({ '.git': `gitdir: ${join(root, `t${folders}`, at, 'l')}/../wt\n`, l: { to: share } })
        await asks(SEARCH, { path }, cwd, [`${at}l`])
      })
      it('commondir, also in a gitdir whose name ends in a space', async () => {
        const gd = join(root, `t${folders}`, at, 'gd')
        await asks(SEARCH, { path }, plant({ '.git': `gitdir: ${gd}\n`, 'gd/commondir': `${share}/common\n` }))
        const gd2 = join(root, `t${folders}`, at, 'gd ')
        await asks(SEARCH, { path }, plant({ '.git': `gitdir: ${gd2}\n`, 'gd /commondir': `${share}/common\n` }))
      })
      it('commondir that is itself a link', async () => {
        const gd = join(root, `t${folders}`, at, 'gd')
        const cwd = plant({ '.git': `gitdir: ${gd}\n`, 'gd/commondir': { to: `${share}/commondir` } })
        await asks(SEARCH, { path }, cwd, [`${at}gd/commondir`])
      })
      it('info or info/exclude, of a gitdir, a commondir, a .git folder and a linked .git folder', async () => {
        for (const name of ['info', 'info/exclude']) {
          const gd = join(root, `t${folders}`, at, 'gd')
          await asks(SEARCH, { path }, plant({ '.git': `gitdir: ${gd}\n`, 'gd/HEAD': '', [`gd/${name}`]: { to: share } }), [`${at}gd/${name}`])
          const gd2 = join(root, `t${folders}`, at, 'gd')
          const common = plant({ '.git': `gitdir: ${gd2}\n`, 'gd/commondir': '../c\n', [`c/${name}`]: { to: share } })
          await asks(SEARCH, { path }, common, [`${at}c/${name}`])
          await asks(SEARCH, { path }, plant({ '.git/HEAD': '', [`.git/${name}`]: { to: share } }), [`${at}.git/${name}`])
          await asks(SEARCH, { path }, plant({ '.git': { to: 'g' }, 'g/HEAD': '', [`g/${name}`]: { to: share } }), [`${at}g/${name}`, `${at}.git/${name}`])
        }
      })
      it('an ignore file, or .git, that is a link', async () => {
        for (const name of ['.git', '.gitignore', '.ignore', '.rgignore', '.fdignore', '.GitIgnore']) {
          await asks(SEARCH, { path }, plant({ [name]: { to: `${share}/x` } }), [at + name])
        }
      })
    })
  })

  it('every other spelling of a share asks', async () => {
    const cwd = tree({})
    for (const path of [
      '/NET/host.invalid', '/net', '/network/x', '/VOLUMES/my share/x', '/System/Volumes/Data/Volumes/My Share/x', '/system/volumes/data/net/h',
      '/home/me', '/.vol/16777234/2', '/.nofollow/Volumes/My Share', '/.resolve/1/Volumes/My Share', '@//host.invalid/x', 'file:////host.invalid/x',
      'file:///net/host.invalid/x', '/Volumes/My\u00a0Share/x', '/Volumes/../net/host.invalid'
    ]) {
      await asks(ALL, { path }, cwd)
    }
  })
  it('names the path as typed in the approval', async () => {
    const g = await gate('ask', tree({}))
    await g.call('read', { path: '//host.invalid/share/x' })
    expect(g.select.mock.calls[0][0]).toBe('Allow read: //host.invalid/share/x')
  })

  it('local folders and volumes run, a disk image under /Volumes, links to them and look-alike names included', async () => {
    const cwd = tree({ l: { to: '/Volumes/Disk Image/x' }, tmp: { to: '/tmp' }, 'sub/a': '' })
    for (const path of ['/Volumes/Disk Image', '/Volumes/Disk Image/x', '/Volumes/My Share 2/x', '/network-notes', '/nets/x', 'l', 'l/x', 'tmp', 'sub', `${root}//t0`, '']) {
      await runs(ALL, { path }, cwd)
    }
    await runs(SEARCH, { path: '.' }, tree({ '.git/HEAD': '', '.git/modules/x/HEAD': '', 'x/.git': 'gitdir: ../.git/modules/x\n', '.ignore': { to: 'x/i' }, 'x/i': '' }))
  })

  it('a share mounted inside the tree: rg and fd walk into it, and ls of its folder stats it', async () => {
    const cwd = dirname(dirname(mounted)) // root: …/mnt/share
    const top = join(cwd, 'mnt')
    await asks([...SEARCH, 'ls'], { path: top }, cwd)
    await asks(SEARCH, { path: '.' }, cwd)
    await runs(['ls'], { path: '.' }, cwd)
    await asks(['ls'], { path: '/Volumes' }, cwd)
    const link = tree({ l: { to: top } })
    await asks([...SEARCH, 'ls'], { path: 'l' }, link)
  })

  describe('when the mount table can’t be read', () => {
    it.each(['throws', 'is empty'])('everything under /Volumes asks, and nothing else does: it %s', async (how) => {
      const cwd = tree({ l: { to: '/Volumes/Disk Image' }, 'sub/a': '' })
      useTable(() => {
        if (how === 'throws') throw new Error('ETIMEDOUT')
        return ''
      })
      await asks(ALL, { path: '/Volumes/Disk Image' }, cwd)
      await asks(ALL, { path: 'l/x' }, cwd, ['l'])
      await asks(ALL, { path: '/net/x' }, cwd)
      await runs(ALL, { path: 'sub' }, cwd)
    })
  })

  it('the table is read at most every 5 s, and again after bash', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const read = vi.fn(() => TABLE)
    const g = await gate('ask', tree({}), async () => 'Allow once')
    useTable(read)
    await g.call('read', { path: 'a' })
    vi.setSystemTime(Date.now() + 4_999)
    await g.call('read', { path: 'a' })
    expect(read).toHaveBeenCalledTimes(1)
    vi.setSystemTime(Date.now() + 1)
    await g.call('read', { path: 'a' })
    expect(read).toHaveBeenCalledTimes(2)
    await g.call('bash', { command: 'mount_smbfs …' })
    await g.call('read', { path: 'a' })
    expect(read).toHaveBeenCalledTimes(3)
  })
  it('a share mounted after a tree was scanned asks, though the scan is cached', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const cwd = tree({ 'a/.ignore': { to: '/Volumes/Later/x' } })
    const g = await gate('ask', cwd)
    await g.call('grep', { pattern: 'x' })
    expect(g.select).not.toHaveBeenCalled()
    MOUNT_TABLE.read = () => `${TABLE}//h/s on /Volumes/Later (smbfs, nodev)\n`
    vi.setSystemTime(Date.now() + 5_000)
    await g.call('grep', { pattern: 'x' })
    expect(g.select).toHaveBeenCalledTimes(1)
  })

  describe('protected names in any case', () => {
    it('.git, .pi, secrets and lockfiles ask at auto-edit, and a session allow never covers them', async () => {
      const cwd = tree({ 'sub/a': '' })
      const paths = ['.GIT/config', '.g\u200cit/hooks/x', '.Pi/settings.json', '.ENV', '.Env.Local', 'KEY.PEM', 'ID_RSA', 'id_r\u017fa', 'sub/Pip\ufb01le.lock', 'YARN.LOCK', 'yarn.loc\u212a', '/.vol/1/2', `/.nofollow${cwd}/a`]
      const g = await gate('auto-edit', cwd, async (_t, options) => options[1])
      await g.call('write', { path: '/elsewhere/x' }) // allows write for the session
      for (const path of paths) await g.call('write', { path })
      expect(g.select.mock.calls.map(([title]) => title)).toHaveLength(paths.length + 1)
    })
    it('through links, dangling ones and .. after a link included', async () => {
      const cwd = tree({
        '.PI/extensions/a.ts': '', e: { to: '.pi/Extensions' }, up: { to: 'e/../new.ts' }, cfg: { to: '.ENV' }, k: { to: 'id_r\u017fa' }, ok: { to: 'plain.ts' }
      })
      for (const path of ['e/x.ts', 'up', 'cfg', 'k']) expect(`${path}: ${await outcome('auto-edit', 'write', { path }, cwd)}`).toBe(`${path}: ask`)
      expect(await outcome('auto-edit', 'write', { path: 'ok' }, cwd)).toBe('run')
    })
    it('inside the session’s folder in any case', () => {
      const cwd = tree({ 'Sub/a': '' })
      expect(isInside(cwd, join(cwd.toUpperCase(), 'SUB', 'new.ts'))).toBe(true)
      expect(isInside(cwd, `${cwd}2/x`)).toBe(false)
    })
  })

  describe('the tree scan', () => {
    const bad = 'gitdir: /net/host.invalid/wt\n'
    it('one scan serves a folder typed in another case, and .GITIGNORE drops it', async () => {
      const cwd = tree({ 'Sub/in/a': '' })
      const g = await gate('auto-edit', cwd)
      const scans = (): number => (fs.readdirSync as unknown as Mock).mock.calls.filter(([p]) => String(p) === join(cwd, 'Sub', 'in')).length
      for (const spy of spies()) spy.mockClear()
      await g.call('grep', { pattern: 'x', path: 'Sub' })
      await g.call('grep', { pattern: 'x', path: 'SUB' })
      expect(scans()).toBe(1)
      await g.call('write', { path: 'Sub/.GITIGNORE' })
      await g.call('grep', { pattern: 'x', path: 'sub' })
      expect(scans()).toBe(2)
    })
    it('a write to a gitdir’s commondir, or to an ignore file through a link, drops the scan', async () => {
      const cwd = tree({ 'gd/HEAD': '', 'v/.git': `gitdir: ${join(root, `t${folders}`, 'gd')}\n`, 'v/a': '', 'sub/.ignore': '', notes: { to: 'sub/.ignore' } })
      const g = await gate('auto-edit', cwd)
      await g.call('grep', { pattern: 'x' })
      expect(g.select).not.toHaveBeenCalled()
      expect(await g.call('write', { path: 'gd/commondir' })).toBeUndefined()
      writeFileSync(join(cwd, 'gd', 'commondir'), '/net/host.invalid/c\n')
      await g.call('grep', { pattern: 'x' })
      expect(g.select).toHaveBeenCalledTimes(1)
      const other = tree({ 'sub/.ignore': '', notes: { to: 'sub/.ignore' } })
      const g2 = await gate('auto-edit', other)
      const scans = (): number => (fs.readdirSync as unknown as Mock).mock.calls.filter(([p]) => String(p) === join(other, 'sub')).length
      for (const spy of spies()) spy.mockClear()
      for (const path of ['plain.ts', 'notes']) {
        await g2.call('grep', { pattern: 'x' })
        await g2.call('write', { path })
      }
      expect(scans()).toBe(1)
      await g2.call('grep', { pattern: 'x' })
      expect(scans()).toBe(2)
    })
    it('a ! line counts under any letter case', async () => {
      await asks(SEARCH, { path: '.' }, tree({ '.git/HEAD': '', '.gitignore': 'vendor\n', 'a/.IGNORE': '!vendor\n', 'a/vendor/.git': bad }))
      await runs(SEARCH, { path: '.' }, tree({ '.git/HEAD': '', '.gitignore': 'vendor\n', 'a/vendor/.git': bad }))
    })
    // Each checked with ripgrep 16: it walks into vendor in all of these.
    it('nothing is pruned where rg or fd would walk in: another case, a linked ignore file, a .git that isn’t one', async () => {
      await asks(SEARCH, { path: '.' }, tree({ '.git/HEAD': '', '.GITIGNORE': 'vendor\n', 'vendor/.git': bad }))
      await asks(SEARCH, { path: '.' }, tree({ '.IGNORE': 'vendor\n', 'vendor/.git': bad }))
      await asks(SEARCH, { path: '.' }, tree({ '.GIT/HEAD': '', '.gitignore': 'vendor\n', 'vendor/.git': bad }))
      await asks(SEARCH, { path: '.' }, tree({ '.git': { to: 'nowhere' }, '.gitignore': 'vendor\n', 'vendor/.git': bad }))
      await asks(SEARCH, { path: 'a' }, tree({ '.git': { to: 'nowhere' }, 'a/.gitignore': 'vendor\n', 'a/vendor/.git': bad }))
      await asks(SEARCH, { path: '.' }, tree({ '.git/HEAD': '', '.gitignore': 'vendor\n', neg: '!vendor\n', '.ignore': { to: 'neg' }, 'vendor/.git': bad }))
      await asks(SEARCH, { path: 'a' }, tree({ '.git/HEAD': '', neg: '!vendor\n', '.ignore': { to: 'neg' }, 'a/.gitignore': 'vendor\n', 'a/vendor/.git': bad }))
    })
    it('a search folder that is a link: the parents of the real folder count', async () => {
      const other = tree({ '.git': bad, 'src/a.ts': '' })
      await asks(SEARCH, { path: 'l' }, tree({ l: { to: join(other, 'src') } }))
      // Pi's find sees the repository around the link, so fd wants one around the real folder, and there is none.
      const plain = tree({ '.gitignore': 'vendor\n', 'vendor/.git': bad })
      await asks(SEARCH, { path: 'l' }, tree({ '.git/HEAD': '', l: { to: plain } }))
      await runs(['find'], { path: 'l' }, tree({ l: { to: plain } }))
    })
  })
})
