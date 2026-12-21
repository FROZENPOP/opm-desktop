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
/** Windows' invisible resize borders (7 px a side) make a snapped window slightly larger than its work area. */
const BORDERS = 16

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
 * Where the window opens. A window still reachable (some work area shows enough of its top strip to grab) keeps its
 * saved bounds exactly, also across two displays or snapped past an edge; only one larger than the display it
 * overlaps most shrinks, and moves inside that display. An unreachable one keeps its size, shrunk to the primary
 * display, with no position, so Electron centres it. No saved state: the default size, centred.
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
  const reachable = workAreas.some((a) => {
    const o = overlap(strip, a)
    return o.height > 0 && o.width >= Math.min(GRAB.width, saved.width)
  })
  if (!reachable) return fit(saved, primary)
  const area = (r: Rectangle): number => {
    const o = overlap(saved, r)
    return o.width * o.height
  }
  const most = workAreas.reduce((a, b) => (area(b) > area(a) ? b : a))
  if (saved.width <= most.width + BORDERS && saved.height <= most.height + BORDERS)
    return { ...saved, width: Math.max(MIN_SIZE.width, saved.width), height: Math.max(MIN_SIZE.height, saved.height) }
  const size = fit(saved, most)
  const a = most
  return {
    ...size,
    x: Math.min(Math.max(saved.x, a.x), a.x + a.width - size.width),
    y: Math.min(Math.max(saved.y, a.y), a.y + a.height - size.height)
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

/**
 * The state to save: the normal bounds even while maximised, so restoring a maximised window un-maximises to them.
 * While minimised, isMaximized() is false and the bounds are off-screen, so the last state seen before (`last`) is
 * kept, with the current zoom.
 */
export function stateOf(
  win: { getNormalBounds(): Rectangle; isMaximized(): boolean; isMinimized(): boolean },
  zoom: number,
  last?: WindowState | null
): WindowState {
  if (win.isMinimized() && last) return { ...last, zoom }
  return { bounds: win.getNormalBounds(), maximized: win.isMaximized(), zoom }
}

/**
 * Sets the window to `width` x `height`. At 125% or 175% display scaling Windows rounds a new window's size up by a
 * few px, so the remembered size grew on every launch; setBounds rounds less, and each pass corrects by the error
 * left. Some sizes have no exact physical size: those end 1 px off and stay there.
 */
export function settleSize(
  win: { getBounds(): Rectangle; setBounds(b: Partial<Rectangle>): void },
  width: number,
  height: number
): void {
  let t = { width, height }
  for (let i = 0; i < 3; i++) {
    win.setBounds(t)
    const r = win.getBounds()
    if (r.width === width && r.height === height) return
    t = { width: t.width + width - r.width, height: t.height + height - r.height }
  }
}
