import { FileText, TriangleAlert, X } from 'lucide-react'
import { formatSize, type Attachment } from './attachments'
import { BlobImage } from './blob-image'
import styles from './composer.module.css'

/** The composer's attachments: image thumbnails and file names, each removable. */
export function AttachmentChips({
  attachments,
  imagesBlocked,
  onRemove
}: {
  attachments: Attachment[]
  /** The model can't read images: image chips carry a warning. */
  imagesBlocked: boolean
  onRemove: (id: number) => void
}): React.JSX.Element {
  return (
    <ul className={styles.attachments} aria-label="Attachments">
      {attachments.map((a) => {
        const warn = imagesBlocked && a.kind === 'image'
        return (
          <li key={a.id} className={styles.attachment} data-warn={warn || undefined} title={`${a.name}, ${formatSize(a.size)}`}>
            {a.kind === 'image' ? (
              <BlobImage className={styles.thumb} blob={a.file} alt={a.name} />
            ) : (
              <>
                <FileText size={14} aria-hidden className={styles.fileIcon} />
                <span className={styles.fileName}>{a.name}</span>
                <span className={styles.fileSize}>{formatSize(a.size)}</span>
              </>
            )}
            {warn && <TriangleAlert size={14} className={styles.warnIcon} role="img" aria-label="This model can't read images" />}
            <button type="button" className={styles.remove} aria-label={`Remove ${a.name}`} onClick={() => onRemove(a.id)}>
              <X size={12} aria-hidden />
            </button>
          </li>
        )
      })}
    </ul>
  )
}
