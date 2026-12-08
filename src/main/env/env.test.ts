import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { getEnvironment, gitInfo, readProviders } from '.'

const tmp = mkdtempSync(join(tmpdir(), 'opm-env-'))
// Never the real Pi: getEnvironment asks OPM_PI_BIN for its version (once, cached), so set it before any call.
writeFileSync(join(tmp, 'version.mjs'), "process.stdout.write('1.8.0-test\\n')")
const savedBin = process.env.OPM_PI_BIN
process.env.OPM_PI_BIN = `node "${join(tmp, 'version.mjs')}"`
afterAll(() => {
  if (savedBin === undefined) delete process.env.OPM_PI_BIN
  else process.env.OPM_PI_BIN = savedBin
  rmSync(tmp, { recursive: true, force: true })
})

const git = (cwd: string, ...args: string[]): void => void execFileSync('git', args, { cwd, stdio: 'ignore' })

describe('gitInfo', () => {
  it('gives the branch and changed-file count in a git repo', async () => {
    const repo = join(tmp, 'repo')
    execFileSync('git', ['init', '-q', '-b', 'feature-x', repo])
    writeFileSync(join(repo, 'a.txt'), 'a')
    writeFileSync(join(repo, 'b.txt'), 'b')
    expect(await gitInfo(repo)).toEqual({
      branch: 'feature-x',
      changedFiles: 2
    }) // no commits yet
    git(repo, 'add', '.')
    git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init')
    writeFileSync(join(repo, 'a.txt'), 'changed')
    expect(await gitInfo(repo)).toEqual({
      branch: 'feature-x',
      changedFiles: 1
    })
  })

  it("never runs the repo's core.fsmonitor command", async () => {
    const repo = join(tmp, 'fsmonitor')
    const marker = join(tmp, 'fsmonitor-ran').replaceAll('\\', '/')
    execFileSync('git', ['init', '-q', '-b', 'main', repo])
    writeFileSync(join(repo, 'a.txt'), 'a')
    git(repo, 'add', '.')
    git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init')
    // What a model could write into .git/config at auto-edit level.
    git(repo, 'config', 'core.fsmonitor', `echo ran > "${marker}"`)
    expect(await getEnvironment(repo)).toMatchObject({ git: { branch: 'main', changedFiles: 0 } })
    expect(existsSync(marker)).toBe(false)
  })

  // Windows looks for git.exe in the child's working directory before PATH. A planted one (node.exe renamed, which
  // fails on git's arguments) would make the branch disappear if git ran in the session folder.
  it.runIf(process.platform === 'win32')('runs git with -C from outside the session folder, so a planted git.exe never runs', async () => {
    const repo = join(tmp, 'planted')
    execFileSync('git', ['init', '-q', '-b', 'planted-branch', repo])
    copyFileSync(process.execPath, join(repo, 'git.exe'))
    expect(await gitInfo(repo)).toEqual({ branch: 'planted-branch', changedFiles: 1 }) // the planted git.exe itself
  })

  it('has no git field outside a repo', async () => {
    const plain = mkdtempSync(join(tmpdir(), 'opm-env-plain-'))
    try {
      // GIT_CEILING_DIRECTORIES stops git from finding a repo above the temp folder.
      vi.stubEnv('GIT_CEILING_DIRECTORIES', tmpdir())
      const env = await getEnvironment(plain)
      expect(env).not.toHaveProperty('git')
      expect(env).toMatchObject({ cwd: plain })
    } finally {
      vi.unstubAllEnvs()
      rmSync(plain, { recursive: true, force: true })
    }
  })
})

describe('readProviders', () => {
  it('keeps name, baseUrl, api and model ids, never apiKey or headers', async () => {
    const file = join(tmp, 'models.json')
    writeFileSync(
      file,
      JSON.stringify({
        providers: {
          ollama: {
            baseUrl: 'http://localhost:11434/v1',
            api: 'openai-completions',
            apiKey: 'sk-secret',
            headers: { Authorization: 'Bearer secret' },
            models: [{ id: 'qwen3:8b', apiKey: 'nested-secret' }, { name: 'no id' }]
          },
          proxy: {
            baseUrl: 'https://user:pass@proxy.example.com/v1?key=sk-query#frag',
            apiKey: '!cat key'
          }
        }
      })
    )
    const providers = await readProviders(file)
    expect(providers).toEqual([
      {
        name: 'ollama',
        baseUrl: 'http://localhost:11434/v1',
        api: 'openai-completions',
        models: ['qwen3:8b']
      },
      { name: 'proxy', baseUrl: 'https://proxy.example.com/v1', models: [] }
    ])
    expect(JSON.stringify(providers)).not.toMatch(/secret|Bearer|cat key|pass|sk-query|frag|\?/)
  })

  it('gives [] for a missing or malformed file', async () => {
    expect(await readProviders(join(tmp, 'nope.json'))).toEqual([])
    const bad = join(tmp, 'bad.json')
    writeFileSync(bad, '{ not json')
    expect(await readProviders(bad)).toEqual([])
    writeFileSync(bad, JSON.stringify({ providers: 'x' }))
    expect(await readProviders(bad)).toEqual([])
  })

  it('reads models.json from PI_CODING_AGENT_DIR, and getEnvironment returns providers: [] when it is missing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opm-env-agent-'))
    try {
      vi.stubEnv('PI_CODING_AGENT_DIR', dir)
      const env = await getEnvironment(tmp)
      expect(env).toMatchObject({ providers: [], piVersion: '1.8.0-test' })
      writeFileSync(join(dir, 'models.json'), JSON.stringify({ providers: { local: { models: [{ id: 'm' }] } } }))
      expect(await readProviders()).toEqual([{ name: 'local', models: ['m'] }])
    } finally {
      vi.unstubAllEnvs()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
