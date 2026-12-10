import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown } from 'lucide-react'
import type { SessionState } from '../../store'
import { compactionLine } from './builtins'
import { MessageView, type ToolResultMessage } from './message-view'
import styles from './transcript.module.css'

const STATUS_LINE: Partial<Record<SessionState['status'], string>> = {
  compacting: 'Compacting the conversation…',
  retrying: 'Retrying…'
}

/** The conversation log. Follows new content while scrolled to the bottom. */
export function Transcript({ session }: { session: SessionState }): React.JSX.Element {
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const [atBottom, setAtBottom] = useState(true)

  const toBottom = (): void => {
    const el = scroller.current
    if (el) el.scrollTop = el.scrollHeight
  }

  // New state (messages, deltas, tool output): stay pinned if we were at the bottom.
  useLayoutEffect(() => {
    if (follow.current) toBottom()
  })
  // Growth that doesn't come from the store (a row expanding, a code block highlighting).
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined' || !content.current) return
    const ro = new ResizeObserver(() => follow.current && toBottom())
    ro.observe(content.current)
    return () => ro.disconnect()
  }, [])

  const onScroll = (): void => {
    const el = scroller.current
    if (!el) return
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 32
    follow.current = bottom
    setAtBottom(bottom)
  }

  const jump = (): void => {
    follow.current = true
    setAtBottom(true)
    toBottom()
  }

  const results = new Map<string, ToolResultMessage>()
  for (const m of session.messages) if (m.role === 'toolResult') results.set(m.toolCallId, m)
  const statusLine = STATUS_LINE[session.status]

  return (
    <div className={styles.wrap}>
      <div ref={scroller} className={styles.scroller} onScroll={onScroll}>
        <div ref={content} className={styles.column} role="log" aria-live="polite" aria-label="Conversation">
          {session.messages.map((m, i) => (
            <MessageView
              key={i}
              message={m}
              session={session}
              results={results}
              isLast={i === session.messages.length - 1}
            />
          ))}
          {session.compaction && !statusLine && (
            <div role="status" className={styles.statusLine} data-testid="compacted">
              {compactionLine(session.compaction)}
            </div>
          )}
          {statusLine && (
            <div role="status" className={styles.statusLine}>
              {statusLine}
            </div>
          )}
          {session.error && (
            <pre role="alert" className={styles.error}>
              {session.error}
            </pre>
          )}
        </div>
      </div>
      {!atBottom && (
        <button type="button" className={styles.jump} onClick={jump}>
          <ArrowDown size={14} aria-hidden /> Jump to latest
        </button>
      )}
    </div>
  )
}
