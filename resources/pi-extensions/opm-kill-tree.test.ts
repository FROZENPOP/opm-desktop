import * as childProcess from 'node:child_process'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { killMacTree, processTree } from './opm-kill-tree'

vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>()
  return { ...real, execFile: vi.fn(real.execFile) }
})
afterEach(() => vi.restoreAllMocks())

describe('processTree', () => {
  it('finds every descendant, however the list is ordered, and nothing else', () => {
    const ps = '    1     0\n  40    30\n  30    20\n  21    10\n  20    10\n  10     1\n  99     1\n 100    99\nnoise\n'
    expect(processTree(ps, 10).sort((a, b) => a - b)).toEqual([10, 20, 21, 30, 40])
    expect(processTree(ps, 7)).toEqual([7])
    expect(processTree('  0     0\n  5     0\n', 0)).toEqual([0, 5]) // pid 0 is its own parent
  })
})

describe.skipIf(process.platform !== 'darwin')('killMacTree', () => {
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  /** A shell with a child, and a grandchild in a session and process group of its own; gives all three pids. */
  async function family(): Promise<number[]> {
    const grandchild = `require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1e3)'],{detached:true,stdio:'ignore'})`
    const script = `const g=${grandchild};console.log(process.pid,g.pid);setInterval(()=>{},1e3)`
    const shell = spawn('/bin/sh', ['-c', `"$NODE" -e "$SCRIPT"; true`], { env: { NODE: process.execPath, SCRIPT: script }, stdio: ['ignore', 'pipe', 'inherit'] })
    const [line] = (await once(shell.stdout, 'data')) as [Buffer]
    return [shell.pid ?? 0, ...String(line).trim().split(' ').map(Number)]
  }

  it('kills the process, its child and a grandchild in its own process group', async () => {
    const pids = await family()
    expect(pids.map(alive)).toEqual([true, true, true])
    expect(await killMacTree(pids[0])).toBe('')
    await expect.poll(() => pids.filter(alive)).toEqual([])
  })
  it('says so when the processes can’t be listed, and still kills the one it knows', async () => {
    const pids = await family()
    vi.mocked(childProcess.execFile).mockImplementationOnce(((_f: string, _a: string[], _o: object, done: (e: Error) => void) => done(new Error('spawn EAGAIN'))) as never)
    expect(await killMacTree(pids[0])).toBe('could not list its child processes (spawn EAGAIN)')
    await expect.poll(() => alive(pids[0])).toBe(false)
    for (const pid of pids.slice(1)) process.kill(pid, 'SIGKILL')
  })
  it('refuses 0, 1, negative ids, its own process and its parents, says so, and signals nothing', async () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true)
    for (const pid of [0, 1, -1, -process.pid, 1.5, NaN]) expect(await killMacTree(pid)).toBe(`refused: ${pid} is not the id of one ordinary process`)
    for (const pid of [process.pid, process.ppid]) expect(await killMacTree(pid)).toBe(`refused: process ${pid} is OPM Desktop's own`)
    // A process further up: its tree holds this one.
    vi.mocked(childProcess.execFile).mockImplementationOnce(((_f: string, _a: string[], _o: object, done: (e: null, out: string) => void) => done(null, `4242 1\n4243 4242\n${process.pid} 4243\n`)) as never)
    expect(await killMacTree(4242)).toBe('refused: process 4242 is a parent of this one')
    expect(kill).not.toHaveBeenCalled()
  })
  it('is quiet about a process that is already gone', async () => {
    const child = spawn('/usr/bin/true')
    await once(child, 'exit')
    expect(await killMacTree(child.pid ?? 0)).toBe('')
  })
})
