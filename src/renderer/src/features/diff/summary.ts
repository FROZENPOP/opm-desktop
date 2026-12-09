// The Changes section's summary: how many files this session's edit/write calls touched.
import { usePiStore, type SessionState } from '../../store'
import { changePath } from './diff-model'

export function changedFiles(session: SessionState): number {
  const paths = new Set<string>()
  for (const m of session.messages)
    if (m.role === 'assistant')
      for (const b of m.content)
        if (b.type === 'toolCall' && (b.name === 'edit' || b.name === 'write')) paths.add(changePath({ toolCallId: b.id, toolName: b.name, args: b.arguments, state: 'done' }))
  for (const t of Object.values(session.tools)) if (t.toolName === 'edit' || t.toolName === 'write') paths.add(changePath(t))
  paths.delete('')
  return paths.size
}

/** "2 files", "1 file", "No changes". */
export function useChangesSummary(): string {
  const n = usePiStore((st) => {
    const s = st.activeKey ? st.sessions[st.activeKey] : undefined
    return s ? changedFiles(s) : 0
  })
  return n === 0 ? 'No changes' : n === 1 ? '1 file' : `${n} files`
}
