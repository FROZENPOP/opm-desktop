import { useEffect, useState } from 'react'
import { Check, CircleAlert, Copy } from 'lucide-react'
import { copyText } from './api'
import styles from './transcript.module.css'

const LABEL = { ok: 'Copied', failed: 'Copy failed' }

/** A finished reply's copy button: its markdown text, with "Copied" or "Copy failed" for a moment after. */
export function CopyReply({ text }: { text: string }): React.JSX.Element {
  const [copied, setCopied] = useState<'ok' | 'failed'>()
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(undefined), 1500)
    return () => clearTimeout(t)
  }, [copied])

  const Icon = copied === 'ok' ? Check : copied === 'failed' ? CircleAlert : Copy
  return (
    <div className={styles.replyBar} data-shown={copied ? true : undefined}>
      <button
        type="button"
        className={styles.copyReply}
        aria-label="Copy reply"
        title="Copy reply"
        onClick={() => copyText(text).then(() => setCopied('ok'), () => setCopied('failed'))}
      >
        <Icon size={14} aria-hidden />
      </button>
      <span role="status" className={copied === 'failed' ? styles.copyFailed : undefined}>
        {copied && LABEL[copied]}
      </span>
    </div>
  )
}
