import { useState } from 'react'
import { X } from 'lucide-react'
import { TRASH } from '../../platform'
import { copyText } from './api'
import { useGone, type Gone } from './gone'
import styles from './gone.module.css'

/** Says which session went away, and gives back a message that was never sent. */
export function GoneLines(): React.JSX.Element | null {
  const gone = useGone((s) => s.gone)
  if (!gone.length) return null
  return (
    <div className={styles.stack}>
      {gone.map((g) => (
        <GoneLine key={g.id} gone={g} />
      ))}
    </div>
  )
}

function GoneLine({ gone: { id, title, what, kept, lost } }: { gone: Gone }): React.JSX.Element {
  const dismiss = useGone((s) => s.dismiss)
  const [copied, setCopied] = useState<string>()
  const copy = (text: string): Promise<void> =>
    copyText(text).then(
      () => setCopied('Copied'),
      () => setCopied("Couldn't copy it")
    )
  return (
    <div className={styles.line} role="status">
      <div className={styles.head}>
        <p>
          {what === 'left' ? (
            <>
              Pi went on in another conversation, which is shown here now.
              {kept && " The message you hadn't sent is still with the one before."}
            </>
          ) : (
            <>
              “{title}” was {what} from your phone. {what === 'archived' ? "It's under Archived in the sidebar" : `It's in the ${TRASH}`}
              {kept ? ", with the message you hadn't sent." : '.'}
            </>
          )}
        </p>
        <button type="button" className={styles.close} aria-label="Dismiss" title="Dismiss" onClick={() => dismiss(id)}>
          <X size={14} aria-hidden />
        </button>
      </div>
      {lost && (
        <>
          <p className={styles.muted}>You hadn&apos;t sent this:</p>
          {lost.text && <pre className={styles.text}>{lost.text}</pre>}
          {lost.files.length > 0 && <p className={styles.files}>Attached: {lost.files.join(', ')}</p>}
          {lost.text && (
            <button type="button" className={styles.copy} onClick={() => void copy(lost.text)}>
              {copied ?? 'Copy message'}
            </button>
          )}
        </>
      )}
    </div>
  )
}
