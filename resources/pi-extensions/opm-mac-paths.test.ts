// The permission gate on macOS: mounted shares, /net and links to them, each attack in the form it takes on a Mac.
// The mount table is made up; no test touches a real network, and every one checks that the gate doesn't either.
import * as fs from 'node:fs'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { ExtensionAPI, ToolCallEvent, ToolCallEventResult } from '@earendil-works/pi-coding-agent'
import { MOUNT_TABLE, NetworkPathError, foldMac, forgetMounts, hasNetworkMount, localPath, parseMounts } from './opm-mac-paths'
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
//me@nas.invalid/b on /Volumes/Business (smbfs, nodev, nosuid, mounted by me)
macfuse@macfuse0 on /Volumes/ssh (macfuse, nodev, nosuid, synchronous, mounted by me)
/dev/disk9s1 on /Volumes/Disk Image (hfs, local, nodev, nosuid, read-only, noowners, quarantine, mounted by me)
//me@nas.invalid/x on ${mounted} (smbfs, nodev, nosuid, mounted by me)
`
const realRead = MOUNT_TABLE.read
const setTable = (read: () => string): void => {
  MOUNT_TABLE.read = read
  forgetMounts()
}

describe('the mount table', () => {
  const of = (text: string): Record<string, boolean> | undefined => {
    const mounts = parseMounts(text)
    return mounts && Object.fromEntries(mounts.map((m) => [m.key, m.network]))
  }
  it('tells network from local mounts, by type or by a missing local flag, and reads mount points with spaces', () => {
    expect(of(TABLE)).toEqual({
      '/': false,
      '/dev': false,
      '/home': true,
      '/volumes/my share': true,
      '/volumes/business': true,
      '/volumes/ssh': true,
      '/volumes/disk image': false,
      [foldMac(mounted)]: true
    })
    for (const type of ['smbfs', 'nfs', 'afpfs', 'webdav', 'ftp', 'macfuse', 'osxfuse']) {
      expect(of(`/dev/d on / (apfs, local)\nx on /Volumes/a (${type}, local, nodev)`)?.['/volumes/a']).toBe(true)
    }
  })
  it('counts as unreadable when it is empty, has no /, or has a line that cannot be read for certain', () => {
    const ok = '/dev/d on / (apfs, local)\n/dev/e on /Volumes/USB (apfs, local)\n'
    expect(of(ok)).toEqual({ '/': false, '/volumes/usb': false })
    expect(of('')).toBeUndefined()
    expect(of('/dev/e on /Volumes/USB (apfs, local)')).toBeUndefined()
    // A volume name with a line break splits its line, and could make up a local mount.
    expect(of(`${ok}/dev/f on /Volumes/a\nb on /Volumes/share (apfs, local)`)).toBeUndefined()
    expect(of(`${ok}//h/a on /b on /mnt (apfs, local)`)).toBeUndefined() // where does the mount point start?
    expect(of(`${ok}//h/a on /Volumes/\ufffd (smbfs)`)).toBeUndefined() // not text
  })
  it.skipIf(!isMac)('reads this Mac’s real table: / is there and local', () => {
    expect(of(realRead())?.['/']).toBe(false)
  })
  it('a mount is below every folder that leads to it, /System/Volumes/Data included', () => {
    const real = MOUNT_TABLE.read
    setTable(() => '/dev/d on / (apfs, local)\n//h/s on /Volumes/s (smbfs)\n')
    try {
      const below = ['/', '/Volumes', '/Volumes/s', '/System', '/SYSTEM/Volumes', '/System/Volumes/Data', '/System/Volumes/Data/Volumes']
      expect(below.map((d) => hasNetworkMount(d, 'below'))).toEqual(below.map(() => true))
      const beside = ['/System/Library', '/System/Volumes/VM', '/Users', '/Volumes/s2']
      expect(beside.map((d) => hasNetworkMount(d, 'below'))).toEqual(beside.map(() => false))
      expect(['/Volumes', '/System/Volumes/Data/Volumes', '/'].map((d) => hasNetworkMount(d, 'directly'))).toEqual([true, true, false])
    } finally {
      setTable(real)
    }
  })
})

describe('letter case and look-alike characters', () => {
  it('folds what macOS volumes open as the same name', () => {
    expect(['.GIT', '.g\u200cit', '\ufeff.git'].map(foldMac)).toEqual(['.git', '.git', '.git'])
    expect(['ID_RSA', 'id_r\u017fa'].map(foldMac)).toEqual(['id_rsa', 'id_rsa'])
    expect(foldMac('Pip\ufb01le.lock')).toBe('pipfile.lock')
    expect(foldMac('yarn.loc\u212a')).toBe('yarn.lock')
    expect(foldMac('\u00c9')).toBe(foldMac('e\u0301'))
    expect(['Busine\u1e9e', 'BUSINE\u00df', 'Bu\u017finess'].map(foldMac)).toEqual(['business', 'business', 'business'])
    expect(foldMac('\u10a0')).toBe(foldMac('\u10d0')) // HFS+ joins these, APFS only \u10a0 and \u2d00
    expect(foldMac('\u2d00')).toBe(foldMac('\u10a0'))
    expect(foldMac('q\u0345\u200c\u0323')).toBe(foldMac('q\u0399\u200c\u0323'))
  })
  it.skipIf(!isMac)('every character this volume opens under another name folds to that name', { timeout: 60_000 }, () => {
    // Made for each character with a case, a decomposition or a mark: a name that exists already is one the volume
    // takes for the same, and its content says which. The first ones are what whole characters fold out to.
    const dir = join(root, 'fold')
    mkdirSync(dir)
    const misses: string[] = []
    let same = 0
    const make = (c: string): void => {
      const file = join(dir, `x${c}y`)
      try {
        writeFileSync(file, c, { flag: 'wx' })
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') return // a character the volume doesn't take
        const first = fs.readFileSync(file, 'utf8')
        same++
        if (foldMac(first) !== foldMac(c)) misses.push(`${c.codePointAt(0)?.toString(16)} opens ${first}`)
      }
    }
    for (const c of ['', 'ss', 'ff', 'fi', 'fl', 'ffi', 'ffl', 'st', 'i']) make(c)
    for (let n = 0x21; n < 0x20000; n++) {
      const c = String.fromCodePoint(n)
      if (c === '/' || c === 'i' || /[\p{Cs}\p{Co}\p{Cn}]/u.test(c)) continue
      if (c.normalize('NFKD') !== c || c.toLowerCase() !== c || c.toUpperCase() !== c || /[\p{M}\p{Default_Ignorable_Code_Point}]/u.test(c)) make(c)
    }
    expect(misses).toEqual([])
    expect(same).toBeGreaterThan(1_000) // a volume that tells cases apart would prove nothing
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
    const handlers = new Map<string, Handler>()
    let setLevel: ((args: string, ctx: unknown) => Promise<void>) | undefined
    opmPermissions({
      on: (name: string, h: Handler) => void handlers.set(name, h),
      registerCommand: (_n: string, o: { handler: typeof setLevel }) => void (setLevel = o.handler)
    } as unknown as ExtensionAPI)
    const select = vi.fn(answer)
    const ctx = { cwd, hasUI: true, ui: { select, notify: vi.fn() } }
    await setLevel!(level, ctx)
    // A step of one call, which ends.
    const call: Gate['call'] = async (toolName, input) => {
      const result = await handlers.get('tool_call')!({ type: 'tool_call', toolCallId: 't', toolName, input } as ToolCallEvent, ctx)
      void handlers.get('tool_execution_end')!({ type: 'tool_execution_end', toolCallId: 't', toolName } as unknown as ToolCallEvent, ctx)
      return result
    }
    return { call, select }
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
  beforeEach(() => setTable(() => TABLE))
  afterEach(() => {
    vi.useRealTimers()
    setTable(realRead)
  })

  const spies = (): Mock[] => [...SPIED.map((k) => fs[k] as unknown as Mock), fs.realpathSync.native as unknown as Mock]
  const follows = new Set<unknown>(['readdirSync', 'statSync', 'openSync', 'readFileSync', 'realpathSync'].map((k) => fs[k as 'statSync']))
  /** The paths the gate gave to fs that are on a "share", spelled out or through one of `links` (paths of links to one). */
  function touched(links: string[]): string[] {
    const shares = ['/net', '/network', '/home', '/volumes/my share', '/volumes/business', '/volumes/ssh', '/.vol', '/.nofollow', '/.resolve', foldMac(mounted)]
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
    ['a share mounted elsewhere', join(mounted, 'dir')],
    ['a share spelled with \u1e9e', '/Volumes/Busine\u1e9e'],
    ['a share through /System/Volumes/Data', '/System/Volumes/Data/Volumes/My Share']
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
    const cwd = tree({ l: { to: '/Volumes/Disk Image/x' }, tmp: { to: '/tmp' }, near: { to: join(root, 't0') }, 'sub/a': '' })
    for (const path of ['/Volumes/Disk Image', '/Volumes/Disk Image/x', '/Volumes/My Share 2/x', '/network-notes', '/nets/x', 'l', 'l/x', 'near', 'sub', `${root}//t0`, '']) {
      await runs(ALL, { path }, cwd)
    }
    await runs(['read'], { path: 'tmp/x' }, cwd)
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

  // Shares mounted on folders that rg and fd open on their own. The folder is local and has content, so a touch shows.
  describe.each(['.', 'vendor/lib', 'src'])('a share mounted on git’s folders, search in %s', (path) => {
    const at = path === 'src' ? '' : `${path}/`
    it.each([
      ['.git', '.git'],
      ['.git/info', '.git'],
      ['.git/info/exclude', '.git'],
      ['gd', 'file'],
      ['gd/info', 'file'],
      ['gd/info/exclude', 'file'],
      ['common', 'file'],
      ['common/info', 'file']
    ])('%s (.git is a %s)', async (point, git) => {
      const next = join(root, `t${folders}`, at)
      const cwd = tree({
        'src/a.ts': '', 'vendor/lib/a.ts': '',
        ...(git === '.git' ? { [`${at}.git/info/exclude`]: 'x\n' } : { [`${at}.git`]: `gitdir: ${join(next, 'gd')}\n`, [`${at}gd/info/exclude`]: 'x\n', [`${at}gd/commondir`]: '../common\n', [`${at}common/info/exclude`]: 'x\n' })
      })
      const share = join(cwd, at, point)
      setTable(() => `${TABLE}//h/s on ${share} (smbfs, nodev)\n`)
      await asks(SEARCH, { path }, cwd, [join(at, point)])
    })
  })

  it('a walk that would reach a share through /System/Volumes/Data asks before it reads a folder', async () => {
    for (const path of ['/System', '/System/Volumes', '/system/volumes/data', '/']) {
      await asks(SEARCH, { path }, tree({}))
      expect((fs.readdirSync as unknown as Mock).mock.calls.filter(([p]) => /^\/system\/volumes/i.test(String(p)))).toEqual([])
    }
  })
  it('a share mounted in the middle of a check is not touched, and asks', async () => {
    const actual = await vi.importActual<typeof import('node:fs')>('node:fs')
    const top = tree({ 'a/b/c': '', 'z/y': '' })
    /** Mounts `share` the moment the gate makes the call `spy` for `at`. */
    const midway = async (spy: Mock, real: unknown, at: string, share: string, tool: string, path: string): Promise<string> => {
      let mountedNow = false
      setTable(() => (mountedNow ? `${TABLE}//h/s on ${share} (smbfs)\n` : TABLE))
      spy.mockImplementation((p: string, ...rest: unknown[]) => {
        const result: unknown = (real as (...a: unknown[]) => unknown)(p, ...rest)
        if (p === at && !mountedNow) {
          mountedNow = true
          forgetMounts()
          for (const s of spies()) s.mockClear()
        }
        return result
      })
      try {
        const got = await outcome('ask', tool, { path }, top)
        expect(mountedNow).toBe(true)
        expect(touched([share])).toEqual([])
        return got
      } finally {
        spy.mockImplementation(real as () => unknown)
      }
    }
    const readdir = fs.readdirSync as unknown as Mock
    const realpath = fs.realpathSync.native as unknown as Mock
    expect(await midway(readdir, actual.readdirSync, join(top, 'a'), join(top, 'a', 'b'), 'grep', '.')).toBe('ask')
    expect(await midway(realpath, actual.realpathSync.native, join(top, 'a'), join(top, 'a'), 'ls', 'a')).toBe('ask')
    expect(await midway(realpath, actual.realpathSync.native, join(top, 'a'), join(top, 'a'), 'find', 'a')).toBe('ask')
  })
  it('a link whose target is not text asks: the kernel follows its bytes, which a string can’t hold', async () => {
    const cwd = tree({})
    symlinkSync(Buffer.from('/Volumes/Disk Image/\xff', 'latin1'), join(cwd, 'l'))
    await asks(ALL, { path: 'l' }, cwd)
  })
  it('localPath, the one way to the file system, gives a local path without links or throws', () => {
    const cwd = tree({ 'a/b': '', l: { to: 'a' }, s: { to: '/net/h' }, loop: { to: 'loop' } })
    expect(localPath(join(cwd, 'l', 'b'))).toBe(join(cwd, 'a', 'b'))
    for (const path of [join(cwd, 's'), join(cwd, 's/x'), join(cwd, 'loop'), '//h/s', '/Volumes/My Share']) expect(() => localPath(path)).toThrow(NetworkPathError)
    expect(() => localPath('/Volumes/My Share', true)).toThrow(NetworkPathError)
  })
  it('nothing in the gate reaches the file system around localPath', () => {
    // What each file imports, so no other module or alias gets by, and every mention of an fs function in it. In
    // opm-permissions.ts those are the three wrappers and the Windows code after its `if (isMac) return`; in
    // opm-mac-paths.ts, walkMac and realMac, which check each name before they look at it.
    const allowed: Record<string, { imports: string[]; uses: string[] }> = {
      'opm-permissions.ts': {
        imports: ['./opm-mac-paths', '@earendil-works/pi-coding-agent', 'node:fs', 'node:os', 'node:path', 'node:url'],
        uses: [
          'const readDir = (dir: string, real = false): Dirent[] => readdirSync(isMac ? localPath(dir, real) : dir, { withFileTypes: true })',
          "const readText = (file: string, real = false): string => readFileSync(isMac ? localPath(file, real) : file, 'utf8')",
          'const statOf = (p: string): Stats | undefined => statSync(isMac ? localPath(p) : p, { throwIfNoEntry: false })',
          'return readlinkSync(p)', 'return lstatSync(p)', 'readlinkSync(p)', 'return realpathSync.native(p)'
        ]
      },
      'opm-mac-paths.ts': {
        imports: ['node:child_process', 'node:fs', 'node:path'],
        uses: ['if (lstatSync(next).isSymbolicLink()) {', 'const target = readlinkSync(next)', 'return posix.join(realpathSync.native(p), rest)']
      }
    }
    for (const [file, { imports, uses }] of Object.entries(allowed)) {
      const source = fs.readFileSync(join(__dirname, file), 'utf8')
      expect([...source.matchAll(/\bfrom '([^']+)'/g)].map((m) => m[1]).sort()).toEqual(imports)
      expect(source).not.toMatch(/\bimport\s*\(|\bimport\s*['"]|\brequire\b|getBuiltinModule|\bfrom "/)
      const [statement, list] = /^import \{([^}]*)\} from 'node:fs'$/m.exec(source) ?? []
      const names = (list ?? '').split(',').map((n) => n.trim()).filter((n) => !n.startsWith('type '))
      for (const name of names) expect(name).toMatch(/^\w+Sync$/) // no alias, no async fs
      const mentions = source.replace(statement ?? '', '').split('\n').filter((l) => names.some((n) => new RegExp(`\\b${n}\\b`).test(l)))
      expect(mentions.map((l) => l.trim())).toEqual(uses)
    }
  })

  describe('when the mount table can’t be read', () => {
    it.each(['throws', 'is empty'])('every path asks, for edits too, and nothing is touched: it %s', async (how) => {
      const cwd = tree({ l: { to: '/Volumes/Disk Image' }, 'sub/a': '' })
      setTable(() => {
        if (how === 'throws') throw new Error('ETIMEDOUT')
        return ''
      })
      for (const path of ['/Volumes/Disk Image', 'l/x', '/net/x', 'sub', 'sub/a', '', '/']) {
        await asks(ALL, { path }, cwd)
        for (const spy of spies()) expect(spy.mock.calls.filter(([p]) => String(p).startsWith('/'))).toEqual([])
      }
      expect(await outcome('auto-edit', 'write', { path: 'sub/a' }, cwd)).toBe('ask')
    })
  })

  it('the table is read at most every 5 s, and again after bash', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const read = vi.fn(() => TABLE)
    const g = await gate('ask', tree({}), async () => 'Allow once')
    setTable(read)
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
    it('one scan serves a folder typed in another case', async () => {
      const cwd = tree({ 'Sub/in/a': '' })
      const g = await gate('auto-edit', cwd)
      const scans = (): number => (fs.readdirSync as unknown as Mock).mock.calls.filter(([p]) => String(p) === join(cwd, 'Sub', 'in')).length
      for (const spy of spies()) spy.mockClear()
      await g.call('grep', { pattern: 'x', path: 'Sub' })
      await g.call('grep', { pattern: 'x', path: 'SUB' })
      expect(scans()).toBe(1)
    })
    it.each([
      ['a linked .git file', { '.git': { to: '../ptr' } }, 'ptr', 'gitdir: /net/host.invalid/wt\n'],
      ['a linked commondir', { '.git': 'gitdir: ../wt\n', '../wt/commondir': { to: '../cd.txt' }, '../wt/HEAD': '' }, 'cd.txt', '/net/host.invalid/c\n'],
      ['a commondir that was missing', { '.git': 'gitdir: ../wt\n', '../wt/HEAD': '' }, 'wt/commondir', '/net/host.invalid/c\n'],
      ['a gitdir that was missing', { '.git': 'gitdir: ../wt\n' }, 'wt/commondir', '/net/host.invalid/c\n'],
      ['a linked ignore file', { '.gitignore': 'vendor\n', '.ignore': 'x\n', 'vendor/.git': 'gitdir: /net/h/wt\n', '../notes': { to: 'sub/.ignore' } }, 'notes', '!vendor\n']
    ])('a write to what the scan followed drops it: %s', async (_name, files, path, text) => {
      const cwd = tree({ 'sub/a.ts': '', '.git/HEAD': '', ...Object.fromEntries(Object.entries(files).map(([n, what]) => [join('sub', n), what as string | { to: string }])) })
      const g = await gate('auto-edit', cwd)
      for (const tool of SEARCH) expect(await g.call(tool, { pattern: 'x', path: '.' })).toBeUndefined()
      expect(await g.call('write', { path })).toBeUndefined()
      mkdirSync(dirname(join(cwd, path)), { recursive: true })
      writeFileSync(join(cwd, path), text)
      expect(g.select).not.toHaveBeenCalled()
      for (const tool of SEARCH) await g.call(tool, { pattern: 'x', path: '.' })
      expect(g.select).toHaveBeenCalledTimes(2)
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
    it('the parents of the session’s folder count too: ripgrep reads them up to the root', async () => {
      await asks(SEARCH, { path: '.' }, join(tree({ '.git': bad, 'cwd/a.ts': '' }), 'cwd'))
      await runs(SEARCH, { path: '.' }, join(tree({ '.git/HEAD': '', 'cwd/a.ts': '' }), 'cwd'))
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
