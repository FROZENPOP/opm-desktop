import { useCallback } from 'react'

/**
 * An image shown through one object URL per blob: made when the img mounts, revoked when it unmounts or the blob
 * changes. Re-renders reuse it, so a large image costs nothing per keystroke or streamed delta.
 */
export function BlobImage({ blob, alt, className }: { blob: Blob; alt: string; className?: string }): React.JSX.Element {
  const ref = useCallback(
    (img: HTMLImageElement | null) => {
      if (!img) return
      const url = URL.createObjectURL(blob)
      img.src = url
      return () => URL.revokeObjectURL(url)
    },
    [blob]
  )
  return <img ref={ref} alt={alt} className={className} />
}
