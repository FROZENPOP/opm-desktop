import { useMemo } from 'react'
import qrcode from 'qrcode-generator'
import styles from './remote.module.css'

/** Screen pixels per module: whole ones, so every edge is sharp. */
const MODULE = 4

/** The dark modules as one SVG path, and how many modules a side has. */
function draw(text: string): { path: string; count: number } {
  const qr = qrcode(0, 'M')
  // The library takes one byte per character: give it the UTF-8 bytes (a computer's name can be any text).
  qr.addData(String.fromCharCode(...new TextEncoder().encode(text)))
  qr.make()
  const count = qr.getModuleCount()
  let path = ''
  for (let y = 0; y < count; y++) for (let x = 0; x < count; x++) if (qr.isDark(y, x)) path += `M${x} ${y}h1v1h-1z`
  return { path, count }
}

/** `text` as a QR code, dark on white in both themes (scanners expect that), with the white margin it needs. */
export function QrCode({ text, label }: { text: string; label: string }): React.JSX.Element {
  const { path, count } = useMemo(() => draw(text), [text])
  return (
    <div className={styles.qr}>
      <svg
        role="img"
        aria-label={label}
        width={count * MODULE}
        height={count * MODULE}
        viewBox={`0 0 ${count} ${count}`}
        shapeRendering="crispEdges"
      >
        <path fill="#1f1e1d" d={path} />
      </svg>
    </div>
  )
}
