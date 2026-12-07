import { useState, type ReactNode } from 'react'
import { usePiStore, type SessionState, type UiMessage } from '../../store'

// Placeholder: the chat task replaces this folder.

function text(content: Extract<UiMessage, { role: 'user' }>['content']): string {
  if (typeof content === 'string') return content
  return content.map((b) => (b.type === 'text' ? b.text : '')).join('')
}

function Lines({ session }: { session: SessionState }): React.JSX.Element {
  const lines: { label: string; body: string }[] = []
  for (const m of session.messages) {
    if (m.role === 'user') lines.push({ label: 'You', body: text(m.content) })
    if (m.role !== 'assistant') continue
    for (const b of m.content) {
      if (b.type === 'thinking') lines.push({ label: 'Thinking', body: b.thinking })
      if (b.type === 'text') lines.push({ label: 'Pi', body: b.text })
      if (b.type === 'toolCall') {
        const run = session.tools[b.id]
        lines.push({ label: 'Tool', body: `${b.name} ${JSON.stringify(b.arguments)} (${run?.state ?? 'pending'})` })
      }
    }
  }
  return (
    <div role="log" aria-live="polite" style={{ flex: 1, overflowY: 'auto', padding: 16 }}>
      {lines.map((l, i) => (
        <p key={i} data-label={l.label} style={{ whiteSpace: 'pre-wrap', fontSize: 15 }}>
          <strong>{l.label}:</strong> {l.body}
        </p>
      ))}
    </div>
  )
}

export function Conversation({ controls }: { controls?: ReactNode }): React.JSX.Element {
  const session = usePiStore((s) => (s.activeKey ? s.sessions[s.activeKey] : undefined))
  const globalError = usePiStore((s) => s.error)
  const prompt = usePiStore((s) => s.prompt)
  const abort = usePiStore((s) => s.abort)
  const [draft, setDraft] = useState('')
  const running = session !== undefined && session.status !== 'idle' && session.status !== 'exited'

  const send = (): void => {
    const t = draft.trim()
    if (!session || !t || running) return
    setDraft('')
    void prompt(session.key, t)
  }

  const error = session?.error ?? globalError
  return (
    <>
      {session ? <Lines session={session} /> : <div style={{ flex: 1, padding: 16 }}>OPM — What should we work on?</div>}
      {error && (
        <pre role="alert" style={{ color: 'var(--danger)', padding: '0 16px', whiteSpace: 'pre-wrap' }}>
          {error}
        </pre>
      )}
      <div style={{ padding: 16, borderTop: '1px solid var(--border)' }}>
        <textarea
          aria-label="Message"
          rows={3}
          style={{ width: '100%' }}
          value={draft}
          disabled={!session || session.status === 'exited'}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              send()
            }
          }}
        />
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          {controls}
          <span role="status" data-testid="status" style={{ marginLeft: 'auto' }}>
            {session?.status ?? 'no session'}
          </span>
          {running ? (
            <button type="button" onClick={() => session && void abort(session.key)}>
              Stop
            </button>
          ) : (
            <button type="button" disabled={!session || !draft.trim()} onClick={send}>
              Send
            </button>
          )}
        </div>
      </div>
    </>
  )
}
