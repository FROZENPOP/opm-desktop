import { useState } from 'react'
import { BlobImage } from './blob-image'
import { ImageOverlay } from './image-overlay'
import styles from './transcript.module.css'

/** A row of image thumbnails; each opens the image at full size. `more` counts images left out ("N more images"). */
export function ImageThumbs({
  images,
  more = 0,
  className
}: {
  images: Blob[]
  more?: number
  className?: string
}): React.JSX.Element | null {
  const [open, setOpen] = useState<{ index: number; opener: HTMLElement } | undefined>()
  if (images.length === 0) return null
  const close = (): void => {
    open?.opener.focus()
    setOpen(undefined)
  }
  return (
    <div className={className ? `${styles.thumbs} ${className}` : styles.thumbs}>
      {images.map((img, i) => (
        <button
          key={i}
          type="button"
          className={styles.thumbButton}
          aria-label={`View image ${i + 1} of ${images.length}`}
          onClick={(e) => setOpen({ index: i, opener: e.currentTarget })}
        >
          <BlobImage className={styles.thumb} blob={img} alt="" />
        </button>
      ))}
      {more > 0 && <span className={styles.thumbsMore}>{`${more} more ${more === 1 ? 'image' : 'images'}`}</span>}
      {open && (
        <ImageOverlay image={images[open.index]} label={`Image ${open.index + 1} of ${images.length}`} onClose={close} />
      )}
    </div>
  )
}
