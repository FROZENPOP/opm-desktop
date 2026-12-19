import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown } from 'lucide-react'
import type { SessionKey } from '../../../../shared/ipc'
import { usePiStore, type SessionState } from '../../store'
import { FindBar } from '../find/find-bar'
import { onFindRequest } from '../find/find-request'
import { compactionLine } from './builtins'
import { MessageView, type ToolResultMessage } from './message-view'
import styles from './transcript.module.css'

const STATUS_LINE: Partial<Record<SessionState['status'], string>> = {
  compacting: 'Compacting the conversation…',
  retrying: 'Retrying…'
}

/** The conversation log. Follows new content while scrolled to the bottom. */
export function Transcript({ sessionKey }: { sessionKey: SessionKey }): React.JSX.Element | null {
  const messages = usePiStore((st) => st.sessions[sessionKey]?.messages)
  const status = usePiStore((st) => st.sessions[sessionKey]?.status)
  const tools = usePiStore((st) => st.sessions[sessionKey]?.tools)
  const thinkingTimes = usePiStore((st) => st.sessions[sessionKey]?.thinkingTimes)
  const compaction = usePiStore((st) => st.sessions[sessionKey]?.compaction)
  const error = usePiStore((st) => st.sessions[sessionKey]?.error)
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const [atBottom, setAtBottom] = useState(true)
  // Where the last scroll left the view, to tell the user scrolling up from content growing below it.
  const lastTop = useRef(0)

  const toBottom = (): void => {
    const el = scroller.current
    if (!el) return
    el.scrollTop = el.scrollHeight
    lastTop.current = el.scrollTop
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
    // Content that grew after the last scroll to the bottom (a code block's highlight landing between two store
    // updates) isn't the user leaving: while following, only moving up stops it.
    if (follow.current && !bottom && el.scrollTop >= lastTop.current) return toBottom()
    lastTop.current = el.scrollTop
    follow.current = bottom && !pinned.current
    setAtBottom(follow.current)
  }

  // Find (Ctrl+F): 0 while closed (nothing mounted, nothing observed); each Ctrl+F bumps it to refocus the field.
  const [find, setFind] = useState(0)
  useEffect(
    () =>
      onFindRequest(() => {
        // Hidden (the right pane covers a narrow window): a bar nobody can see would be no use.
        if (scroller.current && getComputedStyle(scroller.current).visibility !== 'hidden') setFind((n) => n + 1)
      }),
    []
  )
  // Switching session closes it.
  const [findKey, setFindKey] = useState(sessionKey)
  if (findKey !== sessionKey) {
    setFindKey(sessionKey)
    setFind(0)
  }
  // Set once find has moved to a match: until the user scrolls or jumps, reaching the bottom doesn't follow again.
  const pinned = useRef(false)
  const leave = (): void => {
    pinned.current = true
    follow.current = false
    setAtBottom(false)
  }
  const closeFind = (): void => {
    pinned.current = false
    setFind(0)
  }
  const userScrolls = (): void => void (pinned.current = false)

  const jump = (): void => {
    pinned.current = false
    follow.current = true
    setAtBottom(true)
    toBottom()
  }
  // Another session starts without what find did to this one.
  useLayoutEffect(() => {
    pinned.current = false
  }, [sessionKey])

  const results = useMemo(() => {
    const map = new Map<string, ToolResultMessage>()
    for (const m of messages ?? []) if (m.role === 'toolResult') map.set(m.toolCallId, m)
    return map
  }, [messages])
  if (!messages || !status || !tools) return null
  const statusLine = STATUS_LINE[status]
  const running = status !== 'idle' && status !== 'exited'

  return (
    <div className={styles.wrap}>
      {find > 0 && <FindBar root={content} scroller={scroller} focusRequest={find} onLeave={leave} onClose={closeFind} />}
      <div
        ref={scroller}
        className={styles.scroller}
        onScroll={onScroll}
        onWheel={userScrolls}
        onPointerDown={userScrolls}
        onTouchStart={userScrolls}
        onKeyDown={userScrolls}
      >
        <div ref={content} className={styles.column} role="log" aria-live="polite" aria-label="Conversation">
          {messages.map((m, i) => (
            <MessageView
              key={i}
              message={m}
              sessionKey={sessionKey}
              running={running}
              tools={tools}
              thinkingTimes={thinkingTimes}
              results={results}
              isLast={i === messages.length - 1}
            />
          ))}
          {compaction && !statusLine && (
            <div role="status" className={styles.statusLine} data-testid="compacted">
              {compactionLine(compaction)}
            </div>
          )}
          {statusLine && (
            <div role="status" className={styles.statusLine}>
              {statusLine}
            </div>
          )}
          {error && (
            <pre role="alert" className={styles.error}>
              {error}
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
