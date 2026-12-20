// What the pickers remember between runs (localStorage). Everything read is validated: a bad value is ignored.

const RECENT = 'opm.recentFolders'
const MODEL = 'opm.lastModel'

export interface RememberedModel {
  provider: string
  id: string
  name: string
}

function read(key: string): unknown {
  try {
    const v = localStorage.getItem(key)
    return v ? JSON.parse(v) : undefined
  } catch {
    return undefined // corrupt entry or storage unavailable: behave as if nothing was remembered
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Quota or disabled storage: remembering is a convenience, never an error.
  }
}

const strings = (key: string): string[] => {
  const v = read(key)
  return Array.isArray(v) ? [...new Set(v.filter((s): s is string => typeof s === 'string' && s !== ''))] : []
}

/** Last five distinct folders, newest first. */
export const recentFolders = (): string[] => strings(RECENT).slice(0, 5)

export function rememberFolder(folder: string): void {
  write(RECENT, [folder, ...recentFolders().filter((f) => f !== folder)].slice(0, 5))
}

export function forgetFolder(folder: string): void {
  write(RECENT, recentFolders().filter((f) => f !== folder))
}

export function lastModel(): RememberedModel | undefined {
  const v = read(MODEL)
  if (typeof v !== 'object' || v === null) return undefined
  const { provider, id, name } = v as Record<string, unknown>
  return typeof provider === 'string' && typeof id === 'string' && typeof name === 'string'
    ? { provider, id, name }
    : undefined
}

export function rememberModel(m: RememberedModel): void {
  write(MODEL, m)
}

const FAVORITES = 'opm.favoriteModels'
const RECENT_MODELS = 'opm.recentModels'

/** Starred models as `provider/id`, in the order they were starred. Unavailable ones stay stored. */
export const favoriteModels = (): string[] => strings(FAVORITES)

export function toggleFavorite(model: string): string[] {
  const favs = favoriteModels()
  const next = favs.includes(model) ? favs.filter((f) => f !== model) : [...favs, model]
  write(FAVORITES, next)
  return next
}

const THINKING = 'opm.thinkingLevels'

/** The thinking level last picked for each model, keyed `provider/id`. */
function thinkingLevels(): Record<string, string> {
  const v = read(THINKING)
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return {}
  return Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string'))
}

export const thinkingLevelFor = (model: string): string | undefined => thinkingLevels()[model]

export function rememberThinkingLevel(model: string, level: string): void {
  write(THINKING, { ...thinkingLevels(), [model]: level })
}

/** Last five models picked, `provider/id`, newest first. */
export const recentModels = (): string[] => strings(RECENT_MODELS).slice(0, 5)

export function rememberRecentModel(model: string): void {
  write(RECENT_MODELS, [model, ...recentModels().filter((m) => m !== model)].slice(0, 5))
}

export const folderName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path

/** Shortens a long path in the middle so both its root and its end stay readable. */
export const shortPath = (path: string, max = 36): string =>
  path.length <= max ? path : `${path.slice(0, 12)}…${path.slice(path.length - (max - 13))}`
