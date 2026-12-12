import { memo, useMemo, useState } from 'react'
import {
  Check,
  ChevronRight,
  CircleAlert,
  FilePen,
  FilePlus,
  FileText,
  FolderOpen,
  LoaderCircle,
  Search,
  Square,
  SquareTerminal,
  Wrench,
  type LucideIcon
} from 'lucide-react'
import { usePiStore } from '../../store'
import { imageBlob } from './attachments'
import { ClippedPre } from './clipped-pre'
import { ImageThumbs } from './image-thumbs'
import { argSummary, formatDuration, opensDiff, outputText, toolImages } from './tool-info'
import styles from './tool-row.module.css'

export type ToolRowState = 'running' | 'done' | 'error' | 'stopped'

const ICONS: Record<string, LucideIcon> = {
  bash: SquareTerminal,
  read: FileText,
  edit: FilePen,
  write: FilePlus,
  grep: Search,
  find: Search,
  ls: FolderOpen
}

const STATUS: Record<ToolRowState, { Icon: LucideIcon; label: string }> = {
  running: { Icon: LoaderCircle, label: 'Running' },
  done: { Icon: Check, label: 'Done' },
  error: { Icon: CircleAlert, label: 'Error' },
  stopped: { Icon: Square, label: 'Stopped' }
}

const MAX_THUMBS = 5

// memo: a finished row keeps its props, so streaming elsewhere doesn't re-render it.
export const ToolRow = memo(function ToolRow({
  id,
  name,
  args,
  output,
  state,
  durationMs
}: {
  id: string
  name: string
  args: unknown
  /** The result or partial result as Pi sent it. */
  output: unknown
  state: ToolRowState
  durationMs?: number
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const openDiff = usePiStore((s) => s.openDiff)
  const Icon = ICONS[name] ?? Wrench
  const { Icon: StatusIcon, label } = STATUS[state]
  const text = useMemo(() => outputText(output), [output])
  const images = useMemo(() => toolImages(output), [output])
  const blobs = useMemo(() => images.slice(0, MAX_THUMBS).map(imageBlob), [images])
  const argsText = useMemo(() => (open ? JSON.stringify(args, null, 2) : ''), [open, args])

  const click = (): void => {
    setOpen((o) => !o)
    if (opensDiff(name)) openDiff(id)
  }

  return (
    <div className={styles.row} data-kind="tool" data-state={state}>
      <button type="button" className={styles.head} aria-expanded={open} onClick={click}>
        <ChevronRight size={14} className={styles.chevron} aria-hidden />
        <Icon size={14} aria-hidden />
        <span className={styles.name}>{name}</span>
        <span className={styles.summary}>{argSummary(name, args)}</span>
        {durationMs !== undefined && <span className={styles.duration}>{formatDuration(durationMs)}</span>}
        <StatusIcon size={14} className={styles.status} role="img" aria-label={label} />
      </button>
      <ImageThumbs images={blobs} more={images.length - blobs.length} className={styles.images} />
      {open && (
        <div className={styles.body}>
          <div className={styles.caption}>Arguments</div>
          <ClippedPre text={argsText} />
          <div className={styles.caption}>Output</div>
          <ClippedPre text={text || (state === 'running' ? 'Waiting for output…' : 'No output.')} testId="tool-output" />
        </div>
      )}
    </div>
  )
})
