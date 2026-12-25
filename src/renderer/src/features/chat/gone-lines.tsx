import { useState } from 'react'
import { X } from 'lucide-react'
import { TRASH } from '../../platform'
import { usePiStore } from '../../store'
import { copyText } from './api'
import { useGone, type Gone } from './gone'
import { give } from './returns'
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

/** What happened to messages of a conversation that Pi left. */
function leftNote({ title, behind, kept, refused, waiting, photos }: Gone): string {
  const one = behind ? `“${title}”` : 'the one before'
  return [
    behind ? `Pi went on from ${one} in another conversation.` : 'Pi went on in another conversation, which is shown here now.',
    kept && `The message you hadn't sent is still with ${one}.`,
    refused && `The message you sent last wasn't delivered. It's back with ${one}.`,
    waiting && (waiting === 1 ? `A message that was still queued wasn't delivered. It's back with ${one}.` : `${waiting} messages that were still queued weren't delivered. They're back with ${one}.`),
    photos && (photos === 1 ? "The photo that was queued isn't back: attach it again." : `The ${photos} photos that were queued aren't back: attach them again.`)
  ]
    .filter(Boolean)
    .join(' ')
}

function GoneLine({ gone }: { gone: Gone }): React.JSX.Element {
  const { id, title, what, kept, lost } = gone
  const dismiss = useGone((s) => s.dismiss)
  const front = usePiStore((s) => (s.activeKey ? s.sessions[s.activeKey] : undefined))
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
            leftNote(gone)
          ) : what === 'closed' ? (
            `“${title}” couldn't be moved, or opened again.`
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
      {lost && (lost.text || lost.files.length > 0) && (
        <>
          <p className={styles.muted}>{what === 'left' ? "This wasn't sent:" : "You hadn't sent this:"}</p>
          {lost.text && <pre className={styles.text}>{lost.text}</pre>}
          {lost.files.length > 0 && <p className={styles.files}>Attached: {lost.files.join(', ')}</p>}
          {lost.text && (
            <button type="button" className={styles.copy} onClick={() => void copy(lost.text)}>
              {copied ?? 'Copy message'}
            </button>
          )}
          {lost.files.length > 0 && front && front.status !== 'exited' && (
            <button
              type="button"
              className={styles.copy}
              onClick={() => {
                dismiss(id)
                give(front, lost, 'waiting')
              }}
            >
              Put it in the message box
            </button>
          )}
        </>
      )}
    </div>
  )
}
