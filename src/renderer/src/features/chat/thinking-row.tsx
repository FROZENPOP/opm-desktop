import { useState } from 'react'
import { Brain, ChevronRight } from 'lucide-react'
import styles from './tool-row.module.css'

/** A collapsed "Thought for Ns" row ("Thinking…" while it streams) that expands to the thinking text. */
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
    </div>
  )
}
