import { Fragment, isValidElement, memo, useEffect, useMemo, useReducer, useRef, type ReactElement, type ReactNode } from 'react'
import ReactMarkdown, { defaultUrlTransform, type Components, type UrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { SessionKey } from '../../../../shared/ipc'
import { CodeBlock } from './code-block'
import { ReplyImageContext } from './image-src'
import { LiveReplyContext } from './live-reply'
import { ReplyImage } from './reply-image'
import { splitBlocks, type Blocks } from './stream-blocks'
import styles from './markdown.module.css'

type MdNode = { type: string; value?: string; children?: MdNode[]; position?: { start: { offset?: number } } }

/** Raw HTML in markdown is shown as text, never rendered. */
function remarkHtmlAsText(): (tree: MdNode) => void {
  const walk = (node: MdNode): void => {
    if (node.type === 'html') node.type = 'text'
    node.children?.forEach(walk)
  }
  return walk
}

const isWebLink = (href: string | undefined): href is string => !!href && /^https?:\/\//i.test(href)

const components: Components = {
  a: ({ href, children }) =>
    // The shell opens target=_blank links in the system browser; other schemes stay plain text.
    isWebLink(href) ? (
      <a href={href} target="_blank" rel="noreferrer">
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
  pre: ({ children }) => {
    const code = isValidElement<{ className?: string; children?: ReactNode }>(children) ? children.props : undefined
    const lang = /language-(\S+)/.exec(code?.className ?? '')?.[1] ?? ''
    return <CodeBlock code={String(code?.children ?? '').replace(/\n$/, '')} lang={lang} />
  },
  img: ({ src, alt }) => <ReplyImage src={typeof src === 'string' ? src : undefined} alt={alt} />
}

// An image src stays as written (the default blanks file: URLs and drive paths); ReplyImage decides what it reads.
// Every other URL, links included, gets the default treatment.
const urlTransform: UrlTransform = (url, key, node) =>
  key === 'src' && node.tagName === 'img' ? url : defaultUrlTransform(url)

const remarkPlugins = [remarkGfm, remarkHtmlAsText]

/** One parse of `text` into elements (no wrapper), and how long it took (ms). */
function parse(text: string, capture?: (tree: MdNode) => void): { el: ReactElement; ms: number } {
  const t0 = performance.now()
  const plugins = capture ? [...remarkPlugins, () => capture] : remarkPlugins
  const el = ReactMarkdown({ children: text, remarkPlugins: plugins, components, urlTransform })
  return { el, ms: performance.now() - t0 }
}

/** A live block is parsed again no sooner than this many times its last parse's cost after that parse started. */
export const LIVE_SHARE = 4

/**
 * One block of markdown. While `live` (the block a reply is still writing), a long block is parsed at most every
 * LIVE_SHARE × its last parse time, so its share of the renderer stays bounded however long it gets; the latest
 * text is always shown within that time, and at once when it stops being live. A short block parses on every update.
 */
const Block = memo(function Block({ text, live }: { text: string; live: boolean }): React.JSX.Element {
  const last = useRef<{ text: string; el: ReactElement; at: number; ms: number } | undefined>(undefined)
  const [, wake] = useReducer((n: number) => n + 1, 0)
  const prev = last.current
  const now = performance.now()
  if (!prev || (prev.text !== text && (!live || now >= prev.at + LIVE_SHARE * prev.ms))) {
    last.current = { text, at: now, ...parse(text) }
  }
  const shown = last.current!
  const behind = shown.text !== text
  const due = shown.at + LIVE_SHARE * shown.ms
  useEffect(() => {
    if (!behind) return
    const t = setTimeout(wake, Math.max(0, due - performance.now()))
    return () => clearTimeout(t)
  }, [behind, due, text])
  return <>{shown.el}</>
})

/**
 * The blocks a finished reply can keep showing, when they are exactly what one full parse gives: every block starts a
 * top-level node of the full parse, and nothing in the text depends on other blocks (link or footnote definitions).
 * Otherwise the full parse's elements, to show instead.
 */
function settle(text: string, prev: Blocks | undefined): { parts: string[] } | { full: ReactElement } {
  const b = splitBlocks(text, prev)
  const parts = [...b.done, text.slice(b.start)]
  if (parts.length === 1) return { parts }
  let root: MdNode | undefined
  const { el } = parse(text, (tree) => (root = tree))
  const starts = new Set(root?.children?.map((n) => n.position?.start.offset))
  const defines = (n: MdNode): boolean => n.type === 'definition' || n.type === 'footnoteDefinition' || !!n.children?.some(defines)
  let at = 0
  const aligned = b.done.every((t) => starts.has((at += t.length)))
  return root && aligned && !defines(root) ? { parts } : { full: el }
}

export const Markdown = memo(function Markdown({
  text,
  sessionKey,
  streaming = false
}: {
  text: string
  /** The session whose folder local images are read from; without it they show as alt text. */
  sessionKey?: SessionKey
  /** While true, images show as alt text and nothing is read, and finished blocks aren't parsed again. */
  streaming?: boolean
}): React.JSX.Element {
  const images = useMemo(() => ({ sessionKey, streaming }), [sessionKey, streaming])
  const blocks = useRef<Blocks | undefined>(undefined)
  const streamed = useRef(false)
  if (streaming) streamed.current = true
  // While streaming: finished blocks are memoised by their text and keep their keys, and the growing one takes the
  // next key, so when it finishes it stays the same element. When the reply ends the blocks stay (same DOM nodes,
  // so a selection or focus inside them survives) if they equal one full parse; otherwise the full parse shows.
  if (streaming) blocks.current = splitBlocks(text, blocks.current)
  const done = useMemo(
    () => (streaming || !streamed.current ? undefined : settle(text, blocks.current)),
    [text, streaming]
  )
  const b = blocks.current
  const view: { parts: string[] } | { full: ReactElement } = streaming && b
    ? { parts: [...b.done, text.slice(b.start)] }
    : (done ?? { parts: [text] })
  return (
    <div className={styles.md}>
      <ReplyImageContext.Provider value={images}>
        <LiveReplyContext.Provider value={streamed.current}>
          {'full' in view
            ? view.full
            : view.parts.map((t, i) => (
                // One parse puts a line break between top-level blocks; so do the blocks.
                <Fragment key={i}>
                  {i > 0 && '\n'}
                  <Block text={t} live={streaming && i === view.parts.length - 1} />
                </Fragment>
              ))}
        </LiveReplyContext.Provider>
      </ReplyImageContext.Provider>
    </div>
  )
})
