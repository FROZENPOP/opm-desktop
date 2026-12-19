import { useState } from 'react'
import { Undo2 } from 'lucide-react'
import { usePiStore } from '../../store'
import { canUndo } from './diff-model'
import styles from './diff-pane.module.css'

/** "Undo last run": sends the `/opm-undo` prompt; the extension's confirm card does the rest. */
export function UndoButton({ alone = false }: { alone?: boolean }): React.JSX.Element | null {
  const key = usePiStore((s) => s.activeKey)
  const can = usePiStore((s) => {
    const session = s.activeKey ? s.sessions[s.activeKey] : undefined
    return session ? canUndo(session) : false
  })
  const [state, setState] = useState<{ key?: string; busy?: boolean; error?: string }>({})
  if (!key || !can) return null
  const mine = state.key === key

  const undo = async (): Promise<void> => {
    setState({ key, busy: true })
    try {
      const r = await window.pi.send(key, { type: 'prompt', message: '/opm-undo' })
      setState(r.ok ? {} : { key, error: r.error })
    } catch (e) {
      setState({ key, error: e instanceof Error ? e.message : String(e) })
    }
  }

  return (
    <div className={alone ? `${styles.undoBar} ${styles.undoAlone}` : styles.undoBar}>
      <button type="button" className={styles.undo} disabled={mine && state.busy} onClick={() => void undo()}>
        <Undo2 size={14} aria-hidden="true" />
        Undo last run
      </button>
      {mine && state.error && (
        <span className={styles.undoError} role="alert">
          {state.error}
        </span>
      )}
    </div>
  )
}
