import { useState } from 'react'
import { ChevronRight, FileText } from 'lucide-react'
import { formatSize } from './attachments'
import styles from './transcript.module.css'

/** A text file inlined into a sent message: a chip with its name and size; the text stays collapsed under it. */
export function FileBlock({ name, text }: { name: string; text: string }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <div className={styles.file}>
      <button type="button" className={styles.fileHead} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <ChevronRight size={14} aria-hidden className={styles.fileChevron} />
        <FileText size={14} aria-hidden />
        <span className={styles.fileName}>{name}</span>
        <span className={styles.fileSize}>{formatSize(new TextEncoder().encode(text).length)}</span>
      </button>
      {open && <pre className={styles.fileBody}>{text}</pre>}
    </div>
  )
}
