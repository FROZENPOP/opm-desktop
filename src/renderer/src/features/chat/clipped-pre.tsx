import { useMemo, useState } from 'react'
import { clip } from './tool-info'
import styles from './tool-row.module.css'

/** A <pre> that shows the head of a long text, with "Show all" for the rest. */
export function ClippedPre({ text, testId }: { text: string; testId?: string }): React.JSX.Element {
  const [all, setAll] = useState(false)
  const head = useMemo(() => clip(text), [text])
  const shown = all || !head.more ? text : head.text
  return (
    <>
      <pre className={styles.pre} data-testid={testId}>
        {shown}
      </pre>
      {!all && head.more && (
        <button type="button" className={styles.more} onClick={() => setAll(true)}>
          Show all ({head.more})
        </button>
      )}
    </>
  )
}
