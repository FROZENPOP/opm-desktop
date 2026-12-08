import { useEffect, useState } from 'react'
import type { SessionKey } from '../../../../shared/ipc'
import { usePiStore, type SessionState, type ToolRun } from '../../store'
import { elapsed, isBusy, runStart, toolStart } from './started'
import styles from './panels.module.css'

const STATUS: Record<string, string> = {
  running: 'Running',
  compacting: 'Compacting',
  retrying: 'Retrying',
  idle: 'Waiting',
  exited: 'Exited'
}

const rec = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : undefined

/** A session's name, else its first user message, else "New session". */
function title(s: SessionState): string {
  if (s.name) return s.name
  const first = s.messages.find((m) => m.role === 'user')
  const c = first && 'content' in first ? first.content : undefined
  const text =
    typeof c === 'string'
      ? c
      : Array.isArray(c)
        ? c.map((b) => (rec(b)?.type === 'text' ? String(rec(b)?.text) : '')).join(' ')
        : ''
  return text.trim().slice(0, 80) || 'New session'
}

/** A `subagent` call: the agent working now and the last line of its partial output. */
function subagentLine(t: ToolRun): { agent?: string; line?: string } {
  const partial = rec(t.partialResult)
  const results = rec(partial?.details)?.results
  const last = Array.isArray(results) ? rec(results.at(-1)) : undefined
  const agent =
    typeof last?.agent === 'string'
      ? last.agent
      : typeof rec(t.args)?.agent === 'string'
        ? String(rec(t.args)?.agent)
        : undefined
  const content = partial?.content
  const text = Array.isArray(content)
    ? content.map((b) => (rec(b)?.type === 'text' ? String(rec(b)?.text) : '')).join('\n')
    : ''
  const line = text
    .split('\n')
    .filter((l) => l.trim())
    .at(-1)
    ?.trim()
  return { agent, line }
}

function Session({ s, approvals, now }: { s: SessionState; approvals: number; now: number }): React.JSX.Element {
  const setActive = usePiStore((st) => st.setActive)
  const active = usePiStore((st) => st.activeKey === s.key)
  const start = runStart(s.key)
  const running = Object.values(s.tools).filter((t) => t.state === 'running')
  const queued = [...s.queue.steering.map((m) => ['Steer', m]), ...s.queue.followUp.map((m) => ['Follow-up', m])]
  return (
    <li className={styles.activity}>
      <button
        type="button"
        className={styles.sessionRow}
        aria-current={active || undefined}
        onClick={() => setActive(s.key)}
      >
        <span className={styles.sessionName}>{title(s)}</span>
        <span className={styles.muted}>
          {STATUS[s.status] ?? s.status}
          {isBusy(s.status) && start !== undefined && ` · ${elapsed(now - start)}`}
        </span>
        <span className={styles.path} title={s.cwd}>
          {s.cwd}
        </span>
      </button>
      {(running.length > 0 || queued.length > 0 || approvals > 0) && (
        <ul className={styles.subList}>
          {running.map((t) => {
            const t0 = toolStart(s.key, t.toolCallId)
            const sub = t.toolName === 'subagent' ? subagentLine(t) : undefined
            return (
              <li key={t.toolCallId}>
                <div className={styles.row}>
                  <span className={styles.mono}>
                    {t.toolName}
                    {sub?.agent && ` · ${sub.agent}`}
                  </span>
                  <span className={styles.muted}>{t0 !== undefined && elapsed(now - t0)}</span>
                </div>
                {sub?.line && <div className={styles.progress}>{sub.line}</div>}
              </li>
            )
          })}
          {queued.map(([kind, text], i) => (
            <li key={`q${i}`} className={styles.row}>
              <span className={styles.queued}>
                <span className={styles.muted}>{kind}:</span> {text}
              </span>
            </li>
          ))}
          {approvals > 0 && (
            <li className={styles.approvals}>
              {approvals} {approvals === 1 ? 'approval' : 'approvals'} waiting
            </li>
          )}
        </ul>
      )}
    </li>
  )
}

/** Everything live across open sessions: runs, their tools and subagents, queued messages, approvals waiting. */
export function ActivityPanel({
  pendingApprovals
}: {
  pendingApprovals: Record<SessionKey, number>
}): React.JSX.Element {
  const sessions = usePiStore((st) => st.sessions)
  const live = Object.values(sessions).filter((s) => isBusy(s.status) || (pendingApprovals[s.key] ?? 0) > 0)
  const [now, setNow] = useState(Date.now)
  const ticking = live.length > 0
  useEffect(() => {
    if (!ticking) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [ticking])

  if (!live.length) return <p className={styles.empty}>Nothing running.</p>
  return (
    <ul className={styles.root} aria-label="Activity">
      {live.map((s) => (
        <Session key={s.key} s={s} approvals={pendingApprovals[s.key] ?? 0} now={now} />
      ))}
    </ul>
  )
}
