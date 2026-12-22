import { spawn, type ChildProcess } from 'node:child_process'
import { homedir, userInfo } from 'node:os'
import { isAbsolute } from 'node:path'
import { killTree } from '../pi/pi-process'

const LIMIT_MS = 5000
/** Output kept while looking for the markers: far more than any PATH, and a shell that never stops printing can't fill memory. */
const KEEP = 256 * 1024
/** Constant: no user or model text. printenv prints PATH the same way under every shell (fish keeps it as a list). */
const COMMAND = 'echo __OPM_PATH_START__; /usr/bin/printenv PATH; echo __OPM_PATH_END__'
const MARKED = /__OPM_PATH_START__\r?\n(.*\/.*?)\r?\n__OPM_PATH_END__/

/** The login shell, from its start until it has exited. */
let running: ChildProcess | undefined

export const loginShellRunning = (): boolean => running !== undefined

/** Kills a login shell still running, with everything it started: quitting must not leave a hung one behind. */
export async function stopLoginShell(): Promise<void> {
  const child = running
  if (!child) return
  await killTree(child)
  if (running === child) running = undefined
}

/**
 * PATH as the user's login shell sets it, or undefined when the shell fails or hasn't printed it within `limitMs`.
 * Startup files may print anything around the markers. A shell still running at the limit is killed with its tree.
 */
export function askLoginShell(shell: string, limitMs = LIMIT_MS, env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  return new Promise((resolve) => {
    // A session of its own, so an interactive shell can't take over a terminal the app was started from; and no
    // oh-my-zsh update or tmux in a shell nobody sees.
    const child = spawn(shell, ['-ilc', COMMAND], {
      cwd: homedir(),
      env: { ...env, DISABLE_AUTO_UPDATE: 'true', ZSH_TMUX_AUTOSTART: 'false' },
      detached: true,
      stdio: ['ignore', 'pipe', 'ignore']
    })
    running = child
    child.on('exit', () => {
      if (running === child) running = undefined
    })
    const timer = setTimeout(() => {
      void killTree(child)
      resolve(undefined)
    }, limitMs)
    let out = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      out = (out + chunk).slice(-KEEP)
      // Now, not at close: a background program started by the shell can hold its output open.
      const found = MARKED.exec(out)
      if (found) resolve(found[1])
    })
    const failed = (): void => {
      clearTimeout(timer)
      resolve(undefined) // does nothing after a PATH was found
    }
    child.on('close', failed)
    child.on('error', () => {
      running = undefined
      failed()
    })
  })
}

/** `current` plus the folders Pi, node and whisper are usually in, those it lacks. */
export function fallbackPath(current: string | undefined, home = homedir()): string {
  const dirs = (current ?? '').split(':').filter(Boolean)
  const extra = ['/opt/homebrew/bin', '/usr/local/bin', `${home}/.local/bin`]
  return [...dirs, ...extra.filter((d) => !dirs.includes(d))].join(':')
}

/**
 * An app opened from Finder gets launchd's bare PATH, without Homebrew, npm or ~/.local/bin. The packaged Mac app
 * puts the login shell's PATH in `env.PATH` before it spawns anything, so Pi, node, git and whisper are found.
 */
export async function applyLoginPath(
  app: { isPackaged: boolean; platform?: NodeJS.Platform },
  env: NodeJS.ProcessEnv = process.env,
  ask: (shell: string) => Promise<string | undefined> = askLoginShell
): Promise<void> {
  if (!app.isPackaged || (app.platform ?? process.platform) !== 'darwin') return
  const shell = [env.SHELL, userInfo().shell].find((s) => s && isAbsolute(s)) ?? '/bin/zsh'
  env.PATH = (await ask(shell).catch(() => undefined)) ?? fallbackPath(env.PATH)
}
