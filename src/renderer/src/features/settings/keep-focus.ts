import { useEffect, type RefObject } from 'react'

/**
 * What had the focus can go by itself here (a code is used up, a phone is removed). The focus then moves to `ref`
 * instead of leaving the Settings window, whose keys (Esc, Tab) would stop working. Runs after every render.
 */
export function useKeepFocus(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    if (document.activeElement === document.body) ref.current?.focus()
  })
}
