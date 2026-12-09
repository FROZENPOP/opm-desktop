// Writes build/icon.ico: the app's own mark (a white ring on a rounded #2f6fad square), PNG frames 16 to 256 px.
// Plain Node only: shapes are sampled per pixel, PNGs are deflated with zlib. Run: node build/make-icon.mjs
import { writeFileSync } from 'node:fs'
import { deflateSync, crc32 } from 'node:zlib'

const SIZES = [16, 24, 32, 48, 64, 128, 256]
const ACCENT = [0x2f, 0x6f, 0xad]
const SS = 4 // samples per axis for anti-aliasing

// Coverage of the mark at (x, y) in a unit square: 0 none, 1 accent, 2 white.
function shade(x, y) {
  const r = 0.2 // corner radius
  const cx = Math.min(Math.max(x, r), 1 - r)
  const cy = Math.min(Math.max(y, r), 1 - r)
  if (Math.hypot(x - cx, y - cy) > r) return 0
  const d = Math.hypot(x - 0.5, y - 0.5)
  return d > 0.2 && d < 0.32 ? 2 : 1
}

function png(size) {
  const rows = []
  for (let py = 0; py < size; py++) {
    const row = Buffer.alloc(1 + size * 4) // filter byte 0, then RGBA
    for (let px = 0; px < size; px++) {
      let a = 0, w = 0
      for (let sy = 0; sy < SS; sy++)
        for (let sx = 0; sx < SS; sx++) {
          const s = shade((px + (sx + 0.5) / SS) / size, (py + (sy + 0.5) / SS) / size)
          if (s) a++
          if (s === 2) w++
        }
      const t = a ? w / a : 0
      const o = 1 + px * 4
      for (let c = 0; c < 3; c++) row[o + c] = Math.round(ACCENT[c] + (255 - ACCENT[c]) * t)
      row[o + 3] = Math.round((255 * a) / (SS * SS))
    }
    rows.push(row)
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(body))
    return Buffer.concat([len, body, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr.set([8, 6, 0, 0, 0], 8) // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0))
  ])
}

const images = SIZES.map(png)
const header = Buffer.alloc(6)
header.writeUInt16LE(1, 2) // type: icon
header.writeUInt16LE(images.length, 4)
let offset = 6 + 16 * images.length
const dir = images.map((img, i) => {
  const e = Buffer.alloc(16)
  e[0] = SIZES[i] % 256 // 0 means 256
  e[1] = SIZES[i] % 256
  e.writeUInt16LE(1, 4) // planes
  e.writeUInt16LE(32, 6) // bits per pixel
  e.writeUInt32LE(img.length, 8)
  e.writeUInt32LE(offset, 12)
  offset += img.length
  return e
})
writeFileSync(new URL('./icon.ico', import.meta.url), Buffer.concat([header, ...dir, ...images]))
