/** Below this window width the sidebar stops taking space: it is hidden, and Ctrl+B opens it as an overlay. */
export const NARROW_QUERY = '(max-width: 700px)'

/**
 * Below this width the three columns don't fit with the right pane open (sidebar 260 + pane at least 280 + centre
 * at least 420 + rail 40), so while the pane is open the sidebar becomes the overlay too.
 */
export const CROWDED_QUERY = '(max-width: 1000px)'

export interface SidebarLayout {
  /** The user's choice on wide windows; survives trips through narrow widths. */
  wideOpen: boolean
  /** Overlay open on narrow windows; reset every time the window becomes narrow. */
  narrowOpen: boolean
}

export const initialSidebar: SidebarLayout = { wideOpen: true, narrowOpen: false }

export function sidebarVisible(s: SidebarLayout, narrow: boolean): boolean {
  return narrow ? s.narrowOpen : s.wideOpen
}

export function toggleSidebar(s: SidebarLayout, narrow: boolean): SidebarLayout {
  return narrow ? { ...s, narrowOpen: !s.narrowOpen } : { ...s, wideOpen: !s.wideOpen }
}

export function openSidebar(s: SidebarLayout, narrow: boolean): SidebarLayout {
  return sidebarVisible(s, narrow) ? s : toggleSidebar(s, narrow)
}

export function becameNarrow(s: SidebarLayout): SidebarLayout {
  return { ...s, narrowOpen: false }
}

// Column widths (px). The sidebar is dragged within 200-480; the right pane from 280 up to what leaves the
// conversation its 420. The rail is the 40 px strip beside the conversation that holds a toggle.
export const SIDEBAR_MIN = 200
export const SIDEBAR_MAX = 480
export const SIDEBAR_DEFAULT = 260
export const PANE_MIN = 280
export const PANE_DEFAULT = 420
const CENTRE_MIN = 420
const RAIL = 40

export interface Widths {
  sidebar: number
  pane: number
}

export interface Remembered extends Widths {
  /** The wide sidebar's open/closed choice. */
  open: boolean
}

const KEY = 'opm.layout'
const DEFAULTS: Remembered = { open: true, sidebar: SIDEBAR_DEFAULT, pane: PANE_DEFAULT }

export function rememberedLayout(): Remembered {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    const s = typeof saved === 'object' && saved !== null ? (saved as Record<string, unknown>) : {}
    const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d)
    return {
      open: typeof s.open === 'boolean' ? s.open : DEFAULTS.open,
      sidebar: num(s.sidebar, DEFAULTS.sidebar),
      pane: num(s.pane, DEFAULTS.pane)
    }
  } catch {
    return { ...DEFAULTS }
  }
}

export function rememberLayout(r: Remembered): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(r))
  } catch {
    // storage unavailable: the next launch starts with the defaults
  }
}

const clamp = (v: number, min: number, max: number): number => Math.round(Math.min(Math.max(v, min), Math.max(min, max)))

export interface Fit extends Widths {
  sidebarMax: number
  paneMax: number
}

/**
 * The widths drawn in a window `width` px wide, from the stored ones. `wide`: the sidebar takes width (open) or a rail
 * (closed), and a rail on the right holds the pane toggle; otherwise the sidebar is an overlay and there is no rail.
 */
export function fitWidths(w: Widths, width: number, o: { wide: boolean; sidebarOpen: boolean; paneOpen: boolean }): Fit {
  const rail = o.wide ? RAIL : 0
  // The sidebar gives way before the conversation goes under 420 (and before the pane goes under 280), down to 200.
  const sidebarMax = o.wide ? Math.min(SIDEBAR_MAX, width - rail - CENTRE_MIN - (o.paneOpen ? PANE_MIN : 0)) : SIDEBAR_MAX
  const sidebar = clamp(w.sidebar, SIDEBAR_MIN, sidebarMax)
  const left = !o.wide ? 0 : o.sidebarOpen ? sidebar : RAIL
  const paneMax = Math.max(PANE_MIN, width - rail - left - CENTRE_MIN)
  return { sidebar, pane: clamp(w.pane, PANE_MIN, paneMax), sidebarMax: Math.max(SIDEBAR_MIN, sidebarMax), paneMax }
}
