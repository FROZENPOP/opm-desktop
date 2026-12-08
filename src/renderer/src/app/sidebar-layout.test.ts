import { describe, expect, it } from 'vitest'
import { becameNarrow, initialSidebar, sidebarVisible, toggleSidebar } from './sidebar-layout'

describe('sidebar breakpoint logic', () => {
  it('is open on wide windows and hidden on narrow ones by default', () => {
    expect(sidebarVisible(initialSidebar, false)).toBe(true)
    expect(sidebarVisible(becameNarrow(initialSidebar), true)).toBe(false)
  })

  it('a narrow toggle opens the overlay without changing the wide choice', () => {
    const s = toggleSidebar(becameNarrow(initialSidebar), true)
    expect(sidebarVisible(s, true)).toBe(true)
    expect(s.wideOpen).toBe(true)
    expect(sidebarVisible(becameNarrow(s), true)).toBe(false)
  })

  it('remembers a wide close across narrow trips', () => {
    const closed = toggleSidebar(initialSidebar, false)
    const back = toggleSidebar(becameNarrow(closed), true)
    expect(sidebarVisible(back, false)).toBe(false)
  })
})
