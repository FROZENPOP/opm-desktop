import { useEffect, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { ArrowUp, Paperclip, Square, X } from 'lucide-react'
import { usePiStore, type SessionState } from '../../store'
import { AttachmentChips } from './attachment-chips'
import { inlineFiles, limitImages, readAttachments, toImages, type Attachment } from './attachments'
import { drafts } from './drafts'
import { Stats } from './stats'
import styles from './composer.module.css'

const appendLines = (draft: string, texts: string[]): string => [draft, ...texts].filter(Boolean).join('\n')

const isBusy = (s: SessionState | undefined): boolean =>
  s !== undefined && (s.status === 'running' || s.status === 'compacting' || s.status === 'retrying')

/**
 * Attachments come from the paperclip, paste and drag-drop; they stay until a send succeeds.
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
  const saved = session ? drafts.get(session.key) : undefined
  const [draft, setDraft] = useState(saved?.text ?? '')
  const [input, setInput] = useState<HTMLTextAreaElement | null>(null)
  const [attachments, setAttachments] = useState<Attachment[]>(saved?.attachments ?? [])
  // The latest attachments for async adds; changed only through update(), in event handlers.
  const current = useRef<Attachment[]>(saved?.attachments ?? [])
  const update = (fn: (cur: Attachment[]) => Attachment[]): void => {
    current.current = fn(current.current)
    setAttachments(current.current)
  }
  const [refused, setRefused] = useState<string[]>([])
  const [dragging, setDragging] = useState(false)
  const [sending, setSending] = useState(false)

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
  // A new session, or Ctrl+N landing on the empty one, puts the caret here.
  const focusRequest = usePiStore((s) => s.composerFocus)
  useEffect(() => {
    if (focusRequest) input?.focus()
  }, [focusRequest, input])

  // Keep the draft for this session, and tell the store: a session with a draft is never closed as empty.
  const draftKey = session?.key
  useEffect(() => {
    if (!draftKey) return
    const kept = draft !== '' || attachments.length > 0
    if (kept) drafts.set(draftKey, { text: draft, attachments })
    else drafts.delete(draftKey)
    // While a send is on its way the box is already empty, but the session isn't: its first message is in flight.
    usePiStore.getState().setDraft(draftKey, kept || sending)
  }, [draftKey, draft, attachments, sending])
  // A closed session's draft goes with it.
  useEffect(
    () => () => {
      if (draftKey && !usePiStore.getState().sessions[draftKey]) drafts.delete(draftKey)
    },
    [draftKey]
  )

  const busy = isBusy(session)
  const disabled = !session || session.status === 'exited'
  const key = session?.key
  const modelInput = session?.model?.input
  const imagesBlocked = modelInput !== undefined && !modelInput.includes('image')
  const blocked = imagesBlocked && attachments.some((a) => a.kind === 'image')

  const add = async (files: File[]): Promise<void> => {
    if (disabled || !files.length) return
    const read = await readAttachments(files)
    // Count images against the attachments as they are now, not when this read started.
    const { kept, errors } = limitImages(current.current, read.added)
    setRefused([...read.errors, ...errors])
    if (kept.length) update((cur) => [...cur, ...kept])
  }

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
    if (!key || disabled || sending || blocked || (!text && !attachments.length)) return
    const sent = attachments
    const message = inlineFiles(
      text,
      sent.flatMap((a) => (a.kind === 'text' ? [a] : []))
    )
    setDraft('')
    setSending(true)
    const send = !busy ? prompt : asFollowUp ? followUp : steer
    void send(key, message, toImages(sent)).then((ok) => {
      setSending(false)
      if (!ok) return restore([text])
      update((cur) => cur.filter((a) => !sent.includes(a)))
      setRefused([])
    })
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
        <div
          className={styles.box}
          data-dragging={dragging || undefined}
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes('Files')) return
            e.preventDefault() // also keeps Electron from opening the dropped file
            e.dataTransfer.dropEffect = disabled ? 'none' : 'copy'
            setDragging(!disabled)
          }}
          onDragLeave={(e) => {
            if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setDragging(false)
          }}
          onDrop={(e) => {
            if (!e.dataTransfer.types.includes('Files')) return
            e.preventDefault()
            setDragging(false)
            void add([...e.dataTransfer.files])
          }}
        >
          {dragging && (
            <div className={styles.dropTarget} aria-hidden>
              Drop files to attach
            </div>
          )}
          {attachments.length > 0 && (
            <AttachmentChips
              attachments={attachments}
              imagesBlocked={imagesBlocked}
              onRemove={(id) => update((cur) => cur.filter((a) => a.id !== id))}
            />
          )}
          {(refused.length > 0 || blocked || session?.actionError) && (
            <div role="alert" className={styles.notice}>
              {session?.actionError && <p>{session.actionError}</p>}
              {blocked && (
                <p>{`${session?.model?.id ?? 'This model'} can't read images. Remove them to send.`}</p>
              )}
              {refused.map((r) => (
                <p key={r}>{r}</p>
              ))}
            </div>
          )}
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
            onPaste={(e) => {
              // Files without plain text (a screenshot, files copied in Explorer) attach; anything with text pastes it.
              const files = [...e.clipboardData.files]
              if (!files.length || e.clipboardData.types.includes('text/plain')) return
              e.preventDefault()
              void add(files)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                submit(e.altKey)
              }
            }}
          />
          {/* One row that never wraps. Left: Attach, then the permission chip (from `controls`). Right, by CSS order:
              the model chip (controls), stats, mic, Send. */}
          <div className={styles.bar}>
            <label className={styles.tool} aria-disabled={disabled || undefined} title="Attach images or text files">
              <Paperclip size={16} aria-hidden />
              <input
                type="file"
                multiple
                className={styles.fileInput}
                aria-label="Attach files"
                disabled={disabled}
                onChange={(e) => {
                  void add([...(e.target.files ?? [])])
                  e.target.value = '' // the same file can be picked again
                }}
              />
            </label>
            <div className={styles.controls}>{controls}</div>
            {session && <Stats session={session} />}
            <div className={styles.voice}>{voice?.(insert)}</div>
            {busy ? (
              <button type="button" className={styles.send} aria-label="Stop" onClick={() => key && stop(key)}>
                <Square size={14} aria-hidden fill="currentColor" />
              </button>
            ) : (
              <button
                type="button"
                className={styles.send}
                aria-label="Send"
                disabled={disabled || sending || blocked || (!draft.trim() && !attachments.length)}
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
