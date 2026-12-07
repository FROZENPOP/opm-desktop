import { usePiStore } from '../../store'

// Placeholder: the sidebar task replaces this folder.
export function Sidebar(): React.JSX.Element {
  const sessions = usePiStore((s) => s.sessions)
  const activeKey = usePiStore((s) => s.activeKey)
  const setActive = usePiStore((s) => s.setActive)
  const openSession = usePiStore((s) => s.openSession)

  const newSession = (): void => {
    const cwd = activeKey ? sessions[activeKey]?.cwd : undefined
    if (cwd) void openSession({ cwd })
    else setActive(undefined)
  }

  return (
    <div style={{ padding: 8 }}>
      <button type="button" onClick={newSession}>
        New session
      </button>
      <ul>
        {Object.values(sessions).map((s) => (
          <li key={s.key}>
            <button type="button" aria-current={s.key === activeKey} onClick={() => setActive(s.key)}>
              {s.name ?? s.cwd} ({s.status})
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
