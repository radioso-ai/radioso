'use client'

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'

import { DocumentPictureViewer } from '@/components/dashboard/documents/document-picture-viewer'
import { Spinner } from '@/components/ui/spinner'
import { documentsApi } from '@/lib/api-documents'
import { fullSizeRenderScale, pageLabel, pageRenderScale, sheetCssSize, type DocumentViewerPicture } from '@/lib/document-views'
import { drawPage, loadPage, openPdf, renderPageToBlob, type PdfPageSize } from '@/lib/pdf-document'

interface LoadedPage {
  page: PDFPageProxy
  size: PdfPageSize
}

type Loaded =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'ready'; pdf: PDFDocumentProxy; pageCount: number; firstSize: PdfPageSize }

/** Panel widths are rounded to this, so dragging a window edge redraws the pages in steps, not on every pixel. */
const WIDTH_STEP = 16

/** The page-number column and its gap beside each sheet. */
const PAGE_NUMBER_COLUMN = 36

const scrollParentOf = (element: HTMLElement): HTMLElement | null => {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY)) return parent
  }
  return null
}

/**
 * Which sheets are within a viewport of the scroll view, from one observer for all of them. Page 1
 * counts as near until the observer reports, so the first page draws without waiting for it.
 */
function useNearPages() {
  const [near, setNear] = useState<ReadonlySet<number>>(() => new Set([1]))
  const observer = useRef<IntersectionObserver | null>(null)
  const elements = useRef(new Map<number, HTMLElement>())

  const watch = useCallback((root: HTMLElement | null) => {
    observer.current?.disconnect()
    observer.current = null
    if (!root || typeof IntersectionObserver === 'undefined') return
    const created = new IntersectionObserver(
      (entries) => {
        setNear((current) => {
          const next = new Set(current)
          for (const entry of entries) {
            const page = Number((entry.target as HTMLElement).dataset.page)
            if (entry.isIntersecting) next.add(page)
            else next.delete(page)
          }
          const unchanged = next.size === current.size && [...next].every((page) => current.has(page))
          return unchanged ? current : next
        })
      },
      { root: scrollParentOf(root), rootMargin: '100% 0px' },
    )
    for (const element of elements.current.values()) created.observe(element)
    observer.current = created
  }, [])

  const register = useCallback((pageNumber: number, element: HTMLElement | null) => {
    const previous = elements.current.get(pageNumber)
    if (previous) observer.current?.unobserve(previous)
    if (element) {
      elements.current.set(pageNumber, element)
      observer.current?.observe(element)
    } else {
      elements.current.delete(pageNumber)
    }
  }, [])

  useEffect(() => () => observer.current?.disconnect(), [])

  return { near, watch, register }
}

/**
 * One page as a white sheet. It is laid out from the first page's size until its own is known, loads
 * and draws itself when it nears the scroll view, and gives its canvas back when it is far from it,
 * so a long document holds only the pages around the reader.
 */
function PdfSheet({
  pdf,
  pageNumber,
  firstSize,
  panelWidth,
  near,
  busy,
  register,
  onOpen,
}: {
  pdf: PDFDocumentProxy
  pageNumber: number
  firstSize: PdfPageSize
  panelWidth: number
  near: boolean
  busy: boolean
  register: (pageNumber: number, element: HTMLElement | null) => void
  onOpen: () => void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [entry, setEntry] = useState<LoadedPage | null>(null)
  const attach = useCallback((element: HTMLElement | null) => register(pageNumber, element), [register, pageNumber])
  const size = entry?.size ?? firstSize
  const css = sheetCssSize(size, panelWidth)

  useEffect(() => {
    if (!near || entry) return
    let cancelled = false
    loadPage(pdf, pageNumber).then(
      (loaded) => { if (!cancelled) setEntry(loaded) },
      () => {},
    )
    return () => { cancelled = true }
  }, [near, entry, pdf, pageNumber])

  useEffect(() => {
    const target = canvas.current
    if (!near || !entry || !target) return
    const task = drawPage(entry.page, target, pageRenderScale(entry.size, css.width, window.devicePixelRatio || 1))
    task.promise.catch(() => {})
    return () => {
      task.cancel()
      target.width = 0
      target.height = 0
      entry.page.cleanup()
    }
  }, [near, entry, css.width])

  return (
    <li className="flex items-start gap-3">
      <span className="w-6 shrink-0 pt-1 text-right text-xs tabular-nums text-muted-foreground" aria-hidden="true">
        {pageNumber}
      </span>
      <button
        ref={attach}
        data-page={pageNumber}
        type="button"
        onClick={onOpen}
        aria-label={`Open page ${pageNumber} full size`}
        style={{ width: css.width, height: css.height }}
        className="relative block shrink-0 cursor-zoom-in overflow-hidden rounded-sm bg-white shadow-sm ring-1 ring-border outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        <canvas ref={canvas} width={0} height={0} className="block h-full w-full" />
        {busy ? (
          <span className="absolute inset-0 flex items-center justify-center bg-white/60">
            <Spinner className="size-6" />
          </span>
        ) : null}
      </button>
    </li>
  )
}

/**
 * The PDF as it was uploaded, drawn in the page with pdf.js. The file is fetched once and the sheets
 * appear as soon as the page count is known; each loads and draws as it scrolls near view, and a click
 * opens the page full size in the picture viewer.
 */
export function DocumentOriginalView({ documentId }: { documentId: string }) {
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' })
  const [panelWidth, setPanelWidth] = useState(0)
  const container = useRef<HTMLDivElement>(null)
  const [opening, setOpening] = useState<number | null>(null)
  const [viewing, setViewing] = useState<DocumentViewerPicture | null>(null)
  const viewingUrl = useRef<string | null>(null)
  const openRequest = useRef(0)
  const { near, watch, register } = useNearPages()

  useEffect(() => {
    const controller = new AbortController()
    let pdfToDestroy: { destroy: () => Promise<void> } | null = null
    void (async () => {
      try {
        const bytes = await (await documentsApi.getDocumentOriginal(documentId, controller.signal)).arrayBuffer()
        const task = await openPdf(bytes)
        pdfToDestroy = task
        if (controller.signal.aborted) return void task.destroy()
        const pdf = await task.promise
        const first = await loadPage(pdf, 1)
        if (!controller.signal.aborted) setLoaded({ status: 'ready', pdf, pageCount: pdf.numPages, firstSize: first.size })
      } catch {
        if (!controller.signal.aborted) setLoaded({ status: 'failed' })
      }
    })()
    return () => {
      controller.abort()
      void pdfToDestroy?.destroy()
    }
  }, [documentId])

  useLayoutEffect(() => {
    const element = container.current
    if (!element) return
    const measure = () => setPanelWidth(Math.floor(element.clientWidth / WIDTH_STEP) * WIDTH_STEP)
    measure()
    watch(element)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [loaded.status, watch])

  const releaseViewingUrl = useCallback(() => {
    if (viewingUrl.current) URL.revokeObjectURL(viewingUrl.current)
    viewingUrl.current = null
  }, [])

  const closeViewer = useCallback(() => {
    releaseViewingUrl()
    setViewing(null)
  }, [releaseViewingUrl])

  // A page still drawing for the viewer when this view goes away is dropped, not shown.
  useEffect(() => () => {
    openRequest.current += 1
    releaseViewingUrl()
  }, [releaseViewingUrl])

  const openPage = async (pdf: PDFDocumentProxy, pageNumber: number) => {
    if (opening !== null) return
    const request = ++openRequest.current
    setOpening(pageNumber)
    try {
      const { page, size } = await loadPage(pdf, pageNumber)
      const { blob, width, height } = await renderPageToBlob(page, fullSizeRenderScale(size))
      if (request !== openRequest.current) return
      releaseViewingUrl()
      const url = URL.createObjectURL(blob)
      viewingUrl.current = url
      const label = pageLabel(pageNumber)
      setViewing({ key: `page-${pageNumber}`, image: { src: url, fullSizeSrc: url, alt: label, width, height }, caption: label })
    } catch {
      // The sheet stays as it was; the page can be tried again.
    } finally {
      if (request === openRequest.current) setOpening(null)
    }
  }

  if (loaded.status === 'loading') {
    return (
      <div className="flex min-h-[40vh] items-center justify-center" role="status" aria-label="Loading the original">
        <Spinner className="size-6" />
      </div>
    )
  }

  if (loaded.status === 'failed') {
    return (
      <p role="alert" className="rounded-md bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
        The original could not be shown here. Use Download to open the file.
      </p>
    )
  }

  const { pdf, pageCount, firstSize } = loaded
  return (
    <div ref={container} className="w-full">
      {panelWidth > 0 ? (
        <ol aria-label="Pages of the original" className="flex flex-col gap-4">
          {Array.from({ length: pageCount }, (_, index) => (
            <PdfSheet
              key={index}
              pdf={pdf}
              pageNumber={index + 1}
              firstSize={firstSize}
              panelWidth={panelWidth - PAGE_NUMBER_COLUMN}
              near={near.has(index + 1)}
              busy={opening === index + 1}
              register={register}
              onOpen={() => { void openPage(pdf, index + 1) }}
            />
          ))}
        </ol>
      ) : null}
      {viewing ? <DocumentPictureViewer pictures={[viewing]} index={0} onIndexChange={() => {}} onClose={closeViewer} /> : null}
    </div>
  )
}
