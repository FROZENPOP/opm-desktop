import { bundledLanguages, createHighlighter, type BundledLanguage, type Highlighter } from 'shiki'
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript'

// The JS regex engine needs no WebAssembly, which the renderer's CSP does not allow.
let highlighter: Promise<Highlighter> | undefined

/** Highlighted HTML for a code block (shiki escapes the code), coloured through --shiki-light / --shiki-dark. */
export async function highlight(code: string, lang: string): Promise<string> {
  highlighter ??= createHighlighter({
    themes: ['github-light', 'github-dark'],
    langs: [],
    engine: createJavaScriptRegexEngine()
  })
  const h = await highlighter
  const known = Object.hasOwn(bundledLanguages, lang) ? (lang as BundledLanguage) : undefined
  if (known && !h.getLoadedLanguages().includes(known)) await h.loadLanguage(known)
  return h.codeToHtml(code, {
    lang: known ?? 'text',
    themes: { light: 'github-light', dark: 'github-dark' },
    defaultColor: false
  })
}
