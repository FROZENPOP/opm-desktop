import { describe, expect, it } from 'vitest'
import { allowPermission, isExternalUrl, isHeadless, webPreferences, windowOptions } from './web-preferences'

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
  it("paints the window in the theme's --bg before the page loads", () => {
    expect(windowOptions({}, '#1f1e1d').backgroundColor).toBe('#1f1e1d')
  })
})

describe('permissions', () => {
  const built = 'file:///C:/Apps/opm/out/renderer/index.html'
  const dev = 'http://localhost:5173/'

  it('allows the microphone (audio only) to the app page, built or dev', () => {
    expect(allowPermission('media', built, ['audio'], built)).toBe(true)
    expect(allowPermission('media', 'file:///C:/Apps/opm/out/renderer/index.html#x', ['audio'], built)).toBe(true)
    expect(allowPermission('media', 'http://localhost:5173/index.html', ['audio'], dev)).toBe(true)
  })

  it('denies video, an unknown media type and an empty request', () => {
    for (const types of [['video'], ['audio', 'video'], ['unknown'], []]) {
      expect(allowPermission('media', built, types, built)).toBe(false)
    }
  })

  it('denies every other permission, even to the app page', () => {
    for (const p of ['geolocation', 'notifications', 'clipboard-read', 'display-capture', 'openExternal', 'unknown']) {
      expect(allowPermission(p, built, ['audio'], built)).toBe(false)
    }
  })

  it('allows clipboard-sanitized-write to the app page only', () => {
    expect(allowPermission('clipboard-sanitized-write', built, [], built)).toBe(true)
    expect(allowPermission('clipboard-sanitized-write', 'http://localhost:5173/', ['unknown'], dev)).toBe(true)
    for (const url of ['https://example.com/', 'file:///C:/evil/index.html', 'http://localhost:5174/', 'not a url']) {
      expect(allowPermission('clipboard-sanitized-write', url, [], url.startsWith('http://localhost') ? dev : built)).toBe(false)
    }
  })

  it('denies other origins and other files', () => {
    expect(allowPermission('media', 'https://example.com/', ['audio'], built)).toBe(false)
    expect(allowPermission('media', 'file:///C:/evil/index.html', ['audio'], built)).toBe(false)
    expect(allowPermission('media', 'http://localhost:5174/', ['audio'], dev)).toBe(false)
    expect(allowPermission('media', 'https://localhost:5173/', ['audio'], dev)).toBe(false)
    expect(allowPermission('media', 'not a url', ['audio'], built)).toBe(false)
  })
})
