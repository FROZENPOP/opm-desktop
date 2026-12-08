import { useEffect, useState } from 'react'
import { Cpu } from 'lucide-react'
import { usePiStore, type PiModel } from '../../store'
import { Menu } from './menu'
import { lastModel, rememberModel } from './memory'
import styles from './controls.module.css'

const itemId = (m: { provider: string; id: string }): string => `${m.provider}\n${m.id}`
const compact = new Intl.NumberFormat('en', { notation: 'compact' })

// Sessions that get the remembered model: decided when the store first holds the session. openSession stores
// a new session without a file and a resumed one with it; later get_state answers (which report a file for new
// sessions too) and re-activating a session from the sidebar don't count. Each key is used up once applied.
const awaitingModel = new Set<string>()
usePiStore.subscribe((s, prev) => {
  for (const [key, session] of Object.entries(s.sessions))
    if (!prev.sessions[key] && session.sessionFile === undefined) awaitingModel.add(key)
})

/** Mount with `key={sessionKey}` so a new session starts from a fresh list. */
export function ModelPicker({ sessionKey }: { sessionKey?: string }): React.JSX.Element {
  const session = usePiStore((s) => (sessionKey ? s.sessions[sessionKey] : undefined))
  const listModels = usePiStore((s) => s.listModels)
  const setModel = usePiStore((s) => s.setModel)
  const refreshState = usePiStore((s) => s.refreshState)
  const [models, setModels] = useState<PiModel[]>([])
  const [error, setError] = useState<string>()

  useEffect(() => {
    if (!sessionKey) return
    let live = true
    void listModels(sessionKey).then(async (r) => {
      if (!live) return
      if (!r.ok) return setError(`Couldn't list models: ${r.error}`)
      setModels(r.data.models)
      if (r.data.models.length === 0) return setError('No models available. Configure one in Pi.')
      if (!awaitingModel.delete(sessionKey)) return
      // A remembered model Pi no longer lists is skipped silently (the session keeps Pi's default). One that is
      // listed but fails to switch is a real error: the store shows it in the session.
      const last = lastModel()
      if (last && r.data.models.some((m) => itemId(m) === itemId(last))) {
        const s = await setModel(sessionKey, last.provider, last.id)
        if (s.ok) await refreshState(sessionKey)
      }
    })
    return () => {
      live = false
    }
  }, [sessionKey, listModels, setModel, refreshState])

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
