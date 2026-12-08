import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import opmUndo, { MESSAGE_TYPE, NOT_COVERED } from './opm-undo'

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
  edit: (path: string, content: string, isError?: boolean) => Promise<void>
  write: (path: string, content: string) => Promise<void>
  settle: () => Promise<void>
  undo: () => Promise<void>
  setIdle: (v: boolean) => void
  setAnswer: (v: boolean) => void
}

/** Loads the extension into a fake ExtensionAPI; `edit`/`write` simulate Pi's tools (tool_call, the write, tool_result). */
function load(): Fake {
  const handlers: Record<string, Handler> = {}
  let command: Command | undefined
  const sendMessage = vi.fn()
  const pi = {
    on: (name: string, h: Handler) => void (handlers[name] = h),
    registerCommand: (name: string, c: Command) => void (name === 'opm-undo' && (command = c)),
    sendMessage
  }
  opmUndo(pi as unknown as ExtensionAPI)
  const notify = vi.fn()
  let idle = true
  let answer = true
  const confirm = vi.fn(async () => answer)
  const ctx = { cwd, isIdle: () => idle, ui: { notify, confirm }, hasUI: true }

  const tool = async (toolName: 'edit' | 'write', path: string, content: string, isError = false): Promise<void> => {
    const input = { path, content }
    await handlers.tool_call({ type: 'tool_call', toolCallId: 't', toolName, input }, ctx)
    if (!isError) writeFileSync(join(cwd, path), content)
    await handlers.tool_result({ type: 'tool_result', toolCallId: 't', toolName, input, content: [], isError }, ctx)
  }
  return {

    notify,
    confirm,
    sendMessage,
    edit: (p: string, c: string, isError?: boolean) => tool('edit', p, c, isError),
    write: (p: string, c: string) => tool('write', p, c),
    settle: async () => void (await handlers.agent_settled({ type: 'agent_settled', aborted: false }, ctx)),
    undo: async () => command!.handler('', ctx),
    setIdle: (v: boolean) => void (idle = v),
    setAnswer: (v: boolean) => void (answer = v)
  }
}

const file = (p: string): string => readFileSync(join(cwd, p), 'utf8')
const put = (p: string, text: string): void => writeFileSync(join(cwd, p), text)
const lastText = (fn: ReturnType<typeof vi.fn>): string => String(fn.mock.calls.at(-1)?.[0])

describe('opm-undo', () => {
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

    const msg = x.sendMessage.mock.calls[0][0] as { customType: string; content: string; display: boolean }
    expect(msg.customType).toBe(MESSAGE_TYPE)
    expect(x.sendMessage.mock.calls[0][1]).toBeUndefined() // no triggerTurn: stored, no run starts
    expect(msg.content).toMatch(/Restored: a\.txt, b\.txt/)
    const removedLine = msg.content.split('\n').find((l) => l.startsWith('Removed'))!
    expect(removedLine).toContain('new.txt')
    const dir = removedLine.match(/moved to (.*)\):/)![1]
    expect(dir).toMatch(/opm-undo[\\/]removed-\d+$/)
    expect(readdirSync(dir).map((f) => readFileSync(join(dir, f), 'utf8'))).toEqual(['created'])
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
    await x.edit('@a.txt', 'a1')
    await x.settle()
    await x.undo()
    expect(file('a.txt')).toBe('a0')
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
