import type { MenuItemConstructorOptions } from 'electron'
import { describe, expect, it } from 'vitest'
import { appMenu } from './menu'

const items = (template: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] =>
  template.flatMap((i) => [i, ...(Array.isArray(i.submenu) ? items(i.submenu) : [])])

describe('appMenu', () => {
  it('is null on Windows, which keeps no menu', () => {
    expect(appMenu('win32')).toBeNull()
  })

  // The accelerators these roles get are checked on the real menu in test/e2e/core.spec.ts.
  it('on macOS has the app, Edit, View and Window menus and no Reload, DevTools or zoom', () => {
    const menu = appMenu('darwin')!
    expect(menu.map((m) => m.label ?? m.role)).toEqual(['OPM Desktop', 'editMenu', 'View', 'windowMenu'])
    const roles = items(menu).flatMap((i) => (i.role ? [i.role] : []))
    expect(roles).toEqual([
      'about', 'services', 'hide', 'hideOthers', 'unhide', 'quit',
      'editMenu',
      'togglefullscreen',
      'windowMenu', 'minimize', 'zoom', 'close', 'front'
    ])
    expect(items(menu).every((i) => i.accelerator === undefined)).toBe(true)
  })
})
