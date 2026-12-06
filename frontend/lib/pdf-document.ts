import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'

/** pdf.js's character maps, standard fonts and JPEG 2000 decoder, copied here by `scripts/sync-pdfjs-assets.mjs`. */
const PDFJS_ASSETS = '/pdfjs'

/**
 * pdf.js's legacy build, which carries the polyfills older and managed browsers lack (the modern
 * build calls `Promise.try` and `Math.sumPrecise` unguarded), loaded on first use so the dashboard's bundle does not carry it. The worker is a bundled
 * asset served from this origin (the CSP allows `worker-src 'self'`). The bytes are parsed here and
 * never evaluated: pdf.js 6 has no eval path for fonts (the `isEvalSupported` option is gone), and XFA
 * forms, which run scripts, are not enabled.
 */
export const openPdf = async (bytes: ArrayBuffer): Promise<PDFDocumentLoadingTask> => {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  if (!pdfjs.GlobalWorkerOptions.workerSrc) {
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/legacy/build/pdf.worker.min.mjs', import.meta.url).toString()
  }
  return pdfjs.getDocument({
    data: new Uint8Array(bytes),
    enableXfa: false,
    cMapUrl: `${PDFJS_ASSETS}/cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${PDFJS_ASSETS}/standard_fonts/`,
    // The dashboard's CSP does not allow compiling WebAssembly, so pdf.js decodes JPEG 2000 and JBIG2
    // with its plain JavaScript fallbacks, which it finds at `wasmUrl`.
    useWasm: false,
    wasmUrl: `${PDFJS_ASSETS}/wasm/`,
  })
}

export interface PdfPageSize {
  width: number
  height: number
}

/** One page with its size at scale 1, which a sheet is laid out from. */
export const loadPage = async (pdf: PDFDocumentProxy, pageNumber: number): Promise<{ page: PDFPageProxy; size: PdfPageSize }> => {
  const page = await pdf.getPage(pageNumber)
  const { width, height } = page.getViewport({ scale: 1 })
  return { page, size: { width, height } }
}

/** Draws a page onto a canvas at `scale`; resolves when drawn, rejects when cancelled. */
export const drawPage = (page: PDFPageProxy, canvas: HTMLCanvasElement, scale: number) => {
  const viewport = page.getViewport({ scale })
  canvas.width = Math.floor(viewport.width)
  canvas.height = Math.floor(viewport.height)
  return page.render({ canvas, viewport })
}

/** A page drawn at `scale` as a PNG blob, for the viewer. */
export const renderPageToBlob = async (page: PDFPageProxy, scale: number): Promise<{ blob: Blob; width: number; height: number }> => {
  const canvas = document.createElement('canvas')
  try {
    await drawPage(page, canvas, scale).promise
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    if (!blob) throw new Error('The page could not be drawn')
    return { blob, width: canvas.width, height: canvas.height }
  } finally {
    canvas.width = 0
    canvas.height = 0
  }
}
