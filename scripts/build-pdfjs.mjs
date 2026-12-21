// Bundles pdf.js into one ESM file the web_fetch extension imports by relative path (Pi has no node_modules next to
// the extensions). Generated, not committed; runs on npm install/ci (postinstall).
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))

await build({
  configFile: false,
  root,
  logLevel: 'warn',
  ssr: { noExternal: true, target: 'node' },
  build: {
    ssr: fileURLToPath(new URL('./pdfjs-entry.mjs', import.meta.url)),
    outDir: 'resources/pi-extensions/vendor/dist',
    emptyOutDir: false,
    minify: true,
    sourcemap: false,
    copyPublicDir: false,
    rollupOptions: { output: { format: 'es', entryFileNames: 'pdfjs.mjs', codeSplitting: false } }
  }
})
