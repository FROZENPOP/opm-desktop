// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PiApi } from '../../../shared/ipc'
import { emptySession, usePiStore } from '../store'
import { App } from './app'

// The shell is under test, not the features.
vi.mock('../features/sidebar', () => ({ Sidebar: () => <div data-testid="sidebar" /> }))
vi.mock('../features/chat', () => ({ Conversation: () => <div /> }))
vi.mock('../features/controls', () => ({ Controls: () => null }))
vi.mock('../features/diff', () => ({ DiffPane: () => null }))

let open: ReturnType<typeof vi.fn<PiApi['open']>>

// A controllable matchMedia: `setNarrow(true)` fires 'change' like a window shrinking past the breakpoint.
let narrow = false
let mqListeners: (() => void)[] = []
const setNarrow = (v: boolean): void => {
  narrow = v
  act(() => mqListeners.forEach((l) => l()))
}

const press = (key: string, init: KeyboardEventInit = {}): boolean =>
  fireEvent.keyDown(window, { key, ctrlKey: true, ...init })

beforeEach(() => {
  open = vi.fn<PiApi['open']>(async () => ({ key: 'k2' }))
  const send = vi.fn(async () => ({ ok: false as const, error: 'not in this test' }))
  vi.stubGlobal('pi', { open, send, onEvent: () => () => {}, onExit: () => () => {} })
  narrow = false
  mqListeners = []
  vi.stubGlobal('matchMedia', () => ({
    get matches() {
      return narrow
    },
    addEventListener: (_: string, l: () => void) => mqListeners.push(l),
    removeEventListener: (_: string, l: () => void) => (mqListeners = mqListeners.filter((x) => x !== l))
  }))
  usePiStore.setState({ sessions: { k1: emptySession('k1', 'C:/work') }, activeKey: 'k1', opening: undefined, error: undefined })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('shell shortcuts', () => {
  it('Ctrl+N opens a new session in the active folder, sidebar expanded or collapsed', async () => {
    render(<App />)
    expect(screen.getByTestId('sidebar')).toBeTruthy()
    await act(async () => void press('n'))
    expect(open).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenLastCalledWith({ cwd: 'C:/work' })

    act(() => void press('b'))
    expect(screen.queryByTestId('sidebar')).toBeNull()
    await act(async () => void press('n'))
    expect(open).toHaveBeenCalledTimes(2)

    act(() => void press('b'))
    expect(screen.getByTestId('sidebar')).toBeTruthy()
  })

  it('ignores a held key and presses while a session is opening, but still prevents the default', async () => {
    render(<App />)
    await act(async () => expect(press('n', { repeat: true })).toBe(false)) // false = defaultPrevented
    usePiStore.setState({ opening: { cwd: 'C:/work' } })
    await act(async () => expect(press('n')).toBe(false))
    expect(open).not.toHaveBeenCalled()
  })

  it('does nothing mid-IME-composition', () => {
    render(<App />)
    act(() => {
      expect(press('b', { isComposing: true })).toBe(true)
      expect(press('n', { isComposing: true })).toBe(true)
    })
    expect(screen.getByTestId('sidebar')).toBeTruthy()
    expect(open).not.toHaveBeenCalled()
  })

  it('Ctrl+N with no session goes back to the empty state without opening', async () => {
    usePiStore.setState({ activeKey: undefined })
    render(<App />)
    await act(async () => void press('n'))
    expect(open).not.toHaveBeenCalled()
  })
})

describe('narrow windows', () => {
  const sidebarShown = (): boolean => screen.queryByTestId('sidebar') !== null

  it('collapses below the breakpoint, opens as an overlay with Ctrl+B, and returns when wide again', () => {
    render(<App />)
    expect(sidebarShown()).toBe(true)
    setNarrow(true)
    expect(sidebarShown()).toBe(false)
    act(() => void press('b'))
    expect(sidebarShown()).toBe(true)
    expect(document.querySelector('[data-layout]')?.getAttribute('data-layout')).toBe('narrow')
    setNarrow(false)
    expect(sidebarShown()).toBe(true)
    setNarrow(true)
    expect(sidebarShown()).toBe(false) // the overlay doesn't reopen by itself
  })

  it('stays closed when wide again if the user closed it', () => {
    render(<App />)
    act(() => void press('b'))
    setNarrow(true)
    setNarrow(false)
    expect(sidebarShown()).toBe(false)
  })
})
