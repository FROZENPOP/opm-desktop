import { describe, expect, it } from 'vitest'
import { isExternalUrl, webPreferences } from './web-preferences'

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
})
