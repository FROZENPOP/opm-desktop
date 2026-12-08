// The right pane's tabs, and the one it shows next time the app starts.
export const PANE_TABS = ['changes', 'context', 'environment', 'activity'] as const
export type PaneTab = (typeof PANE_TABS)[number]

const TAB_KEY = 'opm.pane.tab'
export function rememberedTab(): PaneTab {
  try {
    const t = localStorage.getItem(TAB_KEY)
    return PANE_TABS.find((x) => x === t) ?? 'changes'
  } catch {
    return 'changes'
  }
}
export function rememberTab(tab: PaneTab): void {
  try {
    localStorage.setItem(TAB_KEY, tab)
  } catch {
    // storage unavailable: the pane just starts on Changes next time
  }
}
