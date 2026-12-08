import { describe, expect, it } from 'vitest'
import { downmix, encodeWav } from './wav'

const text = (v: DataView, at: number, n: number): string =>
  String.fromCharCode(...Array.from({ length: n }, (_, i) => v.getUint8(at + i)))

describe('encodeWav', () => {
  it('writes a 16 kHz mono PCM16 RIFF file with one sample per input value', () => {
    const v = new DataView(encodeWav(new Float32Array([0, 1, -1, 0.5, 2])))
    expect(v.byteLength).toBe(44 + 5 * 2)
    expect(text(v, 0, 4)).toBe('RIFF')
    expect(v.getUint32(4, true)).toBe(36 + 10)
    expect(text(v, 8, 8)).toBe('WAVEfmt ')
    expect(v.getUint16(20, true)).toBe(1) // PCM
    expect(v.getUint16(22, true)).toBe(1) // mono
    expect(v.getUint32(24, true)).toBe(16_000)
    expect(v.getUint32(28, true)).toBe(32_000)
    expect(v.getUint16(32, true)).toBe(2)
    expect(v.getUint16(34, true)).toBe(16)
    expect(text(v, 36, 4)).toBe('data')
    expect(v.getUint32(40, true)).toBe(10)
    expect([0, 1, 2, 3, 4].map((i) => v.getInt16(44 + i * 2, true))).toEqual([0, 32767, -32768, 16383, 32767])
  })
})

describe('downmix', () => {
  it('averages channels', () => {
    expect(Array.from(downmix([new Float32Array([1, 0.5]), new Float32Array([0, -0.5])]))).toEqual([0.5, 0])
  })
})
