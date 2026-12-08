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

/** Last five distinct folders, newest first. */
export function recentFolders(): string[] {
  const v = read(RECENT)
  return Array.isArray(v) ? [...new Set(v.filter((f): f is string => typeof f === 'string' && f !== ''))].slice(0, 5) : []
}

export function rememberFolder(folder: string): void {
  write(RECENT, [folder, ...recentFolders().filter((f) => f !== folder)].slice(0, 5))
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

export const folderName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path

/** Shortens a long path in the middle so both its root and its end stay readable. */
export const shortPath = (path: string, max = 36): string =>
  path.length <= max ? path : `${path.slice(0, 12)}…${path.slice(path.length - (max - 13))}`
