import { join } from 'node:path'
import type { BrowserWindowConstructorOptions, Rectangle, WebPreferences } from 'electron'

export const webPreferences: WebPreferences = {
  preload: join(__dirname, '../preload/index.js'),
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true
}

/**
 * Where Electron fetches Hunspell dictionaries for languages Windows' own spellchecker lacks (by default Chromium's
 * CDN). Loopback on port 9, which Chromium refuses to connect to, so nothing is fetched and those languages go
 * unchecked; English uses Windows' spellchecker and needs no download.
 */
export const NO_DICTIONARY_DOWNLOADS = 'http://127.0.0.1:9/'

/** Only http(s) links may leave the app, and only to the system browser. */
export function isExternalUrl(url: string): boolean {
  try {
    return ['http:', 'https:'].includes(new URL(url).protocol)
  } catch {
    return false
  }
}

/** OPM_HEADLESS=1: the window is never shown or focused (tests and agent runs on the owner's machine). */
export function isHeadless(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.OPM_HEADLESS === '1'
}

/**
 * `backgroundColor`: the resolved theme's --bg, so the window never flashes the other theme. `bounds`: the remembered
 * size and position (window/window-state.ts); without x and y Electron centres the window. `zoomFactor`: the
 * remembered zoom.
 */
export function windowOptions(
  env: NodeJS.ProcessEnv = process.env,
  backgroundColor?: string,
  bounds: Partial<Rectangle> = {},
  zoomFactor = 1
): BrowserWindowConstructorOptions {
  const headless = isHeadless(env)
  return {
    width: 1280,
    height: 820,
    ...bounds,
    minWidth: 360, // below 700 px the shell switches to its narrow layout
    minHeight: 480,
    show: false, // revealed on ready-to-show unless headless
    focusable: !headless,
    skipTaskbar: headless,
    autoHideMenuBar: true,
    title: 'OPM Desktop',
    backgroundColor,
    webPreferences: { ...webPreferences, zoomFactor }
  }
}

/** Whether `url` is the app's own page: same origin for the dev server, the same file for the built app. */
export function isAppPage(url: string, appPage: string): boolean {
  try {
    const u = new URL(url)
    const a = new URL(appPage)
    return u.protocol === a.protocol && (a.protocol === 'file:' ? u.pathname === a.pathname : u.origin === a.origin)
  } catch {
    return false
  }
}

/**
 * The only permissions the app grants, and only to its own page: the microphone (audio, no video) and clipboard
 * writes (the code block copy buttons). Everything else is denied.
 */
export function allowPermission(permission: string, url: string, mediaTypes: readonly string[], appPage: string): boolean {
  const ok =
    permission === 'clipboard-sanitized-write' ||
    (permission === 'media' && mediaTypes.length > 0 && mediaTypes.every((t) => t === 'audio'))
  return ok && isAppPage(url, appPage)
}
