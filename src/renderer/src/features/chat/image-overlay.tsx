import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import type { ImageContent } from '../../store'
import styles from './transcript.module.css'

/** An image at full size over the window. Esc, the close button or a click outside the image closes it. */
export function ImageOverlay({
  image,
  label,
  onClose
}: {
  image: ImageContent
  label: string
  onClose: () => void
}): React.JSX.Element {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault() // so Esc doesn't also stop a run
      onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  return createPortal(
    <div
      className={styles.overlay}
      role="dialog"
      aria-modal="true"
      aria-label={label}
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <img className={styles.overlayImage} src={`data:${image.mimeType};base64,${image.data}`} alt={label} />
      <button type="button" className={styles.overlayClose} aria-label="Close image" autoFocus onClick={onClose}>
        <X size={16} aria-hidden />
      </button>
    </div>,
    document.body
  )
}
