// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AssistantMessage, PiApi } from '../../../../shared/ipc'
import { emptySession, usePiStore } from '../../store'
import { Transcript } from './transcript'

const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
const assistant = (content: AssistantMessage['content'], extra: Partial<AssistantMessage> = {}): AssistantMessage => ({
  role: 'assistant',
  content,
  api: 'fake',
  provider: 'fake',
  model: 'm',
  usage,
  stopReason: 'stop',
  timestamp: 1,
  ...extra
})
const copyText = vi.fn(async (_text: string) => {})

beforeEach(() => {
  copyText.mockClear()
  window.pi = { copyText } as unknown as PiApi
  usePiStore.setState({
    sessions: {
      k: {
        ...emptySession('k', 'C:/work'),
        status: 'running',
        messages: [
          { role: 'user', content: 'q', timestamp: 1 },
          assistant([
            { type: 'thinking', thinking: 'private thought' },
            { type: 'text', text: 'First **part**.' },
            { type: 'toolCall', id: 't1', name: 'bash', arguments: { command: 'ls' } },
            { type: 'text', text: 'Second part.' }
          ]),
          assistant([{ type: 'toolCall', id: 't2', name: 'bash', arguments: { command: 'ls' } }], { stopReason: 'toolUse' }),
          assistant([{ type: 'text', text: 'Still streaming' }], { stopReason: 'pending' })
        ]
      }
    },
    activeKey: 'k'
  })
})
afterEach(cleanup)

it('each finished reply with text has one Copy reply button; it copies only the text blocks and says Copied', async () => {
  render(<Transcript sessionKey="k" />)
  // Not on the tools-only message or the one still streaming.
  const buttons = screen.getAllByRole('button', { name: 'Copy reply' })
  expect(buttons).toHaveLength(1)
  await userEvent.click(buttons[0])
  expect(copyText).toHaveBeenCalledWith('First **part**.\n\nSecond part.')
  expect(within(buttons[0].parentElement!).getByRole('status')).toHaveTextContent('Copied')
})

it('says Copy failed when the clipboard refuses, and is reachable by keyboard', async () => {
  copyText.mockRejectedValueOnce(new Error('busy'))
  render(<Transcript sessionKey="k" />)
  const button = screen.getByRole('button', { name: 'Copy reply' })
  act(() => button.focus())
  await userEvent.keyboard('{Enter}')
  expect(within(button.parentElement!).getByRole('status')).toHaveTextContent('Copy failed')
})

it('a message whose text is only blank lines has no Copy reply; other text is copied unchanged', async () => {
  usePiStore.setState({
    sessions: {
      k: {
        ...emptySession('k', 'C:/work'),
        messages: [
          { role: 'user', content: 'q', timestamp: 1 },
          assistant([{ type: 'text', text: '\n\n' }, { type: 'toolCall', id: 't', name: 'bash', arguments: { command: 'ls' } }], { stopReason: 'toolUse' }),
          assistant([{ type: 'text', text: '\n  Indented answer.\n' }])
        ]
      }
    },
    activeKey: 'k'
  })
  render(<Transcript sessionKey="k" />)
  const buttons = screen.getAllByRole('button', { name: 'Copy reply' })
  expect(buttons).toHaveLength(1)
  await userEvent.click(buttons[0])
  expect(copyText).toHaveBeenCalledWith('\n  Indented answer.\n')
})
