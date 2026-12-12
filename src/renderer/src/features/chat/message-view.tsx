import { thinkingKey, type SessionState, type UiMessage } from '../../store'
import { Markdown } from './markdown'
import { ThinkingRow } from './thinking-row'
import { ToolRow, type ToolRowState } from './tool-row'
import { UserBubble } from './user-bubble'
import styles from './transcript.module.css'

export type ToolResultMessage = Extract<UiMessage, { role: 'toolResult' }>

export function MessageView({
  message,
  session,
  results,
  isLast
}: {
  message: UiMessage
  session: SessionState
  results: Map<string, ToolResultMessage>
  isLast: boolean
}): React.JSX.Element | null {
  if (message.role === 'user') return <UserBubble content={message.content} />
  if (message.role !== 'assistant') return null
  const streaming = isLast && message.stopReason === 'pending'
  const running = session.status !== 'idle' && session.status !== 'exited'
  return (
    <div className={styles.assistant}>
      {message.content.map((b, i) => {
        if (b.type === 'text') {
          return b.text ? (
            <div key={i} data-label="Pi">
              <Markdown text={b.text} sessionKey={session.key} streaming={streaming} />
            </div>
          ) : null
        }
        if (b.type === 'thinking') {
          const t = session.thinkingTimes?.[thinkingKey(message.timestamp, i)]
          return (
            <ThinkingRow
              key={i}
              text={b.thinking}
              streaming={streaming && t?.end === undefined}
              ms={t?.end !== undefined ? t.end - t.start : undefined}
            />
          )
        }
        const run = session.tools[b.id]
        const result = results.get(b.id)
        const state: ToolRowState =
          run?.state ?? (result ? (result.isError ? 'error' : 'done') : running ? 'running' : 'stopped')
        return (
          <ToolRow
            key={b.id}
            id={b.id}
            name={b.name}
            args={run?.args ?? b.arguments}
            output={run?.result ?? run?.partialResult ?? result}
            state={state}
            durationMs={run?.durationMs}
          />
        )
      })}
    </div>
  )
}
