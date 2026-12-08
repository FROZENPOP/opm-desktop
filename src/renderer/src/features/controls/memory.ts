// What the pickers remember between runs (localStorage).

const RECENT = 'opm.recentFolders'
const MODEL = 'opm.lastModel'

export interface RememberedModel {
  provider: string
  id: string
  name: string
}

function read<T>(key: string): T | undefined {
  try {
    const v = localStorage.getItem(key)
    return v ? (JSON.parse(v) as T) : undefined
  } catch {
    return undefined // corrupt entry: behave as if nothing was remembered
  }
}

/** Last five distinct folders, newest first. */
export function recentFolders(): string[] {
  const v = read<unknown>(RECENT)
  return Array.isArray(v) ? v.filter((f): f is string => typeof f === 'string').slice(0, 5) : []
}

export function rememberFolder(folder: string): void {
  localStorage.setItem(RECENT, JSON.stringify([folder, ...recentFolders().filter((f) => f !== folder)].slice(0, 5)))
}

export function lastModel(): RememberedModel | undefined {
  return read<RememberedModel>(MODEL)
}

export function rememberModel(m: RememberedModel): void {
  localStorage.setItem(MODEL, JSON.stringify(m))
}

export const folderName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path
