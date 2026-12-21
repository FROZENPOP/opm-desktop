// Entry for resources/pi-extensions/vendor/dist/pdfjs.mjs (built by build-pdfjs.mjs).
// pdf.js uses an in-process "fake worker" when globalThis.pdfjsWorker is set: no worker thread, no child process.
import * as worker from 'pdfjs-dist/legacy/build/pdf.worker.mjs'
export { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'

globalThis.pdfjsWorker = worker
