// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { becameNarrow, fitWidths, initialSidebar, rememberedLayout, rememberLayout, sidebarVisible, toggleSidebar } from './sidebar-layout'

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

describe('column widths', () => {
  const wide = { wide: true, sidebarOpen: true, paneOpen: false }

  it('keeps the sidebar within 200-480', () => {
    expect(fitWidths({ sidebar: 100, pane: 420 }, 1400, wide).sidebar).toBe(200)
    expect(fitWidths({ sidebar: 900, pane: 420 }, 1400, wide).sidebar).toBe(480)
    expect(fitWidths({ sidebar: 333.4, pane: 420 }, 1400, wide).sidebar).toBe(333)
  })

  it('pane closed: the sidebar gives way so the conversation keeps 420, but never goes under 200', () => {
    // 720 - rail 40 - centre 420 = 260
    expect(fitWidths({ sidebar: 480, pane: 420 }, 720, wide)).toMatchObject({ sidebar: 260, sidebarMax: 260 })
    expect(fitWidths({ sidebar: 480, pane: 420 }, 940, wide)).toMatchObject({ sidebar: 480, sidebarMax: 480 })
    expect(fitWidths({ sidebar: 480, pane: 420 }, 701, wide)).toMatchObject({ sidebar: 241 })
    expect(fitWidths({ sidebar: 480, pane: 420 }, 600, wide)).toMatchObject({ sidebar: 200, sidebarMax: 200 })
  })

  it('gives the pane at least 280 and never takes the conversation under 420', () => {
    const open = { ...wide, paneOpen: true }
    // 1400 - rail 40 - sidebar 300 - centre 420 = 640
    expect(fitWidths({ sidebar: 300, pane: 2000 }, 1400, open)).toMatchObject({ pane: 640, paneMax: 640 })
    expect(fitWidths({ sidebar: 300, pane: 100 }, 1400, open).pane).toBe(280)
    // Sidebar closed: a 40 px rail on each side.
    expect(fitWidths({ sidebar: 300, pane: 2000 }, 1400, { ...open, sidebarOpen: false }).pane).toBe(900)
    // A wide sidebar gives way when the window shrinks, so the pane keeps 280 and the centre 420.
    const shrunk = fitWidths({ sidebar: 480, pane: 420 }, 1100, open)
    expect(shrunk).toMatchObject({ sidebar: 360, pane: 280 })
    expect(1100 - 40 - shrunk.sidebar - shrunk.pane).toBe(420)
  })

  it('remembers the wide choice and both widths; bad or missing values fall back to the defaults', () => {
    localStorage.clear()
    expect(rememberedLayout()).toEqual({ open: true, sidebar: 260, pane: 420 })
    rememberLayout({ open: false, sidebar: 320, pane: 500 })
    expect(rememberedLayout()).toEqual({ open: false, sidebar: 320, pane: 500 })
    localStorage.setItem('opm.layout', '{"open":"no","sidebar":"wide","pane":null}')
    expect(rememberedLayout()).toEqual({ open: true, sidebar: 260, pane: 420 })
    localStorage.setItem('opm.layout', 'not json')
    expect(rememberedLayout()).toEqual({ open: true, sidebar: 260, pane: 420 })
  })
})
