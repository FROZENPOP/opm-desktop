// Writes the app's icons: its own mark, a prompt (blue > and a cream cursor) on a rounded dark square.
//   icon.ico              Windows, PNG frames 16 to 256 px
//   icon.icns             macOS, frames 16 to 1024 px, the square inset as on Apple's icon grid
//   trayTemplate(@2x).png the macOS menu bar icon, 18 and 36 px: only the prompt, black with alpha
// Plain Node only: shapes are sampled per pixel, PNGs are deflated with zlib.
// Run: node build/make-icon.mjs
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { crc32, deflateSync, inflateSync } from 'node:zlib'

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

// The same mark for macOS, where the square fills 824 of the icon's 1024 px (here 464 of 512 units).
const INSET = 464 / ((824 / 1024) * 512)
const macShade = (x, y) => shade(256 + (x - 256) * INSET, 256 + (y - 256) * INSET)

// The prompt alone, drawn on the menu bar icon's 18 px grid so its edges fall on whole pixels.
const BLACK = [0, 0, 0]
function trayShade(x, y) {
  const u = (x * 18) / 512, v = (y * 18) / 512
  if (Math.min(toSegment(u, v, 3, 4.5, 7.5, 9), toSegment(u, v, 7.5, 9, 3, 13.5)) <= 1) return BLACK
  return inRound(u, v, 9, 12, 16, 14, 0.5) ? BLACK : null
}

// PNG pixel rows: each a filter byte 0, then RGBA.
function sample(size, shade) {
  const rows = []
  for (let py = 0; py < size; py++) {
    const row = Buffer.alloc(1 + size * 4)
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
  return Buffer.concat(rows)
}

function png(size, shade) {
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
    chunk('IDAT', deflateSync(sample(size, shade))),
    chunk('IEND', Buffer.alloc(0))
  ])
}

// The pixel rows of every PNG in `file`, one after another.
function pixels(file) {
  const all = []
  for (let i = file.indexOf('IDAT'); i !== -1; i = file.indexOf('IDAT', i)) {
    const end = i + 4 + file.readUInt32BE(i - 4)
    all.push(inflateSync(file.subarray(i + 4, end)))
    i = end
  }
  return Buffer.concat(all)
}

// zlib builds compress the same pixels to different bytes (Homebrew's Node and nodejs.org's do), so a file that already
// shows this picture is left as it is.
function write(name, data) {
  const url = new URL(name, import.meta.url)
  if (existsSync(url) && pixels(readFileSync(url)).equals(pixels(data))) return
  writeFileSync(url, data)
}

const images = SIZES.map((size) => png(size, shade))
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
write('icon.ico', Buffer.concat([header, ...dir, ...images]))

// The 16 and 32 px frames, which macOS shows as noise when they are PNGs: "ARGB", then each channel on its own in runs
// of a count byte (length - 1) and that many bytes.
function argb(size) {
  const rows = sample(size, macShade)
  const out = [Buffer.from('ARGB', 'ascii')]
  for (const c of [3, 0, 1, 2]) {
    const channel = Buffer.from(Array.from({ length: size * size }, (_, i) => rows[Math.floor(i / size) * (1 + size * 4) + 1 + (i % size) * 4 + c]))
    for (let i = 0; i < channel.length; i += 128) out.push(Buffer.from([127]), channel.subarray(i, i + 128))
  }
  return Buffer.concat(out)
}

// Each entry: a four-letter type, the entry's length, the image. A type is one size, or a size's @2x.
const ICNS = [['ic07', 128], ['ic08', 256], ['ic09', 512], ['ic10', 1024], ['ic11', 32], ['ic12', 64], ['ic13', 256], ['ic14', 512]]
const macImages = new Map([...new Set(ICNS.map(([, size]) => size))].map((size) => [size, png(size, macShade)]))
const entry = (type, data) => {
  const head = Buffer.alloc(8)
  head.write(type, 'ascii')
  head.writeUInt32BE(8 + data.length, 4)
  return Buffer.concat([head, data])
}
const frames = [entry('ic04', argb(16)), entry('ic05', argb(32)), ...ICNS.map(([type, size]) => entry(type, macImages.get(size)))]
write('icon.icns', entry('icns', Buffer.concat(frames)))

write('trayTemplate.png', png(18, trayShade))
write('trayTemplate@2x.png', png(36, trayShade))
