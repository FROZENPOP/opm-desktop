import { useMemo } from 'react'
import type { ImageContent, UiMessage } from '../../store'
import { imageBlob, splitFiles } from './attachments'
import { FileBlock } from './file-block'
import { ImageThumbs } from './image-thumbs'
import styles from './transcript.module.css'

type UserContent = Extract<UiMessage, { role: 'user' }>['content']

/** A sent message: image thumbnails (click for a larger view), chips for inlined files, then the typed text. */
export function UserBubble({ content }: { content: UserContent }): React.JSX.Element {
  // Once per message, not per render: the transcript re-renders on every streamed delta.
  const { images, text, files } = useMemo(() => {
    const blocks = typeof content === 'string' ? [{ type: 'text' as const, text: content }] : content
    const images = blocks.filter((b): b is ImageContent => b.type === 'image').map(imageBlob)
    return { images, ...splitFiles(blocks.map((b) => (b.type === 'text' ? b.text : '')).join('')) }
  }, [content])
  return (
    <div className={styles.user} data-label="You">
      <ImageThumbs images={images} />
      {files.map((f, i) => (
        <FileBlock key={i} name={f.name} text={f.text} />
      ))}
      {text}
    </div>
  )
}
