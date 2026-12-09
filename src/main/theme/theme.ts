import type { ThemeMode } from '../../shared/ipc'

/** `--bg` of each theme (tokens.css), for the window's backgroundColor. */
export const BACKGROUND = { light: '#faf9f5', dark: '#1f1e1d' } as const

export interface ThemeDeps {
  /** <userData>/opm-settings.json */
  file: string
  nativeTheme: { themeSource: ThemeMode; readonly shouldUseDarkColors: boolean }
  readFile(path: string): Promise<string>
  writeFile(path: string, data: string): Promise<void>
}

export interface Theme {
  /** Reads the file and sets themeSource; missing, unreadable or invalid means system. Call before creating the window. */
  load(): Promise<ThemeMode>
  /** The mode in effect: the stored one, or the last one set this run. */
  get(): ThemeMode
  /** Rejects anything but system, light or dark. Sets themeSource first, so a failed write still changes the theme. */
  set(mode: unknown): Promise<void>
  /** `--bg` of the theme themeSource resolves to. */
  background(): string
}

export function isThemeMode(v: unknown): v is ThemeMode {
  return v === 'system' || v === 'light' || v === 'dark'
}

export function createTheme(deps: ThemeDeps): Theme {
  const readSettings = async (): Promise<Record<string, unknown>> => {
    try {
      const v: unknown = JSON.parse(await deps.readFile(deps.file))
      return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
    } catch {
      return {}
    }
  }
  return {
    async load() {
      const { theme } = await readSettings()
      const mode = isThemeMode(theme) ? theme : 'system'
      deps.nativeTheme.themeSource = mode
      return mode
    },
    get: () => deps.nativeTheme.themeSource,
    async set(mode) {
      if (!isThemeMode(mode)) throw new Error(`The theme must be system, light or dark, not ${String(mode)}.`)
      deps.nativeTheme.themeSource = mode
      const settings = await readSettings()
      try {
        await deps.writeFile(deps.file, JSON.stringify({ ...settings, theme: mode }, null, 2))
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e)
        throw new Error(`The theme changed, but it couldn't be saved for next time (${deps.file}): ${why}`, { cause: e })
      }
    },
    background: () => (deps.nativeTheme.shouldUseDarkColors ? BACKGROUND.dark : BACKGROUND.light)
  }
}
