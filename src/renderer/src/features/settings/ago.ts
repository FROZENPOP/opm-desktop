const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 86400],
  ['month', 30 * 86400],
  ['week', 7 * 86400],
  ['day', 86400],
  ['hour', 3600],
  ['minute', 60]
]
const relative = new Intl.RelativeTimeFormat('en')

/** "3 weeks ago"; under a minute, "just now". */
export function ago(at: number, now = Date.now()): string {
  const s = (now - at) / 1000
  const unit = UNITS.find(([, size]) => s >= size)
  return unit ? relative.format(-Math.floor(s / unit[1]), unit[0]) : 'just now'
}
