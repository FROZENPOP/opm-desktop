import { useEffect, useState } from 'react'
import { Check, Copy, RefreshCw } from 'lucide-react'
import type { SessionKey } from '../../../../shared/ipc'
import { errorMessage, UNKNOWN_FOLDER, usePiStore } from '../../store'
import { VisiblePath } from '../../visible-path'
import { getEnvironment, send, type EnvironmentInfo } from './api'
import { recordBranch } from './summary'
import styles from './panels.module.css'

export interface PiCommand {
  name: string
  description?: string
  source: 'extension' | 'prompt' | 'skill'
}

const GROUPS = [
  ['extension', 'Extension commands'],
  ['prompt', 'Prompts'],
  ['skill', 'Skills']
] as const

// Matches EXTENSIONS in src/main/pi/pi-process.ts: every Pi the app starts loads these six.
const EXTENSIONS = ['OPM permissions', 'OPM subagents', 'OPM web', 'OPM context', 'OPM todo', 'OPM undo']

// The permissions feature's localStorage key and labels (features don't import each other).
const LEVEL_KEY = 'opm.permissionLevel'
const LEVELS: Record<string, string> = {
  'read-only': 'Read only',
  ask: 'Ask',
  'auto-edit': 'Auto-accept edits',
  full: 'Full access'
}
function permissionLevel(): string {
  try {
    return LEVELS[localStorage.getItem(LEVEL_KEY) ?? ''] ?? LEVELS.ask
  } catch {
    return LEVELS.ask
  }
}

interface Data {
  key: SessionKey
  /** The session's folder when this was asked: what it says is of that one. */
  cwd?: string
  env?: EnvironmentInfo
  commands?: PiCommand[]
  error?: string
}

async function fetchData(key: SessionKey, cwd?: string): Promise<Data> {
  try {
    const [env, cmds] = await Promise.all([
      getEnvironment(key),
      send<{ commands: PiCommand[] }>(key, { type: 'get_commands' })
    ])
    recordBranch(key, 'error' in env ? undefined : { cwd, name: env.git?.branch })
    return {
      key,
      cwd,
      env: 'error' in env ? undefined : env,
      // opm- names are the app's internal aliases (`/opm-permissions`, `/opm-undo`); the owner types the short ones.
      commands: cmds.ok ? cmds.data.commands.filter((c) => !c.name.startsWith('opm-')) : undefined,
      error: 'error' in env ? env.error : !cmds.ok ? cmds.error : undefined
    }
  } catch (e) {
    return { key, cwd, error: errorMessage(e) }
  }
}

/** The active session's folder, git, Pi, model endpoint, permission level, extensions and Pi's commands. */
export function EnvironmentPanel(): React.JSX.Element {
  const key = usePiStore((st) => st.activeKey)
  const model = usePiStore((st) => (st.activeKey ? st.sessions[st.activeKey]?.model : undefined))
  const cwd = usePiStore((st) => (st.activeKey ? st.sessions[st.activeKey]?.cwd : undefined))
  const [data, setData] = useState<Data>()
  const [copied, setCopied] = useState<boolean>()

  useEffect(() => {
    if (!key) return
    let live = true
    void fetchData(key, cwd).then((d) => live && setData(d))
    return () => {
      live = false
    }
  }, [key, cwd])

  if (!key) return <p className={styles.empty}>Open a session to see its environment.</p>

  const mine = data?.key === key && data.cwd === cwd ? data : undefined
  const env = mine?.env
  const provider = model && env?.providers.find((p) => p.name === model.provider)
  const loading = !mine || (!mine.env && !mine.error)
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(cwd ?? '')
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  return (
    <section className={styles.root} aria-label="Environment">
      <div className={styles.headingRow}>
        <h3 className={styles.heading}>Environment</h3>
        <button
          type="button"
          className={styles.icon}
          aria-label="Refresh"
          title="Refresh"
          onClick={() => {
            setData({ key, cwd }) // shows Loading… until the answers arrive
            void fetchData(key, cwd).then((d) => usePiStore.getState().activeKey === key && setData(d))
          }}
        >
          <RefreshCw size={14} aria-hidden />
        </button>
      </div>
      {mine?.error && (
        <p className={styles.error} role="alert">
          {mine.error}
        </p>
      )}
      <dl className={styles.grid}>
        <dt>Folder</dt>
        <dd className={styles.folder}>
          <span className={cwd === undefined ? undefined : styles.mono}>{cwd === undefined ? UNKNOWN_FOLDER : <VisiblePath path={cwd} />}</span>
          {cwd !== undefined && (
            <button
              type="button"
              className={styles.icon}
              aria-label={copied ? 'Copied' : 'Copy folder path'}
              title={copied === false ? 'Could not copy' : copied ? 'Copied' : 'Copy folder path'}
              onClick={() => void copy()}
              onBlur={() => setCopied(undefined)}
            >
              {copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
            </button>
          )}
        </dd>
        <dt>Git</dt>
        <dd>
          {loading
            ? 'Loading…'
            : env?.git
              ? `${env.git.branch} · ${env.git.changedFiles} changed`
              : env
                ? 'Not a git repository'
                : 'Not known'}
        </dd>
        <dt>Pi</dt>
        <dd>{loading ? 'Loading…' : (env?.piVersion ?? 'Unknown version')}</dd>
        <dt>Model</dt>
        <dd className={styles.mono}>{model ? `${model.provider}/${model.id}` : 'None chosen'}</dd>
        <dt>Endpoint</dt>
        <dd className={styles.mono}>
          {provider?.baseUrl ?? (model ? (loading ? 'Loading…' : `${model.provider} default`) : '—')}
        </dd>
        <dt>Permissions</dt>
        <dd>{permissionLevel()}</dd>
        <dt>Extensions</dt>
        <dd>{EXTENSIONS.join(', ')}</dd>
      </dl>

      <h3 className={styles.heading}>Commands</h3>
      {loading && <p className={styles.muted}>Loading…</p>}
      {!loading && !mine?.commands && <p className={styles.muted}>Pi did not list its commands.</p>}
      {mine?.commands && mine.commands.length === 0 && <p className={styles.muted}>No commands.</p>}
      {mine?.commands &&
        GROUPS.map(([source, label]) => {
          const list = mine.commands?.filter((c) => c.source === source) ?? []
          if (!list.length) return null
          return (
            <div key={source} className={styles.group}>
              <h4 className={styles.subheading}>{label}</h4>
              <ul className={styles.commands} aria-label={label}>
                {list.map((c) => (
                  <li key={c.name}>
                    <span className={styles.mono}>/{c.name}</span>
                    {c.description && <span className={styles.muted}> {c.description}</span>}
                  </li>
                ))}
              </ul>
            </div>
          )
        })}
    </section>
  )
}
