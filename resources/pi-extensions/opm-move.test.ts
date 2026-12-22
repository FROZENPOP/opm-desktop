import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { MOUNT_TABLE, forgetMounts } from './opm-mac-paths'
import { moveSession } from './opm-move'

const dir = mkdtempSync(join(tmpdir(), 'opm-move-'))
afterEach(() => vi.restoreAllMocks())
process.on('exit', () => rmSync(dir, { recursive: true, force: true }))

const ctx = (answer: boolean, hasUI = true): never => ({ cwd: tmpdir(), hasUI, ui: { confirm: vi.fn(async () => answer) } }) as never

describe('move_session', () => {
  it('asks the user and names the folder in details.moveTo only when they agree', async () => {
    const yes = ctx(true)
    expect((await moveSession(dir, yes)).details).toEqual({ moveTo: dir })
    expect((yes as { ui: { confirm: ReturnType<typeof vi.fn> } }).ui.confirm).toHaveBeenCalledOnce()
    const no = await moveSession(dir, ctx(false))
    expect(no.details).toEqual({})
    expect(no.content[0].text).toContain('declined')
  })

  it('refuses a missing folder, the current folder, and a Pi with no way to ask, without asking', async () => {
    const c = ctx(true)
    expect((await moveSession(join(dir, 'nope'), c)).details).toEqual({})
    expect((await moveSession('.', c)).content[0].text).toContain('already runs')
    expect((await moveSession(dir, ctx(true, false))).details).toEqual({})
    expect((await moveSession('\\\\host\\share', c)).content[0].text).toContain('network')
    expect((c as { ui: { confirm: ReturnType<typeof vi.fn> } }).ui.confirm).not.toHaveBeenCalled()
  })

  describe.skipIf(process.platform !== 'darwin')('macOS', () => {
    // A local folder that a made-up mount table calls a share.
    const share = join(dir, 'share')
    beforeAll(() => {
      mkdirSync(share)
      symlinkSync(share, join(dir, 'link'))
    })
    const realRead = MOUNT_TABLE.read
    beforeEach(() => {
      const point = realpathSync.native(share)
      MOUNT_TABLE.read = () => `/dev/d on / (apfs, local)\n//h/s on ${point} (smbfs, nodev)\n`
      forgetMounts()
    })
    afterEach(() => {
      MOUNT_TABLE.read = realRead
      forgetMounts()
    })
    it('refuses a path that starts with two slashes or backslashes, without asking', async () => {
      for (const path of ['//host.invalid/share', '\\\\host.invalid\\share', 'file:////host.invalid/share']) {
        const c = ctx(true)
        const r = await moveSession(path, c)
        expect(r.details).toEqual({})
        expect(r.content[0].text).toMatch(/is a network path.*\/Volumes/)
        expect((c as { ui: { confirm: ReturnType<typeof vi.fn> } }).ui.confirm).not.toHaveBeenCalled()
      }
    })
    it('may move to a mounted share, and asks the user before it looks at it', async () => {
      for (const to of [share, join(dir, 'link')]) {
        expect((await moveSession(to, ctx(true))).details).toEqual({ moveTo: to })
        expect((await moveSession(to, ctx(false))).details).toEqual({})
        expect((await moveSession(to, ctx(true, false))).details).toEqual({})
      }
      const c = ctx(true)
      expect((await moveSession(join(share, 'nope'), c)).content[0].text).toContain('not an existing folder')
      expect((c as { ui: { confirm: ReturnType<typeof vi.fn> } }).ui.confirm).toHaveBeenCalledOnce()
    })
  })
})
