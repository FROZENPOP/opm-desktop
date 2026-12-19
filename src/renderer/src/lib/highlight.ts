// The one shiki highlighter, shared by chat code blocks and the diff pane's File view. shiki is loaded by dynamic
// import the first time code is shown, so it is not in the startup bundle.
import type { CSSProperties } from 'react'
import type { BundledLanguage, Highlighter } from 'shiki'

export interface Token {
  content: string
  style?: CSSProperties
}

/** Files larger than this (characters) stay plain text: highlighting 300 KB blocked the renderer for over a second. */
export const HIGHLIGHT_LIMIT = 64_000

const THEMES = { light: 'github-light', dark: 'github-dark' } as const

let loading: Promise<{ h: Highlighter; langs: Record<string, unknown> }> | undefined
// Set once loaded, so a block whose language is loaded can be highlighted without waiting.
let ready: { h: Highlighter; langs: Record<string, unknown> } | undefined

/** The highlighter with `lang` loaded; the language is undefined when shiki doesn't know it. May throw. */
async function load(lang: string): Promise<[Highlighter, BundledLanguage | undefined]> {
  loading ??= Promise.all([import('shiki'), import('shiki/engine/javascript')]).then(
    async ([{ bundledLanguages, createHighlighter }, { createJavaScriptRegexEngine }]) => {
      // The JS regex engine needs no WebAssembly, which the renderer's CSP does not allow.
      const h = await createHighlighter({ themes: Object.values(THEMES), langs: [], engine: createJavaScriptRegexEngine() })
      return (ready = { h, langs: bundledLanguages })
    }
  )
  const { h, langs } = await loading
  const known = Object.hasOwn(langs, lang) ? (lang as BundledLanguage) : undefined
  if (known && !h.getLoadedLanguages().includes(known)) await h.loadLanguage(known)
  return [h, known]
}

const toHtml = (h: Highlighter, code: string, lang: BundledLanguage | 'text'): string =>
  h.codeToHtml(code, { lang, themes: THEMES, defaultColor: false })

/** Highlighted HTML for a code block (shiki escapes the code), coloured through --shiki-light / --shiki-dark. */
export async function highlightCode(code: string, lang: string): Promise<string> {
  const [h, known] = await load(lang)
  return toHtml(h, code, known ?? 'text')
}

/**
 * The same HTML at once, when the highlighter and the block's language are already loaded; otherwise undefined.
 * Lets a code block that remounts (a reply that just ended) start highlighted instead of flashing plain text.
 */
export function highlightCodeNow(code: string, lang: string): string | undefined {
  if (!ready) return undefined
  const known = Object.hasOwn(ready.langs, lang) ? (lang as BundledLanguage) : undefined
  if (known && !ready.h.getLoadedLanguages().includes(known)) return undefined
  try {
    return toHtml(ready.h, code, known ?? 'text')
  } catch {
    return undefined // the async path shows its error the usual way
  }
}

/** Syntax tokens per line, by file extension; undefined for unknown types or large files. May throw. */
export async function highlightFile(path: string, text: string): Promise<Token[][] | undefined> {
  const ext = path.toLowerCase().match(/\.([a-z0-9+#-]+)$/)?.[1]
  if (!ext || text.length > HIGHLIGHT_LIMIT) return undefined
  const [h, lang] = await load(ext)
  if (!lang) return undefined
  const { tokens } = h.codeToTokens(text, { lang, themes: THEMES })
  return tokens.map((line) => line.map((t) => ({ content: t.content, style: t.htmlStyle as CSSProperties | undefined })))
}
