import { useMemo, useState } from 'react'
import type { ImageContent, UiMessage } from '../../store'
import { imageBlob, splitFiles } from './attachments'
import { BlobImage } from './blob-image'
import { FileBlock } from './file-block'
import { ImageOverlay } from './image-overlay'
import styles from './transcript.module.css'

type UserContent = Extract<UiMessage, { role: 'user' }>['content']

/** A sent message: image thumbnails (click for a larger view), chips for inlined files, then the typed text. */
export function UserBubble({ content }: { content: UserContent }): React.JSX.Element {
  const [open, setOpen] = useState<{ index: number; opener: HTMLElement } | undefined>()
  // Once per message, not per render: the transcript re-renders on every streamed delta.
  const { images, text, files } = useMemo(() => {
    const blocks = typeof content === 'string' ? [{ type: 'text' as const, text: content }] : content
    const images = blocks.filter((b): b is ImageContent => b.type === 'image').map(imageBlob)
    return { images, ...splitFiles(blocks.map((b) => (b.type === 'text' ? b.text : '')).join('')) }
  }, [content])
  const close = (): void => {
    open?.opener.focus()
    setOpen(undefined)
  }
  return (
    <div className={styles.user} data-label="You">
      {images.length > 0 && (
        <div className={styles.thumbs}>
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
        </div>
      )}
      {files.map((f, i) => (
        <FileBlock key={i} name={f.name} text={f.text} />
      ))}
      {text}
      {open && (
        <ImageOverlay image={images[open.index]} label={`Image ${open.index + 1} of ${images.length}`} onClose={close} />
      )}
    </div>
  )
}
