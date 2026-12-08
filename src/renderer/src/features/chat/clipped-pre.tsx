import { useMemo, useState } from 'react'
import { clip } from './tool-info'
import styles from './tool-row.module.css'

/** A <pre> that shows the head of a long text, with "Show all" for the rest. */
export function ClippedPre({ text, testId }: { text: string; testId?: string }): React.JSX.Element {
  const [all, setAll] = useState(false)
  const head = useMemo(() => clip(text), [text])
  const shown = all || head.hidden === 0 ? text : head.text
  return (
    <>
      <pre className={styles.pre} data-testid={testId}>
        {shown}
      </pre>
      {!all && head.hidden > 0 && (
        <button type="button" className={styles.more} onClick={() => setAll(true)}>
          Show all ({head.hidden.toLocaleString()} more {head.hidden === 1 ? 'line' : 'lines'})
        </button>
      )}
    </>
  )
}
