import type { CSSProperties } from 'react'
import type { BundledLanguage, Highlighter } from 'shiki'

export interface Token {
  content: string
  style?: CSSProperties
}

/** Files larger than this (characters) stay plain text: highlighting 300 KB blocked the renderer for over a second. */
export const HIGHLIGHT_LIMIT = 64_000

let highlighter: Promise<Highlighter> | undefined

/** Syntax tokens per line, by file extension; undefined for unknown types. Loads shiki only when called; may throw. */
export async function highlight(path: string, text: string): Promise<Token[][] | undefined> {
  const ext = path.toLowerCase().match(/\.([a-z0-9+#-]+)$/)?.[1]
  if (!ext || text.length > HIGHLIGHT_LIMIT) return undefined
  const { bundledLanguages, createHighlighter } = await import('shiki')
  if (!Object.hasOwn(bundledLanguages, ext)) return undefined
  const lang = ext as BundledLanguage
  // The JS regex engine needs no WebAssembly, which the renderer's CSP does not allow.
  highlighter ??= import('shiki/engine/javascript').then(({ createJavaScriptRegexEngine }) =>
    createHighlighter({ themes: ['github-light', 'github-dark'], langs: [], engine: createJavaScriptRegexEngine() })
  )
  const h = await highlighter
  if (!h.getLoadedLanguages().includes(lang)) await h.loadLanguage(lang)
  const { tokens } = h.codeToTokens(text, { lang, themes: { light: 'github-light', dark: 'github-dark' } })
  return tokens.map((line) => line.map((t) => ({ content: t.content, style: t.htmlStyle as CSSProperties | undefined })))
}
