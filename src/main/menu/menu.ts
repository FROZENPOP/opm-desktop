import type { MenuItemConstructorOptions } from 'electron'

/**
 * The application menu: macOS only, null elsewhere. Without one, Cmd+C, Cmd+V, Cmd+X, Cmd+A, Cmd+Z and Cmd+Q do
 * nothing there. No Reload, which would drop the renderer's sessions while their Pis keep running, and no key the page
 * or zoom uses (Cmd with N, F, K, B, J, comma, =, +, - or 0).
 */
export function appMenu(platform: NodeJS.Platform = process.platform): MenuItemConstructorOptions[] | null {
  if (platform !== 'darwin') return null
  // Labels with the app's name are spelled out: the roles' own say "opm-desktop", the package's name.
  return [
    {
      label: 'OPM Desktop',
      submenu: [
        { role: 'about', label: 'About OPM Desktop' },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide', label: 'Hide OPM Desktop' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit', label: 'Quit OPM Desktop' }
      ]
    },
    { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'togglefullscreen' }] },
    {
      role: 'windowMenu',
      submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'close' }, { type: 'separator' }, { role: 'front' }]
    }
  ]
}
