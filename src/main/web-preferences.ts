import { join } from 'node:path'
import type { BrowserWindowConstructorOptions, WebPreferences } from 'electron'

export const webPreferences: WebPreferences = {
  preload: join(__dirname, '../preload/index.js'),
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true
}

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

export function windowOptions(env: NodeJS.ProcessEnv = process.env): BrowserWindowConstructorOptions {
  const headless = isHeadless(env)
  return {
    width: 1280,
    height: 820,
    minWidth: 360, // below 700 px the shell switches to its narrow layout
    minHeight: 480,
    show: false, // revealed on ready-to-show unless headless
    focusable: !headless,
    skipTaskbar: headless,
    autoHideMenuBar: true,
    title: 'OPM Desktop',
    webPreferences
  }
}
