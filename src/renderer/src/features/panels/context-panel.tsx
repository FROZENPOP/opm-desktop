import { useCallback, useEffect, useState } from 'react'
import type { RpcSessionState, SessionStats } from '@earendil-works/pi-coding-agent'
import type { SessionKey } from '../../../../shared/ipc'
import { errorMessage, usePiStore } from '../../store'
import { send } from './api'
import { recordPercent } from './summary'
import styles from './panels.module.css'

const POLL_MS = 5000

/** 950, 15.4k, 128k. */
const tokens = (n: number): string =>
  n < 1000 ? String(n) : `${(n / 1000).toFixed(n < 100_000 ? 1 : 0).replace(/\.0$/, '')}k`

interface Data {
  key: SessionKey
  stats?: SessionStats
  auto?: boolean
  error?: string
}

async function fetchData(key: SessionKey): Promise<Data> {
  try {
    const [s, st] = await Promise.all([
      send<SessionStats>(key, { type: 'get_session_stats' }),
      send<RpcSessionState>(key, { type: 'get_state' })
    ])
    return {
      key,
      ...(s.ok ? { stats: s.data } : {}),
      ...(st.ok ? { auto: st.data.autoCompactionEnabled } : {}),
      error: !s.ok ? s.error : !st.ok ? st.error : undefined
    }
  } catch (e) {
    return { key, error: errorMessage(e) }
  }
}

/** The active session's context window: how full it is, token totals, and compaction. */
export function ContextPanel(): React.JSX.Element {
  const key = usePiStore((st) => st.activeKey)
  const status = usePiStore((st) => (st.activeKey ? st.sessions[st.activeKey]?.status : undefined))
  const [data, setData] = useState<Data>()
  const [pending, setPending] = useState(false)

  /** Fetch and show, unless the active session changed meanwhile; keeps the last numbers on a failed fetch. */
  const refresh = useCallback(async (): Promise<void> => {
    if (!key) return
    const next = await fetchData(key)
    if (next.stats) recordPercent(key, next.stats.contextUsage?.percent ?? undefined)
    if (usePiStore.getState().activeKey === key) setData((d) => ({ ...(d?.key === key ? d : {}), ...next }))
  }, [key])

  // On open, on a session switch, and on every status change: a run settling (agent_settled), compaction ending.
  useEffect(() => {
    const t = setTimeout(() => void refresh())
    return () => clearTimeout(t)
  }, [refresh, status])
  // While a run is going, every 5 s; never while idle.
  useEffect(() => {
    if (status !== 'running') return
    const t = setInterval(() => void refresh(), POLL_MS)
    return () => clearInterval(t)
  }, [refresh, status])

  if (!key) return <p className={styles.empty}>Open a session to see its context.</p>

  const act = async (command: Parameters<typeof send>[1]): Promise<void> => {
    setPending(true)
    let error: string | undefined
    try {
      const r = await send(key, command)
      if (!r.ok) error = r.error
    } catch (e) {
      error = errorMessage(e)
    }
    await refresh() // then the action's error, so the refresh doesn't wipe it
    if (error) setData((d) => ({ ...d, key, error }))
    setPending(false)
  }

  const mine = data?.key === key ? data : undefined
  const stats = mine?.stats
  const usage = stats?.contextUsage
  const percent = usage?.percent ?? undefined
  return (
    <section className={styles.root} aria-label="Context">
      <h3 className={styles.heading}>Context window</h3>
      {!mine && <p className={styles.muted}>Loading…</p>}
      {usage && (
        <>
          <div
            className={styles.bar}
            role="progressbar"
            aria-label="Context used"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent === undefined ? undefined : Math.round(percent)}
          >
            <div className={styles.fill} style={{ width: `${Math.min(100, percent ?? 0)}%` }} />
          </div>
          <p className={styles.barLabel}>
            {usage.tokens === null
              ? `? of ${tokens(usage.contextWindow)} tokens · known after the next reply`
              : `${tokens(usage.tokens)} of ${tokens(usage.contextWindow)} tokens · ${Math.round(percent ?? 0)}%`}
          </p>
        </>
      )}
      {stats && (
        <dl className={styles.grid}>
          <dt>Input</dt>
          <dd>{stats.tokens.input.toLocaleString()}</dd>
          <dt>Output</dt>
          <dd>{stats.tokens.output.toLocaleString()}</dd>
          <dt>Cache read</dt>
          <dd>{stats.tokens.cacheRead.toLocaleString()}</dd>
          <dt>Cache write</dt>
          <dd>{stats.tokens.cacheWrite.toLocaleString()}</dd>
          {stats.cost > 0 && (
            <>
              <dt>Cost</dt>
              <dd>${stats.cost.toFixed(stats.cost < 1 ? 4 : 2)}</dd>
            </>
          )}
          <dt>Messages</dt>
          <dd>
            {stats.userMessages} user · {stats.assistantMessages} assistant · {stats.totalMessages} total
          </dd>
          <dt>Tool calls</dt>
          <dd>{stats.toolCalls}</dd>
        </dl>
      )}
      {mine?.error && (
        <p className={styles.error} role="alert">
          {mine.error}
        </p>
      )}
      <div className={styles.actions}>
        <button
          type="button"
          className={styles.button}
          disabled={status !== 'idle' || pending}
          onClick={() => void act({ type: 'compact' })}
        >
          {status === 'compacting' ? 'Compacting…' : 'Compact now'}
        </button>
        <button
          type="button"
          role="switch"
          aria-checked={mine?.auto === true}
          className={styles.switch}
          disabled={mine?.auto === undefined || pending}
          onClick={() => void act({ type: 'set_auto_compaction', enabled: !mine?.auto })}
        >
          <span className={styles.track} aria-hidden>
            <span className={styles.thumb} />
          </span>
          Auto-compact
        </button>
      </div>
    </section>
  )
}
