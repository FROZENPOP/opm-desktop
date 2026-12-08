import { useEffect, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { highlight } from './highlight'
import styles from './code-block.module.css'

export function CodeBlock({ code, lang }: { code: string; lang: string }): React.JSX.Element {
  const [html, setHtml] = useState<{ code: string; html: string }>()
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let live = true
    highlight(code, lang).then(
      (h) => live && setHtml({ code, html: h }),
      () => live && setHtml(undefined) // unhighlighted text is a fine fallback
    )
    return () => {
      live = false
    }
  }, [code, lang])

  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(t)
  }, [copied])

  const copy = (): void => {
    void navigator.clipboard.writeText(code).then(() => setCopied(true))
  }

  return (
    <div className={styles.block}>
      <div className={styles.bar}>
        <span>{lang || 'text'}</span>
        <button type="button" className={styles.copy} aria-label={copied ? 'Copied' : 'Copy code'} onClick={copy}>
          {copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
        </button>
      </div>
      {html?.code === code ? (
        // shiki's output escapes the code; it is the only HTML ever injected.
        <div className={styles.code} dangerouslySetInnerHTML={{ __html: html.html }} />
      ) : (
        <pre className={styles.code}>
          <code>{code}</code>
        </pre>
      )}
    </div>
  )
}
