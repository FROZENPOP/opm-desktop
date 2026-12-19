import type { Rectangle } from 'electron'
import { clampZoom } from './zoom'

/** What `<userData>/opm-window.json` holds: the normal (unmaximised) bounds, whether it was maximised, and the zoom. */
export interface WindowState {
  bounds: Rectangle
  maximized: boolean
  zoom: number
}

export const DEFAULT_SIZE = { width: 1280, height: 820 }
export const MIN_SIZE = { width: 360, height: 480 }
/** How much of the window's top strip (where the title bar is) a display must show for the saved position to count. */
const GRAB = { height: 32, width: 100 }

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** The file's text as a state, or null when it is broken or any field has the wrong type. */
export function parseWindowState(text: string): WindowState | null {
  let v: unknown
  try {
    v = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof v !== 'object' || v === null) return null
  const { bounds, maximized, zoom } = v as Record<string, unknown>
  if (typeof bounds !== 'object' || bounds === null) return null
  const { x, y, width, height } = bounds as Record<string, unknown>
  if (![x, y, width, height].every(isNum) || typeof maximized !== 'boolean' || !isNum(zoom)) return null
  const r = { x, y, width, height } as Rectangle
  if (r.width <= 0 || r.height <= 0) return null
  return { bounds: r, maximized, zoom: clampZoom(zoom) }
}

const overlap = (a: Rectangle, b: Rectangle): { width: number; height: number } => ({
  width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)),
  height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
})

/**
 * Where the window opens. A saved position some display's work area still shows (enough of its top strip to grab)
 * is kept, shrunk and moved to fit inside that work area; otherwise the saved size, shrunk to the primary display,
 * with no position, so Electron centres it. No saved state: the default size, centred.
 */
export function chooseBounds(
  saved: Rectangle | undefined,
  workAreas: readonly Rectangle[],
  primary: Rectangle
): Partial<Rectangle> & { width: number; height: number } {
  const fit = (size: { width: number; height: number }, area: Rectangle): { width: number; height: number } => ({
    width: Math.max(MIN_SIZE.width, Math.min(size.width, area.width)),
    height: Math.max(MIN_SIZE.height, Math.min(size.height, area.height))
  })
  if (!saved) return fit(DEFAULT_SIZE, primary)
  const strip = { ...saved, height: Math.min(GRAB.height, saved.height) }
  const area = workAreas.find((a) => {
    const o = overlap(strip, a)
    return o.height > 0 && o.width >= Math.min(GRAB.width, saved.width)
  })
  if (!area) return fit(saved, primary)
  const size = fit(saved, area)
  return {
    ...size,
    x: Math.min(Math.max(saved.x, area.x), area.x + area.width - size.width),
    y: Math.min(Math.max(saved.y, area.y), area.y + area.height - size.height)
  }
}

export interface WindowStateDeps {
  file: string
  readFile(path: string): Promise<string>
  writeFile(path: string, data: string): Promise<void>
  /** Called with a failed write's error; the default ignores it (the next change tries again). */
  onError?(e: unknown): void
  delayMs?: number
}

export interface WindowStateStore {
  /** The saved state, or null when the file is missing, unreadable or invalid. Never rejects. */
  load(): Promise<WindowState | null>
  /** Writes `state()` after `delayMs` without another call. */
  schedule(state: () => WindowState): void
  /** Writes a scheduled state now (hide, quit). Never rejects. */
  flush(): Promise<void>
}

export function createWindowStateStore(deps: WindowStateDeps): WindowStateStore {
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: (() => WindowState) | undefined
  const write = async (): Promise<void> => {
    clearTimeout(timer)
    timer = undefined
    const get = pending
    pending = undefined
    if (!get) return
    try {
      await deps.writeFile(deps.file, JSON.stringify(get()))
    } catch (e) {
      deps.onError?.(e)
    }
  }
  return {
    async load() {
      try {
        return parseWindowState(await deps.readFile(deps.file))
      } catch {
        return null
      }
    },
    schedule(state) {
      pending = state
      clearTimeout(timer)
      timer = setTimeout(() => void write(), deps.delayMs ?? 500)
    },
    flush: write
  }
}

/** The state to save: the normal bounds even while maximised, so restoring a maximised window un-maximises to them. */
export function stateOf(win: { getNormalBounds(): Rectangle; isMaximized(): boolean }, zoom: number): WindowState {
  return { bounds: win.getNormalBounds(), maximized: win.isMaximized(), zoom }
}
