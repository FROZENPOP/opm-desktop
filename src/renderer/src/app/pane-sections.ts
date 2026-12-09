// The right pane's sections, and which are open next time the app starts.
export const PANE_SECTIONS = ['changes', 'context', 'environment', 'activity'] as const
export type PaneSection = (typeof PANE_SECTIONS)[number]
export type OpenSections = Record<PaneSection, boolean>

const KEY = 'opm.pane.sections'
const DEFAULT: OpenSections = { changes: true, context: false, environment: false, activity: false }

export function rememberedSections(): OpenSections {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    const s = typeof saved === 'object' && saved !== null ? (saved as Record<string, unknown>) : {}
    return Object.fromEntries(PANE_SECTIONS.map((k) => [k, typeof s[k] === 'boolean' ? s[k] : DEFAULT[k]])) as OpenSections
  } catch {
    return { ...DEFAULT }
  }
}
export function rememberSections(open: OpenSections): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(open))
  } catch {
    // storage unavailable: the pane just starts with Changes open next time
  }
}
