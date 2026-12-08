import { useEffect, useState } from 'react'
import { Brain } from 'lucide-react'
import { usePiStore } from '../../store'
import { Menu } from './menu'
import styles from './controls.module.css'

/** Mount with `key={sessionKey + model}` so the levels are fetched again when the model changes. */
export function ThinkingPicker({ sessionKey }: { sessionKey: string }): React.JSX.Element | null {
  const level = usePiStore((s) => s.sessions[sessionKey]?.thinkingLevel)
  const exited = usePiStore((s) => s.sessions[sessionKey]?.status === 'exited')
  const listThinkingLevels = usePiStore((s) => s.listThinkingLevels)
  const setThinkingLevel = usePiStore((s) => s.setThinkingLevel)
  const [levels, setLevels] = useState<string[]>([])
  const [error, setError] = useState<string>()

  useEffect(() => {
    let live = true
    void listThinkingLevels(sessionKey).then((r) => {
      if (!live) return
      if (r.ok) setLevels(r.data.levels)
      else setError(`Couldn't list thinking levels: ${r.error}`)
    })
    return () => {
      live = false
    }
  }, [sessionKey, listThinkingLevels])

  const choose = async (next: string): Promise<void> => {
    setError(undefined)
    const r = await setThinkingLevel(sessionKey, next)
    if (!r.ok) setError(`Couldn't set thinking to ${next}: ${r.error}`)
  }

  const errorNote = error && (
    <span role="alert" className={styles.error}>
      {error}
    </span>
  )
  // Pi reports ["off"] for a model without reasoning support.
  if (levels.length <= 1) return errorNote || null
  return (
    <>
      <Menu
        name={`Thinking: ${level ?? 'default'}`}
        label={level ?? 'Thinking'}
        title={exited ? 'Pi has exited' : 'Thinking level'}
        icon={<Brain size={14} aria-hidden />}
        disabled={exited}
        items={levels.map((l) => ({ id: l, label: l }))}
        selectedId={level}
        onSelect={(l) => void choose(l)}
      />
      {errorNote}
    </>
  )
}
