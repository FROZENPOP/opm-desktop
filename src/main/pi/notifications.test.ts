import { describe, expect, it, vi } from 'vitest'
import { showWindow } from '../tray/tray'
import { createNotifier } from './notifications'

describe('done notifications while the window is hidden in the tray', () => {
  it('a settle shows one; clicking it shows and focuses the window on that session', () => {
    // A window hidden to the tray: not visible, so not focused.
    const win = { visible: false, isDestroyed: () => false, isMinimized: () => false, restore: vi.fn(), show: vi.fn(), focus: vi.fn() }
    win.show.mockImplementation(() => (win.visible = true))
    const focusSession = vi.fn()
    const shown: { body: string; onClick: () => void }[] = []
    const notifier = createNotifier({
      show: (n) => (shown.push(n), { close: vi.fn() }),
      isFocused: () => win.visible && win.focus.mock.calls.length > 0,
      isHeadless: () => false,
      activate: (key) => {
        showWindow(win)
        focusSession(key)
      }
    })
    notifier.add('k1', process.platform === 'win32' ? 'C:\\work\\parser' : '/work/parser')
    notifier.event('k1', { type: 'agent_settled' })
    expect(shown.map((n) => n.body)).toEqual(['parser: finished'])

    shown[0].onClick()
    expect(win.show).toHaveBeenCalledTimes(1)
    expect(win.focus).toHaveBeenCalledTimes(1)
    expect(focusSession).toHaveBeenCalledWith('k1')

    notifier.event('k1', { type: 'agent_settled' }) // shown and focused again: nothing new
    expect(shown).toHaveLength(1)
  })
})
