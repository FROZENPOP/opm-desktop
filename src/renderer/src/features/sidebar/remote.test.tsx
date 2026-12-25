// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { PiApi, SessionSummary } from '../../../../shared/ipc'
import { usePiStore } from '../../store'
import { emptySession } from '../../store/types'
import { Sidebar } from '.'

afterEach(() => {
  cleanup()
  usePiStore.setState({ sessions: {}, activeKey: undefined })
  vi.unstubAllGlobals()
})

it("lists a phone's new session as soon as Pi has written its file, while its first run still waits", async () => {
  const file = '/s/new.jsonl'
  let sessions: SessionSummary[] = []
  const listSessions = vi.fn(async () => ({ sessions, unreadable: 0 }))
  vi.stubGlobal('pi', { listSessions } as Partial<PiApi>)
  render(<Sidebar />)
  const set = (messages: number): Promise<void> =>
    act(async () => {
      const user = { role: 'user' as const, content: 'Fix it', timestamp: 1 }
      const s = { ...emptySession('k1', '/work/app', file), fromPhone: true as const, status: 'running' as const }
      usePiStore.setState({ sessions: { k1: { ...s, messages: Array.from({ length: messages }, () => user) } } })
    })
  await set(0)
  expect(screen.queryByRole('button', { name: /Fix it/ })).toBeNull()
  sessions = [{ id: 'new', file, cwd: '/work/app', firstPrompt: 'Fix it', updatedAt: Date.now() } as unknown as SessionSummary]
  await set(1)
  expect(screen.getByRole('button', { name: /Fix it.*Running/ })).toBeInTheDocument()
  const calls = listSessions.mock.calls.length
  await set(2)
  await set(3)
  await set(4)
  expect(listSessions.mock.calls.length).toBe(calls + 1) // not once per message
})
