import type { PictureViewerLabels } from '@/components/chat/picture-viewer'

import type { DocumentImage, DocumentOriginal, ReadingSection } from './document-view-contract'
import type { ReplyItem } from './reply-blocks'

type ViewerImage = NonNullable<ReplyItem['image']>

/** What the picture viewer steps through, in the shape it takes. */
export interface DocumentViewerPicture {
  key: string
  image: ViewerImage
  caption: string
}

/** The operator dashboard's own wording for the viewer's buttons. */
export const DOCUMENT_VIEWER_LABELS: PictureViewerLabels = {
  expand: 'View full size',
  close: 'Close',
  actualSize: 'Actual size',
  fit: 'Fit to screen',
  original: 'Open in new tab',
  previous: 'Previous picture',
  next: 'Next picture',
}

export type DocumentViewMode = 'original' | 'as-read'

/** Only a PDF has an original worth drawing; it is the view a PDF opens on. */
export const hasOriginalView = (original: DocumentOriginal | null | undefined): boolean => original?.kind === 'pdf'

export const defaultViewMode = (original: DocumentOriginal | null | undefined): DocumentViewMode =>
  hasOriginalView(original) ? 'original' : 'as-read'

export const pageLabel = (pageNumber: number): string => `Page ${pageNumber}`

const isStored = (image: DocumentImage): image is DocumentImage & { src: string } =>
  image.status === 'stored' && Boolean(image.src)

/** A stored picture as the viewer takes it; one that is waiting, skipped, or over the limit has nothing to open. */
const toViewerPicture = (image: DocumentImage): DocumentViewerPicture | null => {
  if (!isStored(image)) return null
  const label = image.pageNumber ? pageLabel(image.pageNumber) : 'Picture'
  const alt = image.alt || image.caption || label
  return {
    key: image.id,
    image: {
      src: image.src,
      ...(image.srcSet ? { srcSet: image.srcSet } : {}),
      ...(image.fullSizeSrc ? { fullSizeSrc: image.fullSizeSrc } : {}),
      alt,
      width: image.width ?? 0,
      height: image.height ?? 0,
    },
    caption: image.caption || image.alt || label,
  }
}

export const toViewerPictures = (images: readonly DocumentImage[]): DocumentViewerPicture[] =>
  images.flatMap((image) => {
    const picture = toViewerPicture(image)
    return picture ? [picture] : []
  })

/** The stored picture a reading's picture section names; null when the document no longer has it. */
export const resolveSectionPicture = (
  section: Extract<ReadingSection, { kind: 'picture' }>,
  images: readonly DocumentImage[],
): DocumentImage | null => images.find((image) => image.id === section.imageId && isStored(image)) ?? null

/** A page sheet is never drawn wider than this, however wide the panel. */
export const MAX_SHEET_CSS_WIDTH = 880
/** The most pixels one page canvas may hold, so a large sheet at a high pixel ratio stays within memory. */
export const MAX_PAGE_CANVAS_PIXELS = 8_000_000
const MAX_PIXEL_RATIO = 2
/** The long edge of the page copy the viewer opens, and the most pixels it may hold. */
const FULL_SIZE_LONG_EDGE = 2400
const MAX_FULL_SIZE_CANVAS_PIXELS = 16_000_000

interface Size {
  width: number
  height: number
}

/** The width a sheet takes in a panel, and the height that keeps the page's proportions. */
export const sheetCssSize = (page: Size, panelWidth: number): Size => {
  const width = Math.max(1, Math.min(panelWidth, MAX_SHEET_CSS_WIDTH))
  return { width, height: (width * page.height) / page.width }
}

/**
 * The pdf.js scale to render a page for a sheet of `cssWidth`: its css scale times the pixel ratio
 * (at most 2), reduced so the canvas stays within the pixel cap.
 */
export const pageRenderScale = (page: Size, cssWidth: number, devicePixelRatio: number): number => {
  const wanted = (cssWidth / page.width) * Math.min(Math.max(devicePixelRatio, 1), MAX_PIXEL_RATIO)
  const cap = Math.sqrt(MAX_PAGE_CANVAS_PIXELS / (page.width * page.height))
  return Math.min(wanted, cap)
}

/** The scale for the full-size copy of a page: its long edge near 2400 px, within the pixel cap. */
export const fullSizeRenderScale = (page: Size): number => {
  const wanted = FULL_SIZE_LONG_EDGE / Math.max(page.width, page.height)
  const cap = Math.sqrt(MAX_FULL_SIZE_CANVAS_PIXELS / (page.width * page.height))
  return Math.min(wanted, cap)
}
