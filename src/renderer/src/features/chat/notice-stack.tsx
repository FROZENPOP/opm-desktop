import { useEffect } from 'react'
import { X } from 'lucide-react'
import { useNotices, type Notice } from './notices'
import styles from './notices.module.css'

export const NOTICE_MS = 5000

/** The command notices, bottom right like the extension toasts; each fades after 5 s. */
export function NoticeStack(): React.JSX.Element | null {
  const notices = useNotices((s) => s.notices)
  if (!notices.length) return null
  return (
    <div className={styles.stack}>
      {notices.map((n) => (
        <NoticeView key={n.id} notice={n} />
      ))}
    </div>
  )
}

function NoticeView({ notice }: { notice: Notice }): React.JSX.Element {
  const dismiss = useNotices((s) => s.dismiss)
  useEffect(() => {
    const t = setTimeout(() => dismiss(notice.id), NOTICE_MS)
    return () => clearTimeout(t)
  }, [notice.id, dismiss])
  return (
    <div className={styles.notice} role="status">
      <span className={styles.message}>{notice.message}</span>
      {notice.action && (
        <button
          type="button"
          className={styles.action}
          onClick={() => {
            notice.action?.run()
            dismiss(notice.id)
          }}
        >
          {notice.action.label}
        </button>
      )}
      <button type="button" className={styles.close} aria-label="Dismiss notification" onClick={() => dismiss(notice.id)}>
        <X size={14} aria-hidden />
      </button>
    </div>
  )
}
