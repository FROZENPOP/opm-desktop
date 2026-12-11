import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
})
