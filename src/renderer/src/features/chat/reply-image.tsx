import { useContext, useEffect, useState } from 'react'
import { usePiStore } from '../../store'
import { imageBlob } from './attachments'
import { BlobImage } from './blob-image'
import { ImageOverlay } from './image-overlay'
import { localImagePath, ReplyImageContext } from './image-src'
import styles from './markdown.module.css'

const fileName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path

type Read = { blob: Blob } | { error: string } | undefined

/** A markdown image: a local file read through readImage once the reply has finished, else its alt text. */
export function ReplyImage({ src, alt }: { src?: string; alt?: string }): React.JSX.Element {
  const { sessionKey, streaming } = useContext(ReplyImageContext)
  const path = localImagePath(src)
  const [read, setRead] = useState<{ path: string; result: Read }>()
  const [open, setOpen] = useState<HTMLElement>()
  // Main reads in the folder Pi is in: again when that changes, and not while it isn't known.
  const cwd = usePiStore((s) => (sessionKey ? s.sessions[sessionKey]?.cwd : undefined))
  const nowhere = usePiStore((s) => sessionKey !== undefined && s.sessions[sessionKey] !== undefined) && cwd === undefined

  useEffect(() => {
    if (streaming || !sessionKey || !path || nowhere) return
    let live = true
    window.pi
      .readImage(sessionKey, path)
      .then((r) => ('error' in r ? { error: r.error } : { blob: imageBlob({ type: 'image', ...r }) }))
      .catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }))
      .then((result) => live && setRead({ path, result }))
    return () => {
      live = false
    }
  }, [streaming, sessionKey, path, cwd, nowhere])

  const result = read && read.path === path ? read.result : undefined
  const label = alt || (src ? fileName(path ?? src) : '')
  if (result && 'blob' in result) {
    const close = (): void => {
      open?.focus()
      setOpen(undefined)
    }
    return (
      <>
        <button
          type="button"
          className={styles.imageButton}
          aria-label={`View image ${label}`}
          onClick={(e) => setOpen(e.currentTarget)}
        >
          <BlobImage className={styles.image} blob={result.blob} alt={label} />
        </button>
        {open && <ImageOverlay image={result.blob} label={label} onClose={close} />}
      </>
    )
  }
  return <span title={result?.error}>{label}</span>
}
