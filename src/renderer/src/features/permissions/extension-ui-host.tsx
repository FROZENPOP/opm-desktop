import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { usePiStore } from '../../store'
import { onExtensionUiRequest, sendLevel } from './api'
import { savedLevel } from './level'
import { usePending } from './pending'
import { ToastView } from './toast-view'
import styles from './toasts.module.css'

/**
 * Mounted once at the shell root. Collects extension UI requests per session, drops a session's dialogs when its run
 * settles, it exits or closes, and those from a folder its Pi has left; sends the saved permission level to every session as it opens, and shows the active
 * session's toasts. The dialog card itself is ExtensionUiCard, rendered by chat above the composer.
 */
export function ExtensionUiHost(): React.JSX.Element | null {
  useEffect(() => onExtensionUiRequest((key, request) => usePending.getState().add(key, request, usePiStore.getState().sessions[key]?.cwd)), [])
  // Answered on the phone: its card and its count of approvals waiting go.
  useEffect(() => window.pi.onDialogSettled?.((key, id) => usePending.getState().remove(key, id)), [])

  useEffect(
    () =>
      usePiStore.subscribe((st, prev) => {
        const { dropSession, movedTo, add } = usePending.getState()
        for (const [key, s] of Object.entries(st.sessions)) {
          const before = prev.sessions[key]
          if (before && s.cwd !== undefined && s.cwd !== before.cwd) movedTo(key, s.cwd)
          if (!before) {
            if (s.status !== 'exited') void applyLevel(key, add)
          } else if (before.status !== s.status && (s.status === 'idle' || s.status === 'exited')) {
            dropSession(key, false)
          }
        }
        for (const key of Object.keys(prev.sessions)) if (!st.sessions[key]) dropSession(key, true)
      }),
    []
  )

  const activeKey = usePiStore((s) => s.activeKey)
  const toasts = usePending((s) => s.toasts)
  const shown = toasts.filter((t) => t.key === activeKey)
  if (!shown.length) return null
  return createPortal(
    <div className={styles.stack} aria-live="polite">
      {shown.map((t) => (
        <ToastView key={t.id} toast={t} />
      ))}
    </div>,
    document.body
  )
}

async function applyLevel(key: string, add: ReturnType<typeof usePending.getState>['add']): Promise<void> {
  const level = savedLevel()
  let error: string | undefined
  try {
    const r = await sendLevel(key, level)
    if (!r.ok) error = r.error
  } catch (e) {
    error = e instanceof Error ? e.message : String(e)
  }
  if (error !== undefined) {
    add(key, {
      type: 'extension_ui_request',
      id: `opm-level-${Date.now()}`,
      method: 'notify',
      notifyType: 'error',
      message: `Couldn't apply the permission level "${level}" to this session: ${error}`
    })
  }
}
