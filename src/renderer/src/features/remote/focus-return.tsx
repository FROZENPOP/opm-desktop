import { useEffect, useState, type RefObject } from 'react'

/** For this long after the dialog has gone, what was meant for it does nothing to what is under it. */
export const AFTER_MS = 500

/**
 * Around the whole queue of pairing requests: notes what had the focus before the first, and once the last is over
 * puts the focus back near it, but never on a button that does something: the dialog came up unasked, so a second
 * press of Enter must not go to an approval's "Allow once" (or to Delete, Send or Quit).
 * `answeredHere`: whether the request that ended last was answered in the dialog, or ended by itself.
 */
export function FocusReturn({ answeredHere, children }: { answeredHere: RefObject<boolean>; children: React.ReactNode }): React.JSX.Element {
  const [opener] = useState(() => document.activeElement)
  useEffect(() => {
    stopIgnoring() // the new dialog has a guard of its own
    let pressedAt = -Infinity // Enter or Space, in the dialog
    let down = false // a mouse button or finger
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Enter' || e.key === ' ') pressedAt = Date.now()
    }
    const onPointer = (e: PointerEvent): void => void (down = e.type === 'pointerdown' && e.button === 0)
    const off = listen({ keydown: onKeyDown, pointerdown: onPointer, pointerup: onPointer, pointercancel: onPointer })
    const over = (): void => {
      off()
      const byItself = !answeredHere.current
      ignoreLeftovers({ enter: byItself || Date.now() - pressedAt < AFTER_MS, clicks: byItself, down })
      restingPlace(opener)?.focus()
    }
    return over
  }, [opener, answeredHere])
  return <>{children}</>
}

/** Settings, the app's other modals (the quit question too) and the approval cards can hold the focus themselves. */
const MODAL = '[aria-modal="true"][tabindex]'
const HOLDER = `[role="dialog"][tabindex], ${MODAL}`

function restingPlace(opener: Element | null): HTMLElement | null {
  const find = (selector: string): HTMLElement | null => document.querySelector<HTMLElement>(selector)
  const back = opener instanceof HTMLElement && opener !== document.body && opener.isConnected ? opener : undefined
  if (back?.matches('textarea, input')) return back
  // The rest: the dialog it was in; an open image's Close button, the only thing to focus there; or, when it has gone
  // meanwhile (the pairing code was used up, the phone answered), the dialog that is open now.
  const inside = back?.closest<HTMLElement>(HOLDER) ?? (back?.closest('[aria-modal="true"]') && back)
  if (inside) return inside
  const open = find(MODAL) ?? (back ? null : find(HOLDER))
  if (open) return open
  return find('textarea[aria-label="Message"]:not(:disabled)') ?? (back?.closest('[role="alertdialog"]') ? null : (back ?? null))
}

type Listeners = { [K in keyof WindowEventMap]?: (e: WindowEventMap[K]) => void }

/** Listens before everything else in the window. Returns how to stop. */
function listen(on: Listeners): () => void {
  const all = Object.entries(on) as [string, EventListener][]
  for (const [type, f] of all) window.addEventListener(type, f, true)
  return () => {
    for (const [type, f] of all) window.removeEventListener(type, f, true)
  }
}

let stopIgnoring = (): void => {}

/**
 * For AFTER_MS, ignores what was meant for the dialog: the second half of a double click, always; every press and click
 * (`clicks`) when the request ended by itself, for then the owner's click may be on its way to a button that is gone,
 * with an approval's right under it; and Enter (`enter`) then too, or right after the key press that answered.
 * However long it takes, a key or button held down since the dialog (`down`) does nothing when it repeats or lets go.
 */
function ignoreLeftovers({ enter, clicks, down }: { enter: boolean; clicks: boolean; down: boolean }): void {
  const until = Date.now() + AFTER_MS
  const early = (): boolean => Date.now() < until
  const stop = (e: Event): void => {
    e.preventDefault()
    e.stopImmediatePropagation()
  }

  const pressed = new Set<string>() // keys, since the dialog went
  const offKeys = listen({
    keydown: (e) => {
      if (e.repeat ? !pressed.has(e.code) : enter && early() && e.key === 'Enter') return stop(e)
      if (e.repeat) return
      pressed.add(e.code)
      if (!early()) offKeys() // a new press ends the repeats of a key held before it
    }
  })
  const offPointer = listen({
    pointerdown: (e) => {
      if (!early()) return offPointer() // a press of its own, and so is its click
      if (!clicks) return
      down = e.button === 0 // no click follows another button's press
      stop(e)
    },
    mousedown: (e) => {
      if (clicks && early()) stop(e)
    },
    click: (e) => {
      if (early() ? clicks || down || e.detail > 1 : down) stop(e)
      down = false
    }
  })
  stopIgnoring()
  stopIgnoring = () => {
    offKeys()
    offPointer()
  }
}
