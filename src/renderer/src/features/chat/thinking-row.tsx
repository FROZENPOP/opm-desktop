import { useState } from 'react'
import { Brain, ChevronRight } from 'lucide-react'
import styles from './tool-row.module.css'

/**
 * A collapsed "Thought for Ns" row that expands to the thinking text. While it streams it reads "Thinking…" and,
 * collapsed, shows the latest lines live, so a slow model visibly makes progress.
 */
export function ThinkingRow({
  text,
  streaming,
  ms
}: {
  text: string
  streaming: boolean
  ms?: number
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const label = streaming ? 'Thinking…' : ms !== undefined ? `Thought for ${Math.max(1, Math.round(ms / 1000))}s` : 'Thought'
  return (
    <div className={styles.row} data-kind="thinking">
      <button type="button" className={styles.head} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <ChevronRight size={14} className={styles.chevron} aria-hidden />
        <Brain size={14} aria-hidden />
        <span className={streaming ? styles.pulse : undefined}>{label}</span>
      </button>
      {open && <div className={styles.thinking}>{text || 'No thinking text.'}</div>}
      {streaming && !open && text.trim() && (
        // The tail only: the whole text re-renders on every delta. Hidden from screen readers (the log would read
        // every delta); expanding the row gives the full text.
        <div className={styles.thinkingLive} data-testid="thinking-live" aria-hidden>
          <div>{text.slice(-600).trimEnd()}</div>
        </div>
      )}
    </div>
  )
}
