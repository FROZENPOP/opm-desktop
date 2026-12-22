// Kills a process and everything it started on macOS: the subagents' helpers and the render browser.
// Contract: ARCHITECTURE.md, v12 "mac-ext". Node built-ins only.
import { execFile } from 'node:child_process'

/** `root` and every process below it, from the output of `ps -axo pid=,ppid=`. */
export function processTree(ps: string, root: number): number[] {
  const children = new Map<number, number[]>()
  for (const line of ps.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(line)
    if (m) children.set(Number(m[2]), [...(children.get(Number(m[2])) ?? []), Number(m[1])])
  }
  const tree = new Set([root]) // a Set also visits what is added while it is walked
  for (const pid of tree) for (const child of children.get(pid) ?? []) tree.add(child)
  return [...tree]
}

const listProcesses = (): Promise<string> =>
  new Promise((resolve, reject) =>
    execFile('/bin/ps', ['-axo', 'pid=,ppid='], { timeout: 5_000, maxBuffer: 16 * 1024 * 1024 }, (err, out) => (err ? reject(err) : resolve(out)))
  )

/** Why `pid` is not one this may signal: 0 and negatives name whole process groups, 1 is launchd, and the rest is this process. */
function refusal(pid: number): string | undefined {
  if (!Number.isInteger(pid) || pid <= 1) return `refused: ${pid} is not the id of one ordinary process`
  if (pid === process.pid || pid === process.ppid) return `refused: process ${pid} is OPM Desktop's own`
  return undefined
}

/** Sends a signal. Gives why it failed, or undefined when it worked or the process is already gone. */
function send(pid: number, signal: NodeJS.Signals): string | undefined {
  try {
    process.kill(pid, signal)
    return undefined
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ESRCH' ? undefined : `process ${pid}: ${(e as Error).message}`
  }
}

/**
 * Kills `pid` and every descendant, whatever process group it is in. Resolves to why that failed, or '' when it worked.
 * The tree is read before anything is killed, since an orphan no longer says whose child it was. Each process is
 * stopped first and the list read again, until it holds nothing new, so none can start a child in between.
 */
export async function killMacTree(pid: number): Promise<string> {
  const refused = refusal(pid)
  if (refused) return refused
  const stopped = new Set<number>()
  const problems: string[] = []
  try {
    for (let round = 0; round < 10; round++) {
      const tree = processTree(await listProcesses(), pid)
      if (round === 0 && tree.includes(process.pid)) return `refused: process ${pid} is a parent of this one`
      const found = tree.filter((p) => !stopped.has(p) && refusal(p) === undefined)
      if (found.length === 0) break
      for (const p of found) {
        stopped.add(p)
        send(p, 'SIGSTOP')
      }
    }
  } catch (e) {
    problems.push(`could not list its child processes (${(e as Error).message})`)
    stopped.add(pid)
  }
  for (const p of stopped) {
    const why = send(p, 'SIGKILL')
    if (why) problems.push(why)
  }
  return problems.join('; ')
}
