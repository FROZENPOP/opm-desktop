// What the Environment tab shows about a session's folder: git state, Pi's version and the providers Pi knows.
import { exec, execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { EnvironmentInfo } from '../../shared/ipc'

const TIMEOUT_MS = 3000

/**
 * `git status --porcelain --branch` in cwd: branch and changed-file count, or undefined (not a repo, no git, slow).
 * core.fsmonitor is forced off: the repo's own config (which the model can write) could name any command there.
 * Git runs in the app's own folder with `-C cwd`: Windows looks for git.exe in the child's working directory before
 * PATH, so running it in the session folder would run a git.exe planted there.
 */
export function gitInfo(cwd: string): Promise<EnvironmentInfo['git']> {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['-C', cwd, '--no-optional-locks', '-c', 'core.fsmonitor=false', 'status', '--porcelain=v1', '--branch'],
      {
        cwd: dirname(process.execPath),
        shell: false,
        timeout: TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024
      },
      (err, stdout) => {
        if (err) return resolve(undefined)
        const [head = '', ...files] = stdout.split('\n').filter((l) => l.trim())
        const ref = head.replace(/^## /, '').replace(/^No commits yet on /, '')
        const branch = ref.startsWith('HEAD (no branch)') ? 'detached HEAD' : ref.split('...')[0].trim()
        resolve({ branch, changedFiles: files.length })
      }
    )
  })
}

let piVersion: Promise<string | undefined> | undefined

/**
 * Pi's version, asked once for the app's life. The command is constant: OPM_PI_BIN (the owner's own setting, a full
 * command line) or `pi` found on PATH by the shell, as main starts Pi (pi.cmd needs a shell on Windows).
 */
export function getPiVersion(): Promise<string | undefined> {
  piVersion ??= new Promise((resolve) => {
    const bin = process.env.OPM_PI_BIN?.trim() || 'pi'
    const child = exec(`${bin} --version`, { timeout: TIMEOUT_MS, windowsHide: true }, (err, stdout) => {
      const line = stdout
        .split('\n')
        .find((l) => l.trim())
        ?.trim()
      resolve(err || !line ? undefined : line)
    })
    child.stdin?.end()
  })
  return piVersion
}

/** Pi's agent folder, as Pi documents it: PI_CODING_AGENT_DIR, else ~/.pi/agent. */
export const agentDir = (): string => process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), '.pi', 'agent')

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

/** A base URL without user:password, query string or fragment (a key can sit in any of them). */
function safeUrl(v: unknown): string | undefined {
  const s = str(v)
  if (!s) return undefined
  try {
    const u = new URL(s)
    if (!u.username && !u.password && !u.search && !u.hash) return s
    u.username = ''
    u.password = ''
    u.search = ''
    u.hash = ''
    return u.toString()
  } catch {
    return s.replace(/[?#].*$/s, '').replace(/^[^/]*@/, '')
  }
}

/** Providers from models.json: name, baseUrl, api and model ids only. Keys, headers and the rest never leave here. */
export async function readProviders(file = join(agentDir(), 'models.json')): Promise<EnvironmentInfo['providers']> {
  try {
    const json: unknown = JSON.parse(await readFile(file, 'utf8'))
    const providers = typeof json === 'object' && json !== null && 'providers' in json ? json.providers : undefined
    if (typeof providers !== 'object' || providers === null) return []
    return Object.entries(providers).flatMap(([name, p]: [string, unknown]) => {
      if (typeof p !== 'object' || p === null) return []
      const r = p as Record<string, unknown>
      const models = Array.isArray(r.models)
        ? r.models.flatMap((m: unknown) => {
            const id = typeof m === 'object' && m !== null ? str((m as Record<string, unknown>).id) : undefined
            return id ? [id] : []
          })
        : []
      const baseUrl = safeUrl(r.baseUrl)
      const api = str(r.api)
      return [
        {
          name,
          ...(baseUrl ? { baseUrl } : {}),
          ...(api ? { api } : {}),
          models
        }
      ]
    })
  } catch {
    return [] // missing or malformed: nothing to show
  }
}

/** Never throws: anything it can't find is left out. */
export async function getEnvironment(cwd: string): Promise<EnvironmentInfo | { error: string }> {
  try {
    const [git, piVersion, providers] = await Promise.all([gitInfo(cwd), getPiVersion(), readProviders()])
    return {
      cwd,
      ...(git ? { git } : {}),
      ...(piVersion ? { piVersion } : {}),
      providers
    }
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) }
  }
}
