import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { errorMessage, UNKNOWN_FOLDER } from '../../store'
import { VisiblePath } from '../../visible-path'
import { visibleLines, visibleText } from '../../visible-text'
import { respondExtensionUi, type ExtensionUiResponse } from './api'
import { usePending, type DialogRequest } from './pending'
import styles from './dialog-card.module.css'

/** Pi's approval select from opm-permissions: Allow once / Allow <tool> for this session / Deny. */
const isApproval = (d: DialogRequest): boolean =>
  d.method === 'select' &&
  d.options.length === 3 &&
  d.options[0] === 'Allow once' &&
  /^Allow .+ for this session$/.test(d.options[1]) &&
  d.options[2] === 'Deny'

/** Main's refusal of a second answer: the phone's came first, or Pi stopped waiting. */
const ALREADY_ANSWERED = 'Already answered'

/** The composer box: it shares an ancestor with the card (chat's composer column), however many wrappers sit between. */
function messageBox(card: HTMLElement): HTMLElement | null | undefined {
  const message = 'textarea[aria-label="Message"]'
  return card.closest(`:has(${message})`)?.querySelector<HTMLElement>(message)
}

/** For this long after a card appears its buttons do nothing. */
export const SETTLE_MS = 500

/**
 * A card comes unasked, often right where another was: the phone answers one and the next takes its place. A click meant
 * for the first must not approve the second, so a button works only once the card has been there for SETTLE_MS, and only
 * for a press that began on it after that. `aria-disabled` says so to whoever can't see it. The keys go by the same rule:
 * one that was down before (it repeats), or that went down elsewhere or too early, presses nothing however late it is
 * let go. `guard` is for the buttons, `keyGuard` for the whole card, as Enter in its text field answers too.
 */
function useSettled(): {
  settled: boolean
  guard: Pick<React.DOMAttributes<HTMLElement>, 'onPointerDownCapture' | 'onClickCapture'>
  keyGuard: Pick<React.DOMAttributes<HTMLElement>, 'onKeyDownCapture' | 'onKeyUpCapture'>
} {
  const [settled, setSettled] = useState(false)
  const pressed = useRef(false)
  const down = useRef(new Map<string, EventTarget>()) // Enter and Space: where a press that counts began
  const stale = (e: KeyboardEvent): boolean => {
    const el = e.target as HTMLElement
    const answers = el.tagName === 'BUTTON' || (el.tagName === 'INPUT' && e.key === 'Enter')
    return answers && down.current.get(e.key) !== el
  }
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), SETTLE_MS)
    return () => clearTimeout(timer)
  }, [])
  return {
    settled,
    guard: {
      onPointerDownCapture: () => void (pressed.current = settled),
      onClickCapture: (e) => {
        const own = e.detail === 0 || pressed.current // 0: from the keyboard (see keyGuard), or a screen reader
        pressed.current = false
        if (!settled || !own) e.stopPropagation()
      }
    },
    keyGuard: {
      onKeyDownCapture: (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return
        if (!e.repeat) {
          if (settled) down.current.set(e.key, e.target)
          else down.current.delete(e.key)
        }
        if (!stale(e)) return
        e.preventDefault() // no click, now or when the key is let go
        e.stopPropagation()
      },
      onKeyUpCapture: (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return
        if (stale(e)) e.preventDefault()
        down.current.delete(e.key)
      }
    }
  }
}

const STYLE_BY_INDEX = ['primary', 'secondary', 'danger'] as const

/**
 * One extension dialog (select, confirm, input, editor). Esc or Cancel answers `cancelled: true`. An approval names
 * the folder its command runs in: the request's own, never the session's, which may be another one by then.
 */
export function DialogCard({ sessionKey, dialog }: { sessionKey: string; dialog: DialogRequest }): React.JSX.Element {
  const remove = usePending((s) => s.remove)
  const [text, setText] = useState(
    dialog.method === 'editor' ? (dialog.prefill ?? '') : ''
  )
  const [error, setError] = useState<string>()
  const card = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const folderId = useId()
  const approval = isApproval(dialog)

  const answered = useRef(false)
  const { settled, guard, keyGuard } = useSettled()
  const waiting = !settled || undefined

  // Focus moves to the card itself, never to a button: Enter or Space from someone mid-typing must not approve.
  useEffect(() => {
    // One that is taller than the window starts at its beginning; the focus alone would scroll past that.
    card.current?.focus({ preventScroll: true })
    card.current?.scrollIntoView?.({ block: 'start' })
  }, [])
  // The card can go while it has the focus (the phone answered): the message box gets it, until a next card takes it.
  useLayoutEffect(() => {
    const el = card.current
    return () => {
      if (el?.contains(document.activeElement)) messageBox(el)?.focus()
    }
  }, [])

  /** Answers once: a double-click, or Esc after Deny, is ignored. A failed send can be retried. */
  const answer = async (body: Omit<ExtensionUiResponse, 'id'>): Promise<void> => {
    if (answered.current) return
    answered.current = true
    setError(undefined)
    const composer = card.current && messageBox(card.current)
    try {
      await respondExtensionUi(sessionKey, { id: dialog.id, ...body } as ExtensionUiResponse)
    } catch (e) {
      if (errorMessage(e) === ALREADY_ANSWERED) {
        const { add } = usePending.getState()
        add(sessionKey, { type: 'extension_ui_request', id: `answered-${dialog.id}`, method: 'notify', notifyType: 'info', message: ALREADY_ANSWERED })
        return remove(sessionKey, dialog.id)
      }
      answered.current = false
      setError(`Couldn't send the answer to Pi: ${e instanceof Error ? e.message : String(e)}`)
      return
    }
    remove(sessionKey, dialog.id)
    if (!usePending.getState().dialogs[sessionKey]?.length) composer?.focus()
  }
  const cancel = (): Promise<void> => answer({ cancelled: true })

  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return
    e.preventDefault()
    e.stopPropagation() // Esc answers the dialog; it must not also stop the run
    if (!e.repeat) void cancel() // held from before the card, it was meant for something else
  }

  let body: React.ReactNode
  let actions: React.ReactNode
  if (dialog.method === 'select') {
    actions = dialog.options.map((option, i) => (
      <button
        key={`${i} ${option}`}
        type="button"
        aria-disabled={waiting}
        className={styles.button}
        data-style={approval ? STYLE_BY_INDEX[i] : 'secondary'}
        onClick={() => void answer({ value: option })}
      >
        {approval && i === 1 ? 'Allow for session' : visibleText(option)}
      </button>
    ))
  } else if (dialog.method === 'confirm') {
    body = dialog.message && <p className={styles.message}>{visibleLines(dialog.message, true)}</p>
    actions = (
      <>
        <button type="button" aria-disabled={waiting} className={styles.button} data-style="primary" onClick={() => void answer({ confirmed: true })}>
          Yes
        </button>
        <button type="button" aria-disabled={waiting} className={styles.button} data-style="secondary" onClick={() => void answer({ confirmed: false })}>
          No
        </button>
      </>
    )
  } else {
    const submit = (): Promise<void> => answer({ value: text })
    body =
      dialog.method === 'input' ? (
        <input
          className={styles.field}
          aria-labelledby={titleId}
          placeholder={dialog.placeholder}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              void submit()
            }
          }}
        />
      ) : (
        <textarea
          className={styles.field}
          aria-labelledby={titleId}
          rows={6}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      )
    actions = (
      <button type="button" aria-disabled={waiting} className={styles.button} data-style="primary" onClick={() => void submit()}>
        Submit
      </button>
    )
  }

  return (
    <div
      ref={card}
      className={styles.card}
      role="dialog"
      tabIndex={-1}
      aria-labelledby={titleId}
      aria-describedby={approval ? folderId : undefined}
      data-card
      data-approval={approval || undefined}
      onKeyDown={onKey}
      {...keyGuard}
    >
      <div id={titleId} className={styles.title}>
        {visibleLines(dialog.title, !dialog.title.startsWith('Allow bash: '))}
      </div>
      {approval && (
        <p id={folderId} className={`${styles.message} ${styles.folder}`}>
          {dialog.cwd ? (
            <>
              In <VisiblePath path={dialog.cwd} />
            </>
          ) : (
            UNKNOWN_FOLDER
          )}
        </p>
      )}
      {body}
      <div className={styles.actions} {...guard}>
        {actions}
        {!approval && (
          <button type="button" aria-disabled={waiting} className={styles.button} data-style="quiet" onClick={() => void cancel()}>
            Cancel
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
    </div>
  )
}
