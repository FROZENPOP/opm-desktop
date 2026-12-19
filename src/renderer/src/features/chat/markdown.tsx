import { isValidElement, memo, useMemo, useRef, type ReactNode } from 'react'
import ReactMarkdown, { defaultUrlTransform, type Components, type UrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { SessionKey } from '../../../../shared/ipc'
import { CodeBlock } from './code-block'
import { ReplyImageContext } from './image-src'
import { LiveReplyContext } from './live-reply'
import { ReplyImage } from './reply-image'
import { splitBlocks, type Blocks } from './stream-blocks'
import styles from './markdown.module.css'

type MdNode = { type: string; value?: string; children?: MdNode[] }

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

/** One parse of `text`, without a wrapper, so blocks parsed apart sit in the page as one parse would put them. */
const Parsed = memo(function Parsed({ text }: { text: string }): React.JSX.Element {
  return (
    <ReactMarkdown remarkPlugins={remarkPlugins} components={components} urlTransform={urlTransform}>
      {text}
    </ReactMarkdown>
  )
})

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
  // next key, so when it finishes it stays the same element. Once done: one full parse.
  blocks.current = streaming ? splitBlocks(text, blocks.current) : undefined
  const b = blocks.current
  return (
    <div className={styles.md}>
      <ReplyImageContext.Provider value={images}>
        <LiveReplyContext.Provider value={streamed.current}>
          {b ? (
            <>
              {b.done.map((t, i) => (
                <Parsed key={i} text={t} />
              ))}
              <Parsed key={b.done.length} text={text.slice(b.start)} />
            </>
          ) : (
            <Parsed text={text} />
          )}
        </LiveReplyContext.Provider>
      </ReplyImageContext.Provider>
    </div>
  )
})
