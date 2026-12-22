import type { Event, Input } from 'electron'

export const ZOOM_MIN = 0.7
export const ZOOM_MAX = 2
const STEPS = [0.7, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2]
const EPS = 0.001

export function clampZoom(z: number): number {
  return Number.isFinite(z) ? Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z)) : 1
}

export type ZoomAction = 'in' | 'out' | 'reset'

/** The next zoom factor: one step in or out from `current` (clamped), or 1. */
export function nextZoom(current: number, action: ZoomAction): number {
  if (action === 'reset') return 1
  const z = clampZoom(current)
  const step = action === 'in' ? STEPS.find((s) => s > z + EPS) : STEPS.findLast((s) => s < z - EPS)
  return step ?? z
}

/**
 * The zoom a key press asks for, or null for every other key: Ctrl (Cmd on macOS) with = or + (main row or numpad)
 * zooms in, - (main row or numpad) zooms out, 0 resets. Alt (AltGr on Windows), or the Windows key (Ctrl on macOS),
 * means it isn't a zoom key.
 */
export function zoomKey(
  input: Pick<Input, 'type' | 'key' | 'code' | 'control' | 'alt' | 'meta'>,
  platform: NodeJS.Platform = process.platform
): ZoomAction | null {
  const [mod, other] = platform === 'darwin' ? [input.meta, input.control] : [input.control, input.meta]
  if (input.type !== 'keyDown' || !mod || input.alt || other) return null
  if (input.key === '=' || input.key === '+' || input.code === 'NumpadAdd') return 'in'
  if (input.key === '-' || input.code === 'NumpadSubtract') return 'out'
  if (input.key === '0') return 'reset'
  return null
}

export interface ZoomContents {
  on(event: 'before-input-event', listener: (e: Event, input: Input) => void): unknown
  on(event: 'zoom-changed', listener: (e: Event, direction: 'in' | 'out') => void): unknown
  on(event: 'did-navigate', listener: () => void): unknown
  setZoomFactor(factor: number): void
}

/**
 * Zoom by the zoom keys (which never reach the page; every other key does) and by Ctrl+wheel (one zoom-changed
 * event, one step; not on macOS, which zooms the whole screen with it). `onChange` gets each new factor, for saving. Every committed navigation (a reload, a reload after
 * a crash) gets the current zoom again: Chromium forgets a 100% zoom, and Electron then re-applies the launch
 * zoomFactor.
 */
export function handleZoom(
  contents: ZoomContents,
  initial: number,
  onChange: (zoom: number) => void,
  platform: NodeJS.Platform = process.platform
): void {
  let zoom = initial
  const set = (action: ZoomAction): void => {
    zoom = nextZoom(zoom, action)
    contents.setZoomFactor(zoom)
    onChange(zoom)
  }
  contents.on('before-input-event', (e, input) => {
    const action = zoomKey(input, platform)
    if (!action) return
    e.preventDefault()
    set(action)
  })
  if (platform !== 'darwin') contents.on('zoom-changed', (_e, direction) => set(direction))
  contents.on('did-navigate', () => contents.setZoomFactor(zoom))
}
