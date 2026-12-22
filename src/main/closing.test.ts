// Quitting while a Pi is still closing, with the real ipc.ts, PiProcess and child processes: only Electron is mocked.
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { WebContents } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Channels } from '../shared/ipc'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({
  app: {},
  BrowserWindow: class {},
  clipboard: {},
  dialog: {},
  shell: {},
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn) }
}))

const { closeAll, closeAllWhenRendererResets, openCount, registerIpc } = await import('./ipc')
registerIpc(() => null)

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

let dir: string
let pid: number
let key: string
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'opm-closing-'))
  // The fake Pi, except that it never exits: it answers, but ignores its stdin ending.
  const stubborn = join(dir, 'stubborn.mjs')
  const fake = pathToFileURL(resolve('test/fake-pi/fake-pi.mjs')).href
  writeFileSync(stubborn, `process.exit = () => {}\nsetInterval(() => {}, 1 << 30)\nawait import(${JSON.stringify(fake)})\n`)
  vi.stubEnv('OPM_PI_BIN', `node "${stubborn}"`)
  vi.stubEnv('FAKE_PI_PID_FILE', join(dir, 'pid'))
  key = ((await handlers.get(Channels.open)!({}, { cwd: dir })) as { key: string }).key
  pid = Number(readFileSync(join(dir, 'pid'), 'utf8'))
  expect([openCount(), alive(pid)]).toEqual([1, true])
}, 20_000)
afterEach(() => {
  vi.unstubAllEnvs()
  if (alive(pid)) process.kill(pid, 'SIGKILL')
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

/** What before-quit does: it holds the quit while openCount() isn't 0, and waits for closeAll. */
async function quit(): Promise<void> {
  expect(openCount()).toBe(1)
  const t = Date.now()
  await closeAll()
  expect(Date.now() - t).toBeLessThan(11_000)
  expect(openCount()).toBe(0)
  await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 2000 })
}

it('a session closed just before quitting: quitting waits until its Pi is gone', async () => {
  const closed = handlers.get(Channels.close)!({}, key)
  await quit()
  await closed
}, 20_000)

it('a page that crashed just before quitting: quitting waits until its Pi is gone', async () => {
  const contents = new EventEmitter()
  closeAllWhenRendererResets(contents as unknown as WebContents)
  contents.emit('render-process-gone')
  await quit()
}, 20_000)
