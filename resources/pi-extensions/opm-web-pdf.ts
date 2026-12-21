// PDF to text for web_fetch, with pdf.js bundled into vendor/dist/pdfjs.mjs (scripts/build-pdfjs.mjs). Text layer only:
// no OCR, no eval, no font loading, no worker thread (the bundle sets up pdf.js's in-process worker).

interface TextItem {
  str?: string
  hasEOL?: boolean
}
interface PdfPage {
  getTextContent: () => Promise<{ items: TextItem[] }>
}
interface PdfDocument {
  numPages: number
  getPage: (n: number) => Promise<PdfPage>
}
interface LoadingTask {
  promise: Promise<PdfDocument>
  destroy: () => Promise<void>
}
interface PdfJs {
  getDocument: (options: Record<string, unknown>) => LoadingTask
}

const BUNDLE = new URL('./vendor/dist/pdfjs.mjs', import.meta.url).href
let pdfjs: Promise<PdfJs> | undefined

function loadPdfJs(): Promise<PdfJs> {
  // pdf.js warns on stderr that @napi-rs/canvas is missing; text extraction doesn't need it.
  pdfjs ??= (import(BUNDLE) as Promise<PdfJs>).catch((err: unknown) => {
    pdfjs = undefined
    throw err
  })
  return pdfjs
}

export class PdfError extends Error {}

const damaged = 'This PDF is damaged or not a valid PDF, so it can’t be read.'

/** The text of the first maxPages pages, each after a `--- Page N ---` line, and a note when pages were left out. */
export async function pdfToText(
  data: Uint8Array,
  maxPages: number,
  signal: AbortSignal
): Promise<{ text: string; note: string }> {
  signal.throwIfAborted()
  let lib: PdfJs
  try {
    lib = await loadPdfJs()
  } catch (err) {
    throw new PdfError(`The PDF reader is missing or broken (${(err as Error).message}). Run npm install to rebuild it.`)
  }
  const task = lib.getDocument({
    data,
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    useWorkerFetch: false,
    isOffscreenCanvasSupported: false,
    verbosity: 0
  })
  const onAbort = (): void => void task.destroy()
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    let doc: PdfDocument
    try {
      doc = await task.promise
    } catch (err) {
      signal.throwIfAborted()
      const name = (err as Error).name
      if (name === 'PasswordException') throw new PdfError('This PDF is encrypted with a password, so it can’t be read.')
      throw new PdfError(damaged)
    }
    const pages: string[] = []
    let hasText = false
    const count = Math.min(doc.numPages, maxPages)
    for (let n = 1; n <= count; n++) {
      signal.throwIfAborted()
      let items: TextItem[]
      try {
        items = (await (await doc.getPage(n)).getTextContent()).items
      } catch {
        signal.throwIfAborted()
        throw new PdfError(damaged)
      }
      const text = items
        .map((i) => (i.str ?? '') + (i.hasEOL ? '\n' : ''))
        .join('')
        .replace(/[^\S\n]+/g, ' ')
        .replace(/ *\n */g, '\n')
        .trim()
      hasText ||= text !== ''
      pages.push(`--- Page ${n} ---\n${text}`)
    }
    signal.throwIfAborted()
    if (!hasText)
      throw new PdfError('This PDF has no text layer (it is probably scanned images), so there is no text to read.')
    const note = doc.numPages > count ? `\n\n[Read the first ${count} of ${doc.numPages} pages.]` : ''
    return { text: pages.join('\n\n'), note }
  } finally {
    signal.removeEventListener('abort', onAbort)
    void task.destroy()
  }
}
