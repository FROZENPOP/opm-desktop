// Opening the model menu from outside the controls (the composer's /model): a counter the menu watches.
import { useSyncExternalStore } from 'react'

let requests = 0
const listeners = new Set<() => void>()

/** Opens the model menu, as a click on its chip would (unless the chip is disabled). */
export function openModelMenu(): void {
  requests++
  for (const l of listeners) l()
}

export function useOpenRequests(): number {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => requests
  )
}
