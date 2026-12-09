import { describe, expect, it, vi } from 'vitest'
import type { ThemeMode } from '../../shared/ipc'
import { BACKGROUND, createTheme, type Theme } from './theme'

const FILE = 'C:/profile/opm-settings.json'

/** A nativeTheme whose system setting is `osDark`, and an in-memory settings file (undefined: missing). */
interface Setup {
  theme: Theme
  nativeTheme: { themeSource: ThemeMode; readonly shouldUseDarkColors: boolean }
  files: Map<string, string>
  writeFile: ReturnType<typeof vi.fn>
}

/** `readError`: the code every read fails with, as an antivirus lock would (EBUSY). */
function setup(content: string | undefined, osDark = false, writeFails = false, readError?: string): Setup {
  const nativeTheme = {
    themeSource: 'system' as ThemeMode,
    get shouldUseDarkColors(): boolean {
      return this.themeSource === 'system' ? osDark : this.themeSource === 'dark'
    }
  }
  const files = new Map<string, string>(content === undefined ? [] : [[FILE, content]])
  const readFile = vi.fn(async (p: string) => {
    if (readError) throw Object.assign(new Error(`${readError}: resource busy or locked`), { code: readError })
    const v = files.get(p)
    if (v === undefined) throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' })
    return v
  })
  const writeFile = vi.fn(async (p: string, data: string) => {
    if (writeFails) throw new Error('EPERM: operation not permitted')
    files.set(p, data)
  })
  const theme = createTheme({ file: FILE, nativeTheme, readFile, writeFile })
  return { theme, nativeTheme, files, writeFile }
}

describe('load at startup', () => {
  it.each([
    ['dark', '{"theme":"dark"}', 'dark'],
    ['light', '{"theme":"light"}', 'light'],
    ['missing', undefined, 'system'],
    ['invalid JSON', '{theme', 'system'],
    ['an unknown theme', '{"theme":"blue"}', 'system'],
    ['not an object', '"dark"', 'system'],
    ['an array', '["dark"]', 'system']
  ])('%s file -> themeSource %s', async (_, content, mode) => {
    const { theme, nativeTheme } = setup(content)
    expect(await theme.load()).toBe(mode)
    expect(nativeTheme.themeSource).toBe(mode)
    expect(theme.get()).toBe(mode)
  })

  it('backgroundColor is the resolved theme\'s --bg', async () => {
    const dark = setup('{"theme":"dark"}')
    await dark.theme.load()
    expect(dark.theme.background()).toBe('#1f1e1d')
    const light = setup('{"theme":"light"}', true)
    await light.theme.load()
    expect(light.theme.background()).toBe('#faf9f5')
    const system = setup(undefined, true)
    await system.theme.load()
    expect(system.theme.background()).toBe(BACKGROUND.dark)
  })
})

describe('set', () => {
  it.each(['light', 'dark', 'system'] as const)('%s sets themeSource and writes the file, keeping other keys', async (mode) => {
    const { theme, nativeTheme, files } = setup('{"theme":"dark","other":{"x":1}}')
    await theme.set(mode)
    expect(nativeTheme.themeSource).toBe(mode)
    expect(theme.get()).toBe(mode)
    expect(JSON.parse(files.get(FILE)!)).toEqual({ theme: mode, other: { x: 1 } })
  })

  it.each([['an array', '["x"]'], ['invalid JSON', '{x'], ['a string', '"x"']])('replaces %s with just the theme', async (_, content) => {
    const { theme, files } = setup(content)
    await theme.set('light')
    expect(JSON.parse(files.get(FILE)!)).toEqual({ theme: 'light' })
  })

  it('creates the file when missing', async () => {
    const { theme, files } = setup(undefined)
    await theme.set('dark')
    expect(JSON.parse(files.get(FILE)!)).toEqual({ theme: 'dark' })
    expect(await setup(files.get(FILE)).theme.load()).toBe('dark')
  })

  it.each([['blue'], [''], [undefined], [null], [1], [{ theme: 'dark' }]])('rejects %j without touching anything', async (bad) => {
    const { theme, nativeTheme, writeFile } = setup('{"theme":"light"}')
    await theme.load()
    await expect(theme.set(bad)).rejects.toThrow('The theme must be system, light or dark')
    expect(nativeTheme.themeSource).toBe('light')
    expect(writeFile).not.toHaveBeenCalled()
  })

  it.each(['EBUSY', 'EACCES'])('a %s read rejects without overwriting the file, but the theme still changes', async (code) => {
    const { theme, nativeTheme, files, writeFile } = setup('{"theme":"light","keep":1}', false, false, code)
    expect(await theme.load()).toBe('system') // unreadable at startup: system for display
    await expect(theme.set('dark')).rejects.toThrow(new RegExp(`The theme changed, but it couldn't be saved .*${code}`))
    expect(writeFile).not.toHaveBeenCalled()
    expect(files.get(FILE)).toBe('{"theme":"light","keep":1}')
    expect(nativeTheme.themeSource).toBe('dark')
  })

  it('a failed write rejects with a readable message, but the theme still changes', async () => {
    const { theme, nativeTheme } = setup(undefined, false, true)
    await expect(theme.set('dark')).rejects.toThrow(/The theme changed, but it couldn't be saved .*EPERM/)
    expect(nativeTheme.themeSource).toBe('dark')
    expect(theme.get()).toBe('dark')
  })
})
