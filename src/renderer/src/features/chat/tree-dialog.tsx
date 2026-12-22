import { useEffect, useState, type CSSProperties } from 'react'
import { MessageSquare, User } from 'lucide-react'
import type { SessionKey } from '../../../../shared/ipc'
import { sessionTree } from './api'
import { Modal } from './modal'
import { treeRows, type TreeRow } from './tree'
import styles from './dialogs.module.css'

/**
 * /tree: the session as a tree. Entries off the current branch are muted; the current point is marked. A user
 * message on the current branch can be forked from (same as picking it in /fork). Otherwise read only: Pi's RPC can't
 * move to another branch.
 */
export function TreeDialog({
  sessionKey,
  onFork,
  onClose
}: {
  sessionKey: SessionKey
  onFork: (entryId: string) => void
  onClose: () => void
}): React.JSX.Element {
  const [rows, setRows] = useState<TreeRow[]>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    let live = true
    sessionTree(sessionKey).then(
      (t) => live && setRows(treeRows(t.tree, t.leafId)),
      (e: unknown) => live && setError(e instanceof Error ? e.message : String(e))
    )
    return () => {
      live = false
    }
  }, [sessionKey])

  return (
    <Modal title="Session tree" onClose={onClose} wide>
      {error ? (
        <p role="alert" className={styles.error}>
          {`Couldn't load the tree: ${error}`}
        </p>
      ) : !rows ? (
        <p className={styles.muted}>Loading…</p>
      ) : rows.length === 0 ? (
        <p className={styles.muted}>No messages yet.</p>
      ) : (
        <ul
          className={styles.tree}
          aria-label="Session tree"
          style={{ '--levels': rows.reduce((max, r) => Math.max(max, r.depth), 1) } as CSSProperties}
        >
          {rows.map((r) => (
            <li
              key={r.id}
              className={styles.treeRow}
              data-off={!r.onBranch || undefined}
              data-current={r.current || undefined}
              aria-current={r.current ? 'step' : undefined}
              style={{ '--depth': r.depth } as CSSProperties}
            >
              {r.role === 'user' ? (
                <User size={14} className={styles.treeIcon} aria-label="You" />
              ) : (
                <MessageSquare size={14} className={styles.treeIcon} aria-label="Reply" />
              )}
              <span className={styles.treeText}>{r.text}</span>
              {r.current && <span className={styles.here}>Current</span>}
              <span className={styles.treeTime}>{r.time}</span>
              {r.role === 'user' && r.onBranch && (
                <button type="button" className={styles.link} onClick={() => onFork(r.id)}>
                  Fork from here
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  )
}
