import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { findOnPath } from '../pi/pi-process'
import { applyLoginPath, askLoginShell, fallbackPath, loginShellRunning, stopLoginShell } from './login-path'

const BARE = '/usr/bin:/bin:/usr/sbin:/sbin' // what launchd gives an app opened from Finder

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe('fallbackPath', () => {
  it('appends the usual folders, those it lacks, and keeps the rest first', () => {
    expect(fallbackPath(BARE, '/Users/me')).toBe(`${BARE}:/opt/homebrew/bin:/usr/local/bin:/Users/me/.local/bin`)
    expect(fallbackPath('/usr/local/bin:/bin', '/Users/me')).toBe('/usr/local/bin:/bin:/opt/homebrew/bin:/Users/me/.local/bin')
    expect(fallbackPath(undefined, '/Users/me')).toBe('/opt/homebrew/bin:/usr/local/bin:/Users/me/.local/bin')
  })
})

describe('applyLoginPath', () => {
  const mac = { isPackaged: true, platform: 'darwin' as const }

  it('asks $SHELL once and puts its PATH in env', async () => {
    const env = { SHELL: '/bin/bash', PATH: BARE }
    const ask = vi.fn(async () => '/opt/homebrew/bin:/bin')
    await applyLoginPath(mac, env, ask)
    expect(ask.mock.calls).toEqual([['/bin/bash']])
    expect(env.PATH).toBe('/opt/homebrew/bin:/bin')
  })

  it('falls back when the shell has no answer or cannot be asked', async () => {
    for (const ask of [async () => undefined, async () => Promise.reject(new Error('spawn failed'))]) {
      const env = { SHELL: '/bin/zsh', PATH: BARE }
      await applyLoginPath(mac, env, ask)
      expect(env.PATH).toBe(fallbackPath(BARE))
    }
  })

  it('does nothing in dev or on Windows', async () => {
    const ask = vi.fn(async () => '/x')
    for (const app of [{ isPackaged: false, platform: 'darwin' as const }, { isPackaged: true, platform: 'win32' as const }]) {
      const env = { PATH: BARE }
      await applyLoginPath(app, env, ask)
      expect(env.PATH).toBe(BARE)
    }
    expect(ask).not.toHaveBeenCalled()
  })
})

// Real shells. A fake one is a script that gets `-ilc <command>` the way the login shell does.
describe.skipIf(process.platform === 'win32')('askLoginShell', () => {
  let dir: string
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'opm-shell-'))
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  afterEach(() => vi.unstubAllEnvs())
  const shell = (name: string, body: string): string => {
    const file = join(dir, name)
    writeFileSync(file, `#!/bin/sh\n${body}\n`)
    chmodSync(file, 0o755)
    return file
  }

  it('finds PATH between noise, with no newline before the marker and escape codes after it', async () => {
    const noisy = shell('noisy', `echo 'Welcome! PATH=/wrong'; printf '\\033]0;title\\007 no newline '; PATH=/a/bin:/b; eval "$2"; echo bye /c`)
    expect(await askLoginShell(noisy)).toBe('/a/bin:/b')
  })

  it('answers at once when a background program keeps the output open', async () => {
    const t = Date.now()
    expect(await askLoginShell(shell('daemon', 'sleep 3 & eval "$2"'), 2500, { ...process.env, PATH: BARE })).toBe(BARE)
    expect(Date.now() - t).toBeLessThan(2000)
  })

  it('a shell that hangs: gives up at the limit and kills it with what it started', async () => {
    const pids = join(dir, 'pids')
    const hang = shell('hang', `sleep 60 & echo "$$ $!" > '${pids}'; wait`)
    const t = Date.now()
    expect(await askLoginShell(hang, 700)).toBeUndefined()
    expect(Date.now() - t).toBeLessThan(2000)
    const [sh, child] = readFileSync(pids, 'utf8').trim().split(' ').map(Number)
    await vi.waitFor(() => expect([alive(sh), alive(child)]).toEqual([false, false]), { timeout: 5000 })
  })

  it('quitting kills a shell that hangs, and what it started, long before the limit', async () => {
    const pids = join(dir, 'quit-pids')
    const hang = shell('hang-quit', `sleep 60 & echo "$$ $!" > '${pids}'; wait`)
    const answer = askLoginShell(hang, 60_000)
    expect(loginShellRunning()).toBe(true)
    await vi.waitFor(() => expect(readFileSync(pids, 'utf8')).toMatch(/\n$/), { timeout: 5000 })
    await stopLoginShell()
    expect(loginShellRunning()).toBe(false)
    expect(await answer).toBeUndefined()
    const [sh, child] = readFileSync(pids, 'utf8').trim().split(' ').map(Number)
    await vi.waitFor(() => expect([alive(sh), alive(child)]).toEqual([false, false]), { timeout: 5000 })
  }, 15_000)

  it('is not running any more once the shell has exited', async () => {
    await askLoginShell(shell('quick', 'eval "$2"'))
    await vi.waitFor(() => expect(loginShellRunning()).toBe(false))
    await stopLoginShell() // nothing to do
  })

  it('a shell that fails, prints no PATH or does not exist has no answer', async () => {
    expect(await askLoginShell(shell('fails', 'echo broken; exit 1'))).toBeUndefined()
    expect(await askLoginShell(shell('empty', 'echo __OPM_PATH_START__; echo; echo __OPM_PATH_END__'))).toBeUndefined()
    expect(await askLoginShell(join(dir, 'no-such-shell'))).toBeUndefined()
  })

  // The Mac's own zsh, with startup files that add the folder `pi` is in, started from launchd's PATH.
  it.skipIf(!existsSync('/bin/zsh'))('makes `pi` findable from the PATH an app gets from Finder', async () => {
    const bin = join(dir, 'homebrew', 'bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'pi'), '')
    writeFileSync(join(dir, '.zprofile'), `echo 'last login: today'\nexport PATH="${bin}:$PATH"\n`)
    writeFileSync(join(dir, '.zshrc'), `print -n 'loading plugins...'\n`)
    vi.stubEnv('PATH', BARE)
    expect(findOnPath('pi')).toBeUndefined()
    await applyLoginPath({ isPackaged: true, platform: 'darwin' }, process.env, () =>
      askLoginShell('/bin/zsh', 5000, { ...process.env, ZDOTDIR: dir })
    )
    expect(findOnPath('pi')).toBe(join(bin, 'pi'))
  }, 10_000)
})
