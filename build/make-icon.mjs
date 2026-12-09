// Writes build/icon.ico: the app's own mark, a prompt (blue > and a cream cursor) on a rounded dark square,
// PNG frames 16 to 256 px. Plain Node only: shapes are sampled per pixel, PNGs are deflated with zlib.
// Run: node build/make-icon.mjs
import { writeFileSync } from 'node:fs'
import { deflateSync, crc32 } from 'node:zlib'

const SIZES = [16, 24, 32, 48, 64, 128, 256]
const SS = 4 // samples per axis for anti-aliasing
const BORDER = [0x3a, 0x38, 0x35]
const BG = [0x1f, 0x1e, 0x1d]
const ACCENT = [0x5b, 0x9b, 0xd5]
const CREAM = [0xfa, 0xf9, 0xf5]

// Inside a rounded rectangle (x0, y0)-(x1, y1) with corner radius r?
function inRound(x, y, x0, y0, x1, y1, r) {
  const cx = Math.min(Math.max(x, x0 + r), x1 - r)
  const cy = Math.min(Math.max(y, y0 + r), y1 - r)
  return x >= x0 && x <= x1 && y >= y0 && y <= y1 && Math.hypot(x - cx, y - cy) <= r
}

// Distance from (x, y) to the segment (ax, ay)-(bx, by).
function toSegment(x, y, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay
  const t = Math.min(Math.max(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy), 0), 1)
  return Math.hypot(x - ax - t * dx, y - ay - t * dy)
}

// Colour of the mark at (x, y), in a 512-unit square; null outside it.
function shade(x, y) {
  if (!inRound(x, y, 24, 24, 488, 488, 108)) return null
  if (!inRound(x, y, 32, 32, 480, 480, 100)) return BORDER
  if (Math.min(toSegment(x, y, 140, 168, 246, 256), toSegment(x, y, 246, 256, 140, 344)) <= 28) return ACCENT
  if (inRound(x, y, 276, 312, 394, 362, 14)) return CREAM
  return BG
}

function png(size) {
  const rows = []
  for (let py = 0; py < size; py++) {
    const row = Buffer.alloc(1 + size * 4) // filter byte 0, then RGBA
    for (let px = 0; px < size; px++) {
      let a = 0
      const sum = [0, 0, 0]
      for (let sy = 0; sy < SS; sy++)
        for (let sx = 0; sx < SS; sx++) {
          const s = shade((512 * (px + (sx + 0.5) / SS)) / size, (512 * (py + (sy + 0.5) / SS)) / size)
          if (!s) continue
          a++
          for (let c = 0; c < 3; c++) sum[c] += s[c]
        }
      const o = 1 + px * 4
      for (let c = 0; c < 3; c++) row[o + c] = a ? Math.round(sum[c] / a) : 0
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
