import { useRef, useState } from 'react'
import styles from './resize-handle.module.css'

const STEP = 16

interface Props {
  label: string
  /** The id of the column it resizes. */
  controls: string
  value: number
  min: number
  max: number
  /** 1: moving right widens the column (the sidebar's right edge); -1: moving left does (the pane's left edge). */
  dir: 1 | -1
  onChange: (width: number) => void
  /** Double-click: back to the default width. */
  onReset: () => void
}

/** A thin drag handle on a column's edge: pointer drag, arrow keys (16 px), double-click to reset. */
export function ResizeHandle({ label, controls, value, min, max, dir, onChange, onReset }: Props): React.JSX.Element {
  const drag = useRef<{ x: number; width: number }>(undefined)
  const [dragging, setDragging] = useState(false)
  const set = (width: number): void => onChange(Math.round(Math.min(Math.max(width, min), max)))
  const end = (): void => {
    drag.current = undefined
    setDragging(false)
  }

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-controls={controls}
      aria-orientation="vertical"
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      title="Drag to resize, double-click to reset"
      className={styles.handle}
      data-dragging={dragging || undefined}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { x: e.clientX, width: value }
        setDragging(true)
      }}
      onPointerMove={(e) => {
        const d = drag.current
        if (d) set(d.width + dir * (e.clientX - d.x))
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        const step = e.key === 'ArrowRight' ? STEP : e.key === 'ArrowLeft' ? -STEP : 0
        if (!step) return
        e.preventDefault()
        set(value + dir * step)
      }}
    />
  )
}
