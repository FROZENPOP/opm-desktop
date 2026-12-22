import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { clampZoom, handleZoom, nextZoom, zoomKey, type ZoomContents } from './zoom'

type Mods = { control?: boolean; alt?: boolean; meta?: boolean; shift?: boolean }
const key = (key: string, code: string, mods: Mods = { control: true }): Parameters<typeof zoomKey>[0] => ({
  type: 'keyDown' as const,
  key,
  code,
  control: false,
  alt: false,
  meta: false,
  ...mods
})

describe('zoomKey', () => {
  it('every zoom key in the contract', () => {
    expect(zoomKey(key('=', 'Equal'), 'win32')).toBe('in')
    expect(zoomKey(key('+', 'Equal', { control: true, shift: true }), 'win32')).toBe('in')
    expect(zoomKey(key('+', 'NumpadAdd'), 'win32')).toBe('in')
    expect(zoomKey(key('-', 'Minus'), 'win32')).toBe('out')
    expect(zoomKey(key('-', 'NumpadSubtract'), 'win32')).toBe('out')
    expect(zoomKey(key('0', 'Digit0'), 'win32')).toBe('reset')
  })
  it('no other key is taken', () => {
    expect(zoomKey(key('=', 'Equal', {}), 'win32')).toBeNull() // no Ctrl
    expect(zoomKey(key('a', 'KeyA'), 'win32')).toBeNull()
    expect(zoomKey(key('f', 'KeyF'), 'win32')).toBeNull()
    expect(zoomKey(key('1', 'Digit1'), 'win32')).toBeNull()
    expect(zoomKey(key('=', 'Equal', { control: true, alt: true }), 'win32')).toBeNull() // AltGr
    expect(zoomKey(key('-', 'Minus', { control: true, meta: true }), 'win32')).toBeNull()
    expect(zoomKey({ ...key('=', 'Equal'), type: 'keyUp' }, 'win32')).toBeNull()
  })
  it('macOS takes Cmd instead of Ctrl, and neither takes the other', () => {
    const cmd = { meta: true }
    const keys = [['=', 'Equal', 'in'], ['+', 'Equal', 'in'], ['+', 'NumpadAdd', 'in'], ['-', 'Minus', 'out'], ['-', 'NumpadSubtract', 'out'], ['0', 'Digit0', 'reset']] as const
    for (const [k, code, action] of keys) {
      expect(zoomKey(key(k, code, cmd), 'darwin')).toBe(action)
      expect(zoomKey(key(k, code), 'darwin')).toBeNull()
      expect(zoomKey(key(k, code, cmd), 'win32')).toBeNull()
    }
    expect(zoomKey(key('=', 'Equal', { meta: true, control: true }), 'darwin')).toBeNull()
    expect(zoomKey(key('=', 'Equal', { meta: true, alt: true }), 'darwin')).toBeNull()
    expect(zoomKey(key('b', 'KeyB', cmd), 'darwin')).toBeNull()
  })
})

describe('nextZoom', () => {
  it('steps in and out, clamped to 70%-200%', () => {
    expect(nextZoom(1, 'in')).toBe(1.1)
    expect(nextZoom(1, 'out')).toBe(0.9)
    expect(nextZoom(2, 'in')).toBe(2)
    expect(nextZoom(0.7, 'out')).toBe(0.7)
    expect(nextZoom(1.2, 'in')).toBe(1.25) // between steps
    expect(nextZoom(1.2, 'out')).toBe(1.1)
    expect(nextZoom(1.75, 'reset')).toBe(1)
  })
  it('clampZoom', () => {
    expect(clampZoom(5)).toBe(2)
    expect(clampZoom(0)).toBe(0.7)
    expect(clampZoom(Number.NaN)).toBe(1)
  })
})

describe('handleZoom', () => {
  const setup = (initial = 1, platform: NodeJS.Platform = 'win32'): { wc: EventEmitter & { setZoomFactor: (z: number) => void }; factor: () => number; saved: number[] } => {
    const wc = Object.assign(new EventEmitter(), { setZoomFactor: vi.fn() })
    const saved: number[] = []
    handleZoom(wc as unknown as ZoomContents, initial, (z) => saved.push(z), platform)
    return { wc, factor: () => wc.setZoomFactor.mock.lastCall?.[0] as number, saved }
  }
  it('one zoom-changed event (Ctrl+wheel) moves exactly one step', () => {
    const { wc, factor, saved } = setup()
    wc.emit('zoom-changed', {}, 'in')
    expect(factor()).toBe(1.1)
    wc.emit('zoom-changed', {}, 'out')
    wc.emit('zoom-changed', {}, 'out')
    expect(factor()).toBe(0.9)
    expect(saved).toEqual([1.1, 1, 0.9])
  })
  it('a committed navigation (reload) gets the current zoom again, also after a reset to 100%', () => {
    const { wc, factor, saved } = setup(1.5)
    wc.emit('before-input-event', { preventDefault: () => {} }, key('0', 'Digit0'))
    wc.setZoomFactor(1.5) // what Electron does on the reload
    wc.emit('did-navigate')
    expect(factor()).toBe(1)
    expect(saved).toEqual([1])
  })
  it('macOS zooms by Cmd and leaves Ctrl+wheel to the system', () => {
    const { wc, factor, saved } = setup(1, 'darwin')
    wc.emit('zoom-changed', {}, 'in')
    wc.emit('before-input-event', { preventDefault: vi.fn() }, key('=', 'Equal'))
    expect(saved).toEqual([])
    wc.emit('before-input-event', { preventDefault: vi.fn() }, key('=', 'Equal', { meta: true }))
    expect(factor()).toBe(1.1)
  })
  it('starts from the remembered zoom', () => {
    const { wc, factor } = setup(1.5)
    wc.emit('zoom-changed', {}, 'in')
    expect(factor()).toBe(1.75)
  })
  it('a zoom key is kept from the page; any other key is not', () => {
    const { wc, factor } = setup()
    const zoomEvent = { preventDefault: vi.fn() }
    wc.emit('before-input-event', zoomEvent, key('=', 'Equal'))
    expect(zoomEvent.preventDefault).toHaveBeenCalledOnce()
    expect(factor()).toBe(1.1)
    const other = { preventDefault: vi.fn() }
    wc.emit('before-input-event', other, key('b', 'KeyB'))
    expect(other.preventDefault).not.toHaveBeenCalled()
  })
})
