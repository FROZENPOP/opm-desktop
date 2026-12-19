import type { SessionKey } from '../../../../shared/ipc'
import { usePiStore } from '../../store'
import styles from './stats.module.css'

const R = 7
const C = 2 * Math.PI * R

/** Tokens per second of the latest answer and a context-use ring; each hidden while unknown. */
export function Stats({ sessionKey }: { sessionKey: SessionKey }): React.JSX.Element | null {
  const tps = usePiStore((st) => st.sessions[sessionKey]?.tokensPerSecond)
  const used = usePiStore((st) => {
    const u = st.sessions[sessionKey]?.usage
    return u ? u.input + u.output : 0
  })
  const max = usePiStore((st) => st.sessions[sessionKey]?.usage?.contextWindow)
  const showRing = max !== undefined && max > 0 && used > 0
  if (tps === undefined && !showRing) return null
  const pct = showRing ? Math.min(100, Math.round((used / max) * 100)) : 0
  const label = showRing ? `Context: ${used.toLocaleString()} of ${max.toLocaleString()} tokens (${pct}%)` : ''
  return (
    <div className={styles.stats}>
      {tps !== undefined && <span data-testid="tps">{tps.toFixed(1)} tok/s</span>}
      {showRing && (
        <svg width="18" height="18" viewBox="0 0 18 18" role="img" aria-label={label} className={styles.ring}>
          <title>{label}</title>
          <circle cx="9" cy="9" r={R} className={styles.track} />
          <circle
            cx="9"
            cy="9"
            r={R}
            className={styles.fill}
            data-full={pct >= 90 || undefined}
            strokeDasharray={`${(C * pct) / 100} ${C}`}
            transform="rotate(-90 9 9)"
          />
        </svg>
      )}
    </div>
  )
}
