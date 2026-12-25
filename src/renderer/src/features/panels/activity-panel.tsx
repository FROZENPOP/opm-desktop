import { Circle, CircleCheck } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { SessionKey } from '../../../../shared/ipc'
import { UNKNOWN_FOLDER, usePiStore, type SessionState, type ToolRun } from '../../store'
import { VisiblePath } from '../../visible-path'
import { visiblePath } from '../../visible-text'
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

/** A parallel `subagent` call: one line per helper still running, its agent and the last line of its output. */
function parallelHelpers(t: ToolRun): { agent: string; line?: string }[] | undefined {
  const details = rec(rec(t.partialResult)?.details)
  if (details?.mode !== 'parallel' || !Array.isArray(details.results)) return undefined
  return details.results.flatMap((r) => {
    const res = rec(r)
    if (res?.status !== 'running') return []
    const messages = Array.isArray(res.messages) ? res.messages : []
    const text = messages
      .filter((m) => rec(m)?.role === 'assistant')
      .flatMap((m) => {
        const c = rec(m)?.content
        return Array.isArray(c) ? c.map((b) => (rec(b)?.type === 'text' ? String(rec(b)?.text) : '')) : []
      })
      .join('\n')
    const line = text
      .split('\n')
      .filter((l) => l.trim())
      .at(-1)
      ?.trim()
    return [{ agent: String(res.agent), line }]
  })
}

interface Todo {
  id: number
  text: string
  done: boolean
}

/** The list in a `todo` result's details (opm-todo's contract), or undefined when it has none. */
function todosOf(result: unknown): Todo[] | undefined {
  const todos = rec(rec(result)?.details)?.todos
  if (!Array.isArray(todos)) return undefined
  return todos.flatMap((t) => {
    const r = rec(t)
    return typeof r?.id === 'number' && typeof r.text === 'string' ? [{ id: r.id, text: r.text, done: r.done === true }] : []
  })
}

/** The latest `todo` list: from the store's tool runs, else from the toolResult messages of a resumed session. */
function latestTodos(s: SessionState): Todo[] {
  // ponytail: tool runs in insertion order; Pi's toolCallIds aren't integer-like, which would reorder the keys.
  const runs = Object.values(s.tools)
  for (let i = runs.length - 1; i >= 0; i--) {
    const list = runs[i].toolName === 'todo' ? todosOf(runs[i].result) : undefined
    if (list) return list
  }
  for (let i = s.messages.length - 1; i >= 0; i--) {
    const m = s.messages[i]
    const list = m.role === 'toolResult' && m.toolName === 'todo' ? todosOf(m) : undefined
    if (list) return list
  }
  return []
}

function Tasks({ todos }: { todos: Todo[] }): React.JSX.Element {
  const done = todos.filter((t) => t.done).length
  return (
    <section className={styles.tasks} aria-label="Tasks">
      <h3 className={styles.subheading}>{`Tasks ${done}/${todos.length}`}</h3>
      <ul className={styles.taskList}>
        {todos.map((t) => (
          <li key={t.id} className={t.done ? styles.taskDone : styles.task}>
            {t.done ? (
              <CircleCheck size={14} role="img" aria-label="Done" className={styles.taskMark} />
            ) : (
              <Circle size={14} role="img" aria-label="Not done" className={styles.taskMark} />
            )}
            <span>{t.text}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** The todo list as a string, so a selector can compare it by value. */
const todosText = (s: SessionState | undefined): string => JSON.stringify(s ? latestTodos(s) : [])

// Each row selects only the fields it shows: a streaming reply's text changes none of them.
function Session({ sessionKey, approvals, now }: { sessionKey: SessionKey; approvals: number; now: number }): React.JSX.Element | null {
  const setActive = usePiStore((st) => st.setActive)
  const active = usePiStore((st) => st.activeKey === sessionKey)
  const name = usePiStore((st) => (st.sessions[sessionKey] ? title(st.sessions[sessionKey]) : ''))
  const status = usePiStore((st) => st.sessions[sessionKey]?.status)
  const cwd = usePiStore((st) => st.sessions[sessionKey]?.cwd)
  const tools = usePiStore((st) => st.sessions[sessionKey]?.tools)
  const queue = usePiStore((st) => st.sessions[sessionKey]?.queue)
  const todosJson = usePiStore((st) => todosText(st.sessions[sessionKey]))
  const todos = useMemo(() => JSON.parse(todosJson) as Todo[], [todosJson])
  if (!status || !tools || !queue) return null
  const s = { key: sessionKey, status, cwd }
  const start = runStart(s.key)
  const running = Object.values(tools).filter((t) => t.state === 'running')
  const queued = [...queue.steering.map((m) => ['Steer', m]), ...queue.followUp.map((m) => ['Follow-up', m])]
  return (
    <li className={styles.activity}>
      <button
        type="button"
        className={styles.sessionRow}
        aria-current={active || undefined}
        onClick={() => setActive(s.key)}
      >
        <span className={styles.sessionName}>{name}</span>
        <span className={styles.muted}>
          {STATUS[s.status] ?? s.status}
          {isBusy(s.status) && start !== undefined && ` · ${elapsed(now - start)}`}
        </span>
        <span className={styles.path} title={s.cwd && visiblePath(s.cwd)}>
          {s.cwd === undefined ? UNKNOWN_FOLDER : <VisiblePath path={s.cwd} />}
        </span>
      </button>
      {todos.length > 0 && <Tasks todos={todos} />}
      {(running.length > 0 || queued.length > 0 || approvals > 0) && (
        <ul className={styles.subList}>
          {running.map((t) => {
            const t0 = toolStart(s.key, t.toolCallId)
            const helpers = t.toolName === 'subagent' ? parallelHelpers(t) : undefined
            const sub = t.toolName === 'subagent' && !helpers ? subagentLine(t) : undefined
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
                {helpers?.map((h, i) => (
                  <div key={i} className={styles.progress}>
                    <span className={styles.mono}>{h.agent}</span>
                    {h.line && ` · ${h.line}`}
                  </div>
                ))}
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

/**
 * Everything live across open sessions: runs, their tools and subagents, queued messages, approvals waiting, and the
 * todo list of the active session and of every running one.
 */
export function ActivityPanel({
  pendingApprovals
}: {
  pendingApprovals: Record<SessionKey, number>
}): React.JSX.Element {
  // The keys shown, and whether any of them is live, as one string: it changes only when the list does.
  const view = usePiStore((st) => {
    const live = Object.values(st.sessions).filter((s) => isBusy(s.status) || (pendingApprovals[s.key] ?? 0) > 0)
    const shown = Object.values(st.sessions).filter(
      (s) => live.includes(s) || (s.key === st.activeKey && latestTodos(s).length > 0)
    )
    return JSON.stringify([live.length > 0, shown.map((s) => s.key)])
  })
  const [ticking, shown] = useMemo(() => JSON.parse(view) as [boolean, SessionKey[]], [view])
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!ticking) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [ticking])

  if (!shown.length) return <p className={styles.empty}>Nothing running.</p>
  return (
    <ul className={styles.root} aria-label="Activity">
      {shown.map((k) => (
        <Session key={k} sessionKey={k} approvals={pendingApprovals[k] ?? 0} now={now} />
      ))}
    </ul>
  )
}
