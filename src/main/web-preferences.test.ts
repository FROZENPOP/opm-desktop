import { describe, expect, it } from 'vitest'
import { isExternalUrl, isHeadless, webPreferences, windowOptions } from './web-preferences'

describe('window security', () => {
  it('isolates the renderer', () => {
    expect(webPreferences).toMatchObject({ contextIsolation: true, nodeIntegration: false, sandbox: true })
  })
  it('only lets http(s) links out', () => {
    expect(isExternalUrl('https://example.com')).toBe(true)
    expect(isExternalUrl('http://example.com')).toBe(true)
    expect(isExternalUrl('file:///C:/Windows')).toBe(false)
    expect(isExternalUrl('javascript:alert(1)')).toBe(false)
    expect(isExternalUrl('not a url')).toBe(false)
  })
  it('OPM_HEADLESS=1 keeps the window hidden and unfocusable', () => {
    expect(isHeadless({ OPM_HEADLESS: '1' })).toBe(true)
    expect(windowOptions({ OPM_HEADLESS: '1' })).toMatchObject({ show: false, focusable: false, skipTaskbar: true })
    expect(isHeadless({})).toBe(false)
    expect(windowOptions({})).toMatchObject({ show: false, focusable: true, webPreferences })
  })
})
