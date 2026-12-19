import type { Input } from 'electron'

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
 * The zoom a key press asks for, or null for every other key: Ctrl with = or + (main row or numpad) zooms in,
 * - (main row or numpad) zooms out, 0 resets. Alt (AltGr on Windows) or the Windows key means it isn't a zoom key.
 */
export function zoomKey(input: Pick<Input, 'type' | 'key' | 'code' | 'control' | 'alt' | 'meta'>): ZoomAction | null {
  if (input.type !== 'keyDown' || !input.control || input.alt || input.meta) return null
  if (input.key === '=' || input.key === '+' || input.code === 'NumpadAdd') return 'in'
  if (input.key === '-' || input.code === 'NumpadSubtract') return 'out'
  if (input.key === '0') return 'reset'
  return null
}
