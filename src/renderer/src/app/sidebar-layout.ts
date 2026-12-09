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
