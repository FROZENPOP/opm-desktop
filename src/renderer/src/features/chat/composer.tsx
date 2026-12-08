import { useEffect, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { ArrowUp, Square, X } from 'lucide-react'
import { usePiStore, type SessionState } from '../../store'
import { Stats } from './stats'
import styles from './composer.module.css'

const appendLines = (draft: string, texts: string[]): string => [draft, ...texts].filter(Boolean).join('\n')

const isBusy = (s: SessionState | undefined): boolean =>
  s !== undefined && (s.status === 'running' || s.status === 'compacting' || s.status === 'retrying')

/**
 * Idle: Enter sends, Shift+Enter is a newline. Running: Enter steers, Alt+Enter queues a follow-up,
 * Esc (anywhere) or the Stop button aborts.
 */
export function Composer({
  session,
  controls,
  voice,
  dialog
}: {
  session?: SessionState
  controls: ReactNode
  dialog?: ReactNode
  voice?: (insert: (text: string) => void) => ReactNode
}): React.JSX.Element {
  const { prompt, steer, followUp, abort, removeQueued } = usePiStore.getState()
  const [draft, setDraft] = useState('')
  const [input, setInput] = useState<HTMLTextAreaElement | null>(null)

  /** Put text at the caret, with a space on either side where it would touch other text, and focus the box. */
  const insert = (text: string): void => {
    if (!input || !text) return
    const { value, selectionStart: start, selectionEnd: end } = input
    const before = value.slice(0, start)
    const after = value.slice(end)
    const head = before && !/\s$/.test(before) ? ' ' : ''
    const tail = after && !/^\s/.test(after) ? ' ' : ''
    const caret = start + head.length + text.length + tail.length
    flushSync(() => setDraft(before + head + text + tail + after))
    input.focus()
    input.setSelectionRange(caret, caret)
  }
  const busy = isBusy(session)
  const disabled = !session || session.status === 'exited'
  const key = session?.key

  /** Put texts that never reached Pi (or came back out of its queue) back into the draft, one per line. */
  const restore = (texts: string[]): void => setDraft((d) => appendLines(d, texts))
  const stop = (k: string): void => void abort(k).then(restore)

  useEffect(() => {
    if (!busy || !key) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.defaultPrevented) void abort(key).then((t) => setDraft((d) => appendLines(d, t)))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, key, abort])

  const submit = (asFollowUp: boolean): void => {
    const text = draft.trim()
    if (!key || disabled || !text) return
    setDraft('')
    const send = !busy ? prompt : asFollowUp ? followUp : steer
    void send(key, text).then((ok) => ok || restore([text]))
  }

  const chips = session
    ? [
        ...session.queue.steering.map((text, index) => ({ kind: 'steering' as const, text, index })),
        ...session.queue.followUp.map((text, index) => ({ kind: 'followUp' as const, text, index }))
      ]
    : []

  return (
    <div className={styles.dock}>
      <div className={styles.column}>
        {chips.length > 0 && (
          <ul className={styles.chips} aria-label="Queued messages">
            {chips.map((c) => (
              <li key={`${c.kind}-${c.index}`} className={styles.chip} data-kind={c.kind}>
                <span className={styles.chipKind}>{c.kind === 'steering' ? 'Steer' : 'Follow-up'}</span>
                <span className={styles.chipText}>{c.text}</span>
                <button
                  type="button"
                  className={styles.icon}
                  aria-label={`Remove queued message: ${c.text}`}
                  onClick={() => key && void removeQueued(key, c.kind, c.text).then(restore)}
                >
                  <X size={12} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
        {dialog}
        <div className={styles.box}>
          <textarea
            ref={setInput}
            aria-label="Message"
            className={styles.input}
            rows={1}
            value={draft}
            disabled={disabled}
            placeholder={
              !session
                ? 'Choose a folder to start'
                : busy
                  ? 'Enter to steer, Alt+Enter to queue a follow-up'
                  : 'Message Pi'
            }
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                submit(e.altKey)
              }
            }}
          />
          <div className={styles.bar}>
            <div className={styles.tools}>
              {voice?.(insert)}
              <div className={styles.controls}>{controls}</div>
            </div>
            {session && <Stats session={session} />}
            {busy ? (
              <button type="button" className={styles.send} aria-label="Stop" onClick={() => key && stop(key)}>
                <Square size={14} aria-hidden fill="currentColor" />
              </button>
            ) : (
              <button
                type="button"
                className={styles.send}
                aria-label="Send"
                disabled={disabled || !draft.trim()}
                onClick={() => submit(false)}
              >
                <ArrowUp size={16} aria-hidden />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
