import { afterEach, describe, expect, it, vi } from 'vitest'
import { chooseBounds, createWindowStateStore, parseWindowState, settleSize, stateOf, type WindowState } from './window-state'

const primary = { x: 0, y: 0, width: 1920, height: 1040 }
const second = { x: 1920, y: 0, width: 1280, height: 984 }
const good: WindowState = { bounds: { x: 100, y: 80, width: 1000, height: 700 }, maximized: false, zoom: 1.25 }

describe('parseWindowState', () => {
  it('reads a valid file', () => {
    expect(parseWindowState(JSON.stringify(good))).toEqual(good)
  })
  it('broken JSON is null', () => {
    expect(parseWindowState('{"bounds":')).toBeNull()
    expect(parseWindowState('')).toBeNull()
  })
  it('wrong types are null', () => {
    for (const v of [
      null,
      [],
      'x',
      { ...good, bounds: null },
      { ...good, bounds: { ...good.bounds, x: '1' } },
      { ...good, bounds: { ...good.bounds, width: 0 } },
      { ...good, maximized: 'yes' },
      { ...good, zoom: null },
      { maximized: false, zoom: 1 }
    ])
      expect(parseWindowState(JSON.stringify(v))).toBeNull()
  })
  it('a zoom out of range is clamped', () => {
    expect(parseWindowState(JSON.stringify({ ...good, zoom: 9 }))?.zoom).toBe(2)
    expect(parseWindowState(JSON.stringify({ ...good, zoom: 0.1 }))?.zoom).toBe(0.7)
  })
})

describe('chooseBounds', () => {
  it('nothing saved: the default size, centred (no position)', () => {
    expect(chooseBounds(undefined, [primary], primary)).toEqual({ width: 1280, height: 820 })
  })
  it('the default size shrinks to a small display', () => {
    expect(chooseBounds(undefined, [{ x: 0, y: 0, width: 1024, height: 728 }], { x: 0, y: 0, width: 1024, height: 728 })).toEqual({
      width: 1024,
      height: 728
    })
  })
  it('a position a display shows is kept, also on a second display', () => {
    expect(chooseBounds(good.bounds, [primary], primary)).toEqual(good.bounds)
    const there = { x: 2000, y: 50, width: 900, height: 600 }
    expect(chooseBounds(there, [primary, second], primary)).toEqual(there)
  })
  it('an off-screen position falls back to centred, keeping the size', () => {
    expect(chooseBounds({ x: -5000, y: 3000, width: 900, height: 600 }, [primary], primary)).toEqual({ width: 900, height: 600 })
  })
  it('a display that is gone falls back to centred on the primary', () => {
    expect(chooseBounds({ x: 2000, y: 50, width: 900, height: 600 }, [primary], primary)).toEqual({ width: 900, height: 600 })
  })
  it('a title bar above the top edge, or only a sliver showing, does not count', () => {
    expect(chooseBounds({ x: 100, y: -500, width: 900, height: 600 }, [primary], primary)).toEqual({ width: 900, height: 600 })
    expect(chooseBounds({ x: 1880, y: 100, width: 900, height: 600 }, [primary], primary)).toEqual({ width: 900, height: 600 })
  })
  it('a reachable window keeps its saved bounds exactly: hanging off an edge, across two displays, snapped (x -7)', () => {
    for (const b of [
      { x: 1500, y: 600, width: 900, height: 600 },
      { x: 1500, y: 100, width: 900, height: 600 },
      { x: -7, y: 0, width: 974, height: 1047 },
      { x: -7, y: -7, width: 1934, height: 1054 }
    ])
      expect(chooseBounds(b, [primary, second], primary)).toEqual(b)
  })
  it('a reachable window larger than a display shrinks to the display it overlaps most, and moves inside it', () => {
    expect(chooseBounds({ x: 1940, y: 10, width: 3000, height: 2000 }, [primary, second], primary)).toEqual(second)
    // Mostly on the primary (1920 wide), only its strip end on the second: the primary wins.
    expect(chooseBounds({ x: -100, y: 50, width: 2100, height: 900 }, [primary, second], primary)).toEqual({ x: 0, y: 50, width: 1920, height: 900 })
    // Mostly on the second.
    expect(chooseBounds({ x: 1800, y: 50, width: 1400, height: 900 }, [primary, second], primary)).toEqual({ x: 1920, y: 50, width: 1280, height: 900 })
  })
  it('never below the minimum size', () => {
    expect(chooseBounds({ x: 10, y: 10, width: 50, height: 50 }, [primary], primary)).toEqual({ x: 10, y: 10, width: 360, height: 480 })
  })
})

describe('stateOf', () => {
  it('maximised: saves the normal bounds, so restoring it un-maximises to them', () => {
    const win = { getNormalBounds: () => good.bounds, isMaximized: () => true, isMinimized: () => false }
    expect(stateOf(win, 1.1)).toEqual({ bounds: good.bounds, maximized: true, zoom: 1.1 })
  })
  it('minimised: keeps the last maximised state and bounds (isMaximized is false, bounds off-screen), with the current zoom', () => {
    const last = stateOf({ getNormalBounds: () => good.bounds, isMaximized: () => true, isMinimized: () => false }, 1)
    const minimised = { getNormalBounds: () => ({ x: -32000, y: -32000, width: 160, height: 28 }), isMaximized: () => false, isMinimized: () => true }
    expect(stateOf(minimised, 1.25, last)).toEqual({ bounds: good.bounds, maximized: true, zoom: 1.25 })
    // Nothing seen before: the window's own values.
    expect(stateOf(minimised, 1, null).maximized).toBe(false)
  })
})

describe('createWindowStateStore', () => {
  afterEach(() => vi.useRealTimers())
  const make = (
    over: Partial<Parameters<typeof createWindowStateStore>[0]> = {}
  ): { store: ReturnType<typeof createWindowStateStore>; writes: string[] } => {
    const writes: string[] = []
    const store = createWindowStateStore({
      file: 'w.json',
      readFile: async () => JSON.stringify(good),
      writeFile: async (_p, d) => void writes.push(d),
      ...over
    })
    return { store, writes }
  }

  it('load: a missing or unreadable file is null, never a rejection', async () => {
    const enoent = Object.assign(new Error('no'), { code: 'ENOENT' })
    expect(await make({ readFile: () => Promise.reject(enoent) }).store.load()).toBeNull()
    expect(await make({ readFile: () => Promise.reject(new Error('EBUSY')) }).store.load()).toBeNull()
    expect(await make().store.load()).toEqual(good)
  })

  it('writes are debounced: many changes, one write of the last state', async () => {
    vi.useFakeTimers()
    const { store, writes } = make()
    for (let i = 0; i < 10; i++) store.schedule(() => ({ ...good, zoom: 1 + i / 100 }))
    expect(writes).toEqual([])
    await vi.advanceTimersByTimeAsync(499)
    expect(writes).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(writes.map((w) => JSON.parse(w).zoom)).toEqual([1.09])
  })

  it('flush writes a scheduled state at once (hide, quit), and nothing when none is scheduled', async () => {
    vi.useFakeTimers()
    const { store, writes } = make()
    await store.flush()
    expect(writes).toEqual([])
    store.schedule(() => good)
    await store.flush()
    expect(writes).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(writes).toHaveLength(1)
  })

  it('a failed write never throws; it is reported', async () => {
    const onError = vi.fn()
    const { store } = make({ writeFile: () => Promise.reject(new Error('EACCES')), onError })
    store.schedule(() => good)
    await expect(store.flush()).resolves.toBeUndefined()
    expect(onError).toHaveBeenCalledOnce()
    store.schedule(() => {
      throw new Error('window destroyed')
    })
    await expect(store.flush()).resolves.toBeUndefined()
  })
})

describe('settleSize', () => {
  // A window that draws every size it is set to `extra` px larger, like Windows at 125% scaling.
  type Fake = { b: WindowState['bounds']; sets: number; getBounds(): WindowState['bounds']; setBounds(t: { width?: number; height?: number }): void }
  const fake = (extra: number): Fake => {
    const w: Fake = {
      b: { x: 0, y: 0, width: 0, height: 0 },
      sets: 0,
      getBounds: () => w.b,
      setBounds: (t) => {
        w.sets++
        w.b = { ...w.b, width: t.width! + extra, height: t.height! + extra }
      }
    }
    return w
  }
  it('corrects for the rounding so the window ends at the size asked for', () => {
    const w = fake(2)
    settleSize(w, 900, 640)
    expect(w.b).toMatchObject({ width: 900, height: 640 })
  })
  it('sets once when the size comes out exact', () => {
    const w = fake(0)
    settleSize(w, 900, 640)
    expect(w.sets).toBe(1)
  })
})
