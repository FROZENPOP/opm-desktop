import { useContext, useEffect, useRef, useState } from 'react'
import { Check, CircleAlert, Copy } from 'lucide-react'
import { highlightCode, highlightCodeNow } from '../../lib/highlight'
import { LiveReplyContext } from './live-reply'
import styles from './code-block.module.css'

/** While a block streams, highlight it at most this often (ms); the latest code always gets a final pass. */
const THROTTLE_MS = 150

const COPY_LABEL = { idle: 'Copy code', ok: 'Copied', failed: 'Copy failed' }

export function CodeBlock({ code, lang }: { code: string; lang: string }): React.JSX.Element {
  // The last highlighted HTML stays on screen while a newer highlight is pending, so a streaming block never
  // flickers back to plain text once it has been highlighted.
  const live = useContext(LiveReplyContext)
  const [html, setHtml] = useState(() => (live ? highlightCodeNow(code, lang) : undefined))
  const [copied, setCopied] = useState<'ok' | 'failed'>()
  const lastStart = useRef(0)
  const seq = useRef({ started: 0, shown: 0 })
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    const t = setTimeout(
      () => {
        lastStart.current = Date.now()
        const n = ++seq.current.started
        const show = (h: string | undefined): void => {
          if (!mounted.current || n < seq.current.shown) return
          seq.current.shown = n
          setHtml(h)
        }
        // A failed highlight shows the current code as plain text, never an older highlight.
        highlightCode(code, lang).then(show, () => show(undefined))
      },
      Math.max(0, lastStart.current + THROTTLE_MS - Date.now())
    )
    return () => clearTimeout(t)
  }, [code, lang])

  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(undefined), 1500)
    return () => clearTimeout(t)
  }, [copied])

  const copy = (): void => {
    navigator.clipboard.writeText(code).then(
      () => setCopied('ok'),
      () => setCopied('failed')
    )
  }

  return (
    <div className={styles.block}>
      <div className={styles.bar}>
        <span data-no-find>{lang || 'text'}</span>
        {copied === 'failed' && (
          <span role="status" className={styles.failed}>
            Copy failed
          </span>
        )}
        <button type="button" className={styles.copy} aria-label={COPY_LABEL[copied ?? 'idle']} onClick={copy}>
          {copied === 'ok' ? (
            <Check size={14} aria-hidden />
          ) : copied === 'failed' ? (
            <CircleAlert size={14} aria-hidden />
          ) : (
            <Copy size={14} aria-hidden />
          )}
        </button>
      </div>
      {html !== undefined ? (
        // shiki's output escapes the code; it is the only HTML ever injected.
        <div className={styles.code} dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <pre className={styles.code}>
          <code>{code}</code>
        </pre>
      )}
    </div>
  )
}
