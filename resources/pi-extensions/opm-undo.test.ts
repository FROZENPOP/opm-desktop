import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import opmUndo, { MESSAGE_TYPE, NOT_COVERED, sweep } from './opm-undo'

// The extension's writeFile, with a switch that makes the next saved copy fail after 3 bytes (disk full).
const disk = vi.hoisted(() => ({ failNextCopy: false }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...fs,
    writeFile: async (path: string, data: Buffer): Promise<void> => {
      if (disk.failNextCopy && path.endsWith('.part')) {
        disk.failNextCopy = false
        await fs.writeFile(path, data.subarray(0, 3))
        throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
      }
      await fs.writeFile(path, data)
    }
  }
})

type Handler = (event: unknown, ctx: unknown) => unknown
type Command = { handler: (args: string, ctx: unknown) => Promise<void> }

let cwd: string
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'opm-undo-test-'))
})
afterEach(() => {
  rmSync(cwd, { recursive: true, force: true })
  rmSync(join(tmpdir(), 'opm-undo', String(process.pid)), { recursive: true, force: true }) // this test process's checkpoints
})

type Fn = ReturnType<typeof vi.fn>
interface Fake {
  notify: Fn
  confirm: Fn
  sendMessage: Fn
  /** Like Pi: when a tool_call handler throws, the tool is blocked (no write, no tool_result); returns that error. */
  edit: (path: string, content: string, isError?: boolean, onDisk?: string) => Promise<unknown>
  write: (path: string, content: string) => Promise<unknown>
  settle: () => Promise<void>
  commands: Map<string, Command>
  undo: (name?: string) => Promise<void>
  setIdle: (v: boolean) => void
  setAnswer: (v: boolean) => void
}

/** Loads the extension into a fake ExtensionAPI; `edit`/`write` simulate Pi's tools (tool_call, the write, tool_result). */
function load(): Fake {
  const handlers: Record<string, Handler> = {}
  const commands = new Map<string, Command>()
  const sendMessage = vi.fn()
  const pi = {
    on: (name: string, h: Handler) => void (handlers[name] = h),
    registerCommand: (name: string, c: Command) => void commands.set(name, c),
    sendMessage
  }
  opmUndo(pi as unknown as ExtensionAPI)
  const notify = vi.fn()
  let idle = true
  let answer = true
  const confirm = vi.fn(async () => answer)
  const ctx = { cwd, isIdle: () => idle, ui: { notify, confirm }, hasUI: true }

  const tool = async (toolName: 'edit' | 'write', path: string, content: string, isError = false, onDisk = path): Promise<unknown> => {
    const input = { path, content }
    try {
      await handlers.tool_call({ type: 'tool_call', toolCallId: 't', toolName, input }, ctx)
    } catch (e) {
      return e
    }
    if (!isError) writeFileSync(join(cwd, onDisk), content)
    await handlers.tool_result({ type: 'tool_result', toolCallId: 't', toolName, input, content: [], isError }, ctx)
    return undefined
  }
  return {
    notify,
    confirm,
    sendMessage,
    edit: (p: string, c: string, isError?: boolean, onDisk?: string) => tool('edit', p, c, isError, onDisk),
    write: (p: string, c: string) => tool('write', p, c),
    settle: async () => void (await handlers.agent_settled({ type: 'agent_settled', aborted: false }, ctx)),
    commands,
    undo: async (name = 'opm-undo') => commands.get(name)!.handler('', ctx),
    setIdle: (v: boolean) => void (idle = v),
    setAnswer: (v: boolean) => void (answer = v)
  }
}

const file = (p: string): string => readFileSync(join(cwd, p), 'utf8')
const put = (p: string, text: string): void => writeFileSync(join(cwd, p), text)
const lastText = (fn: ReturnType<typeof vi.fn>): string => String(fn.mock.calls.at(-1)?.[0])

describe('opm-undo', () => {
  it('registers /undo for the owner and keeps /opm-undo for the app, with one handler', async () => {
    const x = load()
    expect([...x.commands.keys()].sort()).toEqual(['opm-undo', 'undo'])
    expect(x.commands.get('undo')!.handler).toBe(x.commands.get('opm-undo')!.handler)
    put('a.txt', 'before')
    await x.edit('a.txt', 'after')
    await x.settle()
    await x.undo('undo')
    expect(file('a.txt')).toBe('before')
  })

  it('restores two edited files byte-for-byte and moves a created one to the removed folder', async () => {
    const x = load()
    // CRLF and a BOM: restored exactly, not re-encoded.
    const a = '﻿line 1\r\nline 2\r\n'
    put('a.txt', a)
    put('b.txt', 'bee\n')
    await x.edit('a.txt', 'broken')
    await x.edit('a.txt', 'broken twice')
    await x.write('b.txt', 'wrecked')
    await x.write('new.txt', 'created')
    mkdirSync(join(cwd, 'sub'))
    await x.write('sub/new.txt', 'created too') // same name: both kept in the removed folder
    await x.settle()

    await x.undo()
    const [title, message] = x.confirm.mock.calls[0] as unknown as [string, string]
    expect(title).toMatch(/undo/i)
    expect(message).toContain('- a.txt')
    expect(message).toContain('- b.txt')
    expect(message).toContain('- new.txt')
    expect(message).toContain(NOT_COVERED)

    expect(file('a.txt')).toBe(a)
    expect(readFileSync(join(cwd, 'a.txt')).equals(Buffer.from(a))).toBe(true)
    expect(file('b.txt')).toBe('bee\n')
    expect(existsSync(join(cwd, 'new.txt'))).toBe(false)
    expect(existsSync(join(cwd, 'sub', 'new.txt'))).toBe(false)

    const msg = x.sendMessage.mock.calls[0][0] as { customType: string; content: string; display: boolean }
    expect(msg.customType).toBe(MESSAGE_TYPE)
    expect(x.sendMessage.mock.calls[0][1]).toBeUndefined() // no triggerTurn: stored, no run starts
    expect(msg.content).toMatch(/Restored: a\.txt, b\.txt/)
    const removedLine = msg.content.split('\n').find((l) => l.startsWith('Removed'))!
    expect(removedLine).toContain('new.txt')
    const dir = removedLine.match(/moved to (.*)\):/)![1]
    expect(dir).toBe(join(tmpdir(), 'opm-undo', `removed-${process.pid}-${dir.split('-').at(-1)}`))
    expect(dir.split('-').at(-1)).toMatch(/^\d+$/)
    expect(readFileSync(join(dir, 'new.txt'), 'utf8')).toBe('created')
    expect(readFileSync(join(dir, 'sub', 'new.txt'), 'utf8')).toBe('created too')
    rmSync(dir, { recursive: true, force: true })
    expect(lastText(x.notify)).toMatch(/a\.txt, b\.txt/)
    expect(lastText(x.notify)).toContain('new.txt')

    // Undone: a second undo has nothing left.
    await x.undo()
    expect(lastText(x.notify)).toMatch(/Nothing to undo/)
  })

  it('skips and lists a file changed after the run', async () => {
    const x = load()
    put('a.txt', 'a0')
    put('b.txt', 'b0')
    await x.edit('a.txt', 'a1')
    await x.edit('b.txt', 'b1')
    await x.settle()
    put('b.txt', 'b2 by hand')
    await x.undo()
    expect(file('a.txt')).toBe('a0')
    expect(file('b.txt')).toBe('b2 by hand')
    const content = (x.sendMessage.mock.calls[0][0] as { content: string }).content
    expect(content).toMatch(/Skipped \(changed since the run.*\): b\.txt/)
    expect(lastText(x.notify)).toMatch(/Skipped.*b\.txt/)
  })

  it('changes nothing when the confirm is cancelled', async () => {
    const x = load()
    put('a.txt', 'a0')
    await x.edit('a.txt', 'a1')
    await x.write('c.txt', 'c1')
    await x.settle()
    x.setAnswer(false)
    await x.undo()
    expect(file('a.txt')).toBe('a1')
    expect(file('c.txt')).toBe('c1')
    expect(x.sendMessage).not.toHaveBeenCalled()
    expect(x.notify).not.toHaveBeenCalled()
  })

  it('a second run with edits replaces the checkpoint; a run without edits keeps it', async () => {
    const x = load()
    put('a.txt', 'a0')
    put('b.txt', 'b0')
    await x.edit('a.txt', 'a1')
    await x.settle()
    await x.edit('b.txt', 'b1')
    await x.settle()
    await x.settle() // a run with no edits
    await x.edit('b.txt', 'nope', true) // and one whose only edit failed
    await x.settle()
    await x.undo()
    const message = (x.confirm.mock.calls[0] as unknown as [string, string])[1]
    expect(message).toContain('b.txt')
    expect(message).not.toContain('a.txt')
    expect(file('b.txt')).toBe('b0')
    expect(file('a.txt')).toBe('a1')
  })

  it('resolves paths as Pi does: relative to cwd, a leading @ stripped', async () => {
    const x = load()
    put('a.txt', 'a0')
    await x.edit('@a.txt', 'a1', false, 'a.txt') // Pi's tool writes a.txt
    await x.settle()
    await x.undo()
    expect(file('a.txt')).toBe('a0')
  })

  it('a failed copy blocks the edit, is not kept, and the next edit of the path saves it again', async () => {
    const x = load()
    put('a.txt', 'ORIGINAL CONTENT')
    disk.failNextCopy = true
    const err = await x.edit('a.txt', 'never written')
    expect(String(err)).toMatch(/could not save a copy of a\.txt.*ENOSPC/)
    expect(file('a.txt')).toBe('ORIGINAL CONTENT')
    await x.edit('a.txt', 'wrecked') // the retry
    await x.settle()
    await x.undo()
    expect(file('a.txt')).toBe('ORIGINAL CONTENT')
    expect((x.sendMessage.mock.calls[0][0] as { content: string }).content).toMatch(/Restored: a\.txt/)
    // No partial copy left behind in the checkpoint folders.
    const root = join(tmpdir(), 'opm-undo', String(process.pid))
    const left = existsSync(root) ? readdirSync(root, { recursive: true }).map(String) : []
    expect(left.filter((f) => f.endsWith('.part'))).toEqual([])
  })

  it('a confirm answered after a newer run changed files undoes nothing and keeps the newer checkpoint', async () => {
    const x = load()
    put('a.txt', 'a0')
    put('b.txt', 'b0')
    await x.edit('a.txt', 'a1')
    await x.settle()
    x.confirm.mockImplementationOnce(async () => {
      await x.edit('b.txt', 'b1') // a newer run while the card waits
      await x.settle()
      return true
    })
    await x.undo()
    expect(file('a.txt')).toBe('a1')
    expect(x.sendMessage).not.toHaveBeenCalled()
    expect(lastText(x.notify)).toMatch(/Nothing was undone/)
    await x.undo()
    expect(file('b.txt')).toBe('b0')
    expect(file('a.txt')).toBe('a1')
  })

  /** Opens an undo card that waits until the returned answer function is called. */
  const pending = (x: Fake): { done: Promise<void>; answer: (v: boolean) => void } => {
    let answer!: (v: boolean) => void
    x.confirm.mockImplementationOnce(() => new Promise<boolean>((r) => (answer = r)))
    return { done: x.undo(), answer: (v) => answer(v) }
  }

  it('a second card for a run another card already undid says nothing is left and changes no file', async () => {
    const x = load()
    put('a.txt', 'a0')
    await x.edit('a.txt', 'a1')
    await x.settle()
    const first = pending(x)
    const second = pending(x)
    first.answer(true)
    await first.done
    expect(file('a.txt')).toBe('a0')
    put('a.txt', 'a2') // the person edits it again; the second card must not touch it
    second.answer(true)
    await second.done
    expect(file('a.txt')).toBe('a2')
    expect(x.sendMessage).toHaveBeenCalledTimes(1)
    expect(lastText(x.notify)).toBe('Nothing left to undo: the last run was already undone.')
    expect(x.notify.mock.calls.at(-1)?.[1]).toBe('info')
  })

  it('a card answered after another card undid the run and a newer run edited still warns and touches nothing', async () => {
    const x = load()
    put('a.txt', 'a0')
    put('b.txt', 'b0')
    await x.edit('a.txt', 'a1')
    await x.settle()
    const first = pending(x)
    const second = pending(x)
    first.answer(true)
    await first.done
    expect(file('a.txt')).toBe('a0')
    await x.edit('b.txt', 'b1') // a newer run while the second card waits
    await x.settle()
    second.answer(true)
    await second.done
    expect(file('b.txt')).toBe('b1')
    expect(file('a.txt')).toBe('a0')
    expect(lastText(x.notify)).toMatch(/Nothing was undone: another run changed files/)
  })

  it('sweeps checkpoint folders of Pi processes that are gone, never removed-* or a live one', async () => {
    const base = mkdtempSync(join(tmpdir(), 'opm-undo-sweep-'))
    try {
      const dead = '2147483646' // no such pid
      for (const d of [dead, String(process.pid), String(process.ppid), `removed-${dead}-1`]) mkdirSync(join(base, d, 'run-x'), { recursive: true })
      await sweep(base)
      expect(readdirSync(base).sort()).toEqual([String(process.pid), String(process.ppid), `removed-${dead}-1`].sort())
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  it('refuses while a run is going and when there is nothing to undo', async () => {
    const x = load()
    await x.undo()
    expect(lastText(x.notify)).toMatch(/Nothing to undo/)
    put('a.txt', 'a0')
    await x.edit('a.txt', 'a1')
    x.setIdle(false)
    await x.undo()
    expect(lastText(x.notify)).toMatch(/while a run is going/)
    expect(x.confirm).not.toHaveBeenCalled()
    expect(file('a.txt')).toBe('a1')
  })
})
