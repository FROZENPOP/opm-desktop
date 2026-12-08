import { useEffect, useState } from 'react'
import { Cpu } from 'lucide-react'
import { usePiStore, type PiModel } from '../../store'
import { Menu } from './menu'
import { lastModel, rememberModel } from './memory'
import styles from './controls.module.css'

const itemId = (m: { provider: string; id: string }): string => `${m.provider}\n${m.id}`
const compact = new Intl.NumberFormat('en', { notation: 'compact' })

/** Mount with `key={sessionKey}` so a new session starts from a fresh list. */
export function ModelPicker({ sessionKey }: { sessionKey?: string }): React.JSX.Element {
  const session = usePiStore((s) => (sessionKey ? s.sessions[sessionKey] : undefined))
  const listModels = usePiStore((s) => s.listModels)
  const setModel = usePiStore((s) => s.setModel)
  const refreshState = usePiStore((s) => s.refreshState)
  const [models, setModels] = useState<PiModel[]>([])
  const [error, setError] = useState<string>()
  // ponytail: a session opened without a session file is new; resumed ones keep their own model.
  const [isNew] = useState(() => session !== undefined && session.sessionFile === undefined)

  useEffect(() => {
    if (!sessionKey) return
    let live = true
    void listModels(sessionKey).then(async (r) => {
      if (!live) return
      if (!r.ok) return setError(`Couldn't list models: ${r.error}`)
      setModels(r.data.models)
      if (r.data.models.length === 0) return setError('No models available. Configure one in Pi.')
      const last = lastModel()
      if (isNew && last && r.data.models.some((m) => itemId(m) === itemId(last))) {
        // Silent: if this fails the session just keeps Pi's default.
        const s = await setModel(sessionKey, last.provider, last.id)
        if (s.ok) await refreshState(sessionKey)
      }
    })
    return () => {
      live = false
    }
  }, [sessionKey, isNew, listModels, setModel, refreshState])

  const current = session?.model
  const currentModel = current && models.find((m) => itemId(m) === itemId(current))
  const label = currentModel?.name ?? current?.id ?? (session ? 'Model' : (lastModel()?.name ?? 'Model'))

  const choose = async (id: string): Promise<void> => {
    const m = models.find((x) => itemId(x) === id)
    if (!sessionKey || !m) return
    setError(undefined)
    const r = await setModel(sessionKey, m.provider, m.id)
    if (!r.ok) return setError(`Couldn't switch to ${m.name}: ${r.error}`)
    rememberModel({ provider: m.provider, id: m.id, name: m.name })
    await refreshState(sessionKey) // Pi may change the thinking level with the model
  }

  const why = !session
    ? 'Choose a folder first'
    : session.status === 'exited'
      ? 'Pi has exited'
      : session.status !== 'idle'
        ? "Can't change the model while Pi is working"
        : undefined
  return (
    <>
      <Menu
        name={`Model: ${label}`}
        label={label}
        title={why ?? (current ? `${current.provider} / ${current.id}` : 'Choose a model')}
        icon={<Cpu size={14} aria-hidden />}
        disabled={why !== undefined}
        items={[...models]
          .sort((a, b) => a.provider.localeCompare(b.provider))
          .map((m) => ({
            id: itemId(m),
            label: m.name,
            group: m.provider,
            detail: m.contextWindow ? compact.format(m.contextWindow) : undefined
          }))}
        selectedId={current && itemId(current)}
        searchLabel="Search models"
        onSelect={(id) => void choose(id)}
      />
      {error && (
        <span role="alert" className={styles.error}>
          {error}
        </span>
      )}
    </>
  )
}
