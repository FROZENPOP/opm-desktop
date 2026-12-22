// The committed icon files that build/make-icon.mjs writes.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'

/** Width, height and RGBA pixels of a PNG as make-icon.mjs writes it: 8-bit RGBA, no filters, one IDAT. */
function decode(png: Buffer): { width: number; height: number; at(x: number, y: number): number[] } {
  expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
  const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)]
  const idat = png.indexOf('IDAT')
  const rows = inflateSync(png.subarray(idat + 4, idat + 4 + png.readUInt32BE(idat - 4)))
  return { width, height, at: (x, y) => [...rows.subarray(y * (1 + width * 4) + 1 + x * 4, y * (1 + width * 4) + 5 + x * 4)] }
}

describe('icon.icns', () => {
  const file = readFileSync(resolve('build/icon.icns'))
  const frames = new Map<string, Buffer>()
  for (let i = 8; i < file.length; i += file.readUInt32BE(i + 4))
    frames.set(file.toString('ascii', i, i + 4), file.subarray(i + 8, i + file.readUInt32BE(i + 4)))

  it('has every size from 16 to 1024 px', () => {
    expect(file.toString('ascii', 0, 4)).toBe('icns')
    expect(file.readUInt32BE(4)).toBe(file.length)
    const sizes = [...frames].map(([type, data]) => [type, data.toString('ascii', 0, 4) === 'ARGB' ? 'ARGB' : decode(data).width])
    // 16 and 32 px as PNG would show as noise on macOS.
    expect(Object.fromEntries(sizes)).toEqual({
      ic04: 'ARGB', ic05: 'ARGB', ic07: 128, ic08: 256, ic09: 512, ic10: 1024, ic11: 32, ic12: 64, ic13: 256, ic14: 512
    })
  })

  it('insets the mark by 100 of 1024 px', () => {
    const { at } = decode(frames.get('ic10')!)
    expect(at(98, 512)[3]).toBe(0)
    expect(at(102, 512)[3]).toBe(255)
    expect(at(921, 512)[3]).toBe(255)
    expect(at(925, 512)[3]).toBe(0)
  })
})

describe('the menu bar template image', () => {
  it.each([['trayTemplate.png', 18], ['trayTemplate@2x.png', 36]])('%s is %i px, black with alpha', (name, size) => {
    const { width, height, at } = decode(readFileSync(resolve('build', name)))
    expect([width, height]).toEqual([size, size])
    const all = Array.from({ length: size * size }, (_, i) => at(i % size, Math.floor(i / size)))
    expect(all.every(([r, g, b]) => r + g + b === 0)).toBe(true)
    expect(new Set(all.map((p) => p[3])).has(0)).toBe(true)
    expect(new Set(all.map((p) => p[3])).has(255)).toBe(true)
  })
})
