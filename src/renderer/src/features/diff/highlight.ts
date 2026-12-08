import type { CSSProperties } from 'react'

export interface Token {
  content: string
  style?: CSSProperties
}

/** Files larger than this stay plain text: highlighting them would stall the pane. */
const MAX_HIGHLIGHT = 300_000

/** Syntax tokens per line, by file extension; undefined means plain text. Loads shiki only when called. */
export async function highlight(path: string, text: string): Promise<Token[][] | undefined> {
  const ext = path.toLowerCase().match(/\.([a-z0-9+#-]+)$/)?.[1]
  if (!ext || text.length > MAX_HIGHLIGHT) return undefined
  const { bundledLanguages, codeToTokens } = await import('shiki')
  if (!(ext in bundledLanguages)) return undefined
  const { tokens } = await codeToTokens(text, { lang: ext as keyof typeof bundledLanguages, themes: { light: 'github-light', dark: 'github-dark' } })
  return tokens.map((line) => line.map((t) => ({ content: t.content, style: t.htmlStyle as CSSProperties | undefined })))
}
