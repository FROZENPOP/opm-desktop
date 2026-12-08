import { useEffect } from 'react'
import { X } from 'lucide-react'
import { usePending, type Toast } from './pending'
import styles from './toasts.module.css'

export const TOAST_MS = 5000

/** One notification. Info and warnings fade after 5 s from when they are first shown; errors stay until dismissed. */
export function ToastView({ toast }: { toast: Toast }): React.JSX.Element {
  const dismiss = usePending((s) => s.dismissToast)
  const sticky = toast.kind === 'error'
  useEffect(() => {
    if (sticky) return
    const t = setTimeout(() => dismiss(toast.id), TOAST_MS)
    return () => clearTimeout(t)
  }, [sticky, toast.id, dismiss])
  return (
    <div className={styles.toast} data-kind={toast.kind} role={sticky ? 'alert' : 'status'}>
      <span className={styles.message}>{toast.message}</span>
      <button type="button" className={styles.close} aria-label="Dismiss notification" onClick={() => dismiss(toast.id)}>
        <X size={14} aria-hidden />
      </button>
    </div>
  )
}
