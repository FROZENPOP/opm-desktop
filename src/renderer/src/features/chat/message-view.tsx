import { memo } from 'react'
import type { SessionKey } from '../../../../shared/ipc'
import { thinkingKey, type SessionState, type UiMessage } from '../../store'
import { CopyReply } from './copy-reply'
import { Markdown } from './markdown'
import { ThinkingRow } from './thinking-row'
import { ToolRow, type ToolRowState } from './tool-row'
import { UserBubble } from './user-bubble'
import styles from './transcript.module.css'

export type ToolResultMessage = Extract<UiMessage, { role: 'toolResult' }>

interface Props {
  message: UiMessage
  sessionKey: SessionKey
  /** The session is running (not idle or exited): a tool call with no run or result yet shows as running. */
  running: boolean
  tools: SessionState['tools']
  thinkingTimes: SessionState['thinkingTimes']
  results: Map<string, ToolResultMessage>
  isLast: boolean
}

function View({ message, sessionKey, running, tools, thinkingTimes, results, isLast }: Props): React.JSX.Element | null {
  if (message.role === 'user') return <UserBubble content={message.content} />
  if (message.role !== 'assistant') return null
  const streaming = isLast && message.stopReason === 'pending'
  // Copy reply: the text blocks' markdown, no thinking or tool calls.
  const reply = streaming ? '' : message.content.flatMap((b) => (b.type === 'text' && b.text.trim() ? [b.text] : [])).join('\n\n')
  return (
    <div className={styles.assistant}>
      {message.content.map((b, i) => {
        if (b.type === 'text') {
          return b.text ? (
            <div key={i} data-label="Pi">
              <Markdown text={b.text} sessionKey={sessionKey} streaming={streaming} />
            </div>
          ) : null
        }
        if (b.type === 'thinking') {
          const t = thinkingTimes?.[thinkingKey(message.timestamp, i)]
          return (
            <ThinkingRow
              key={i}
              text={b.thinking}
              streaming={streaming && t?.end === undefined}
              ms={t?.end !== undefined ? t.end - t.start : undefined}
            />
          )
        }
        const run = tools[b.id]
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
      {reply && <CopyReply text={reply} />}
    </div>
  )
}

/**
 * Re-render only when something this message shows changed: a streaming delta elsewhere (a new messages array, a
 * rebuilt results map, another tool's update) leaves a finished message alone.
 */
function same(a: Props, b: Props): boolean {
  if (a.message !== b.message || a.isLast !== b.isLast || a.sessionKey !== b.sessionKey) return false
  const m = b.message
  if (m.role !== 'assistant') return true
  for (const [i, block] of m.content.entries()) {
    if (block.type === 'toolCall') {
      if (a.tools[block.id] !== b.tools[block.id] || a.results.get(block.id) !== b.results.get(block.id)) return false
      if (a.running !== b.running) return false
    } else if (block.type === 'thinking') {
      const k = thinkingKey(m.timestamp, i)
      if (a.thinkingTimes?.[k] !== b.thinkingTimes?.[k]) return false
    }
  }
  return true
}

export const MessageView = memo(View, same)
