import { useEffect, useState } from 'react'

/** For this long after the dialog has gone, the second half of a double press or double click there does nothing. */
export const AFTER_MS = 500

/**
 * Around the whole queue of pairing requests: notes what had the focus before the first, and once the last is over
 * puts the focus back near it, but never on a button that does something: the dialog came up unasked, so a second
 * press of Enter must not go to an approval's "Allow once" (or to Delete, or Send).
 */
export function FocusReturn({ children }: { children: React.ReactNode }): React.JSX.Element {
  const [opener] = useState(() => document.activeElement)
  useEffect(() => {
    stopIgnoring() // the new dialog has a guard of its own
    let pressedAt = -Infinity // Enter or Space, in the dialog
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Enter' || e.key === ' ') pressedAt = Date.now()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      ignoreLeftovers(Date.now() - pressedAt < AFTER_MS)
      restingPlace(opener)?.focus()
    }
  }, [opener])
  return <>{children}</>
}

/** Settings and the approval cards can hold the focus themselves, without any of their buttons having it. */
const HOLDER = '[role="dialog"][tabindex]'

function restingPlace(opener: Element | null): HTMLElement | null {
  const find = (selector: string): HTMLElement | null => document.querySelector<HTMLElement>(selector)
  const back = opener instanceof HTMLElement && opener !== document.body && opener.isConnected ? opener : undefined
  if (back?.matches('textarea, input')) return back
  // The rest: the dialog it was in; an open image's Close button, the only thing to focus there; or, when it has gone
  // meanwhile (the pairing code was used up, the phone answered), the dialog that is open now.
  const inside = back?.closest<HTMLElement>(HOLDER) ?? (back?.closest('[aria-modal="true"]') && back)
  if (inside) return inside
  const open = find(`${HOLDER}[aria-modal="true"]`) ?? (back ? null : find(HOLDER))
  if (open) return open
  return find('textarea[aria-label="Message"]:not(:disabled)') ?? (back?.closest('[role="alertdialog"]') ? null : (back ?? null))
}

let stopIgnoring = (): void => {}

/**
 * Ignores a key still held down since the dialog, the second half of a double click and, when a key press answered the
 * dialog (`byKey`), an Enter right after it. After a click, or when main ended the request, Enter is meant.
 */
function ignoreLeftovers(byKey: boolean): void {
  const until = Date.now() + AFTER_MS
  const pressed = new Set<string>() // since the dialog went
  const stop = (e: Event): void => {
    e.preventDefault()
    e.stopImmediatePropagation()
  }
  const onKeyDown = (e: KeyboardEvent): void => {
    const early = Date.now() < until
    if (e.repeat ? !pressed.has(e.code) : byKey && early && e.key === 'Enter') return stop(e)
    if (e.repeat) return
    pressed.add(e.code)
    if (early) return
    // A new press ends the repeats of a key held before it, so there is nothing left to ignore.
    stopIgnoring()
  }
  const onClick = (e: MouseEvent): void => {
    if (e.detail > 1 && Date.now() < until) stop(e)
  }
  stopIgnoring()
  stopIgnoring = () => {
    window.removeEventListener('keydown', onKeyDown, true)
    window.removeEventListener('click', onClick, true)
  }
  window.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('click', onClick, true)
}
