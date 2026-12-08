import { useLayoutEffect, type RefObject } from 'react'

/** Keeps an open popover inside the window: shifts it left when it would run past the right edge. */
export function useKeepInWindow(ref: RefObject<HTMLElement | null>, open: boolean, content: unknown): void {
  useLayoutEffect(() => {
    if (!open) return
    const clamp = (): void => {
      const el = ref.current
      if (!el) return
      el.style.left = ''
      const r = el.getBoundingClientRect()
      const over = r.right - (window.innerWidth - 8)
      if (over > 0) el.style.left = `${-Math.min(over, Math.max(0, r.left - 8))}px`
    }
    clamp()
    window.addEventListener('resize', clamp)
    return () => window.removeEventListener('resize', clamp)
  }, [ref, open, content])
}
