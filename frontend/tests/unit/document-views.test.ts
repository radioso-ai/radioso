import { describe, expect, it } from 'vitest'

import type { DocumentImage } from '@/lib/document-view-contract'
import {
  MAX_PAGE_CANVAS_PIXELS,
  MAX_SHEET_CSS_WIDTH,
  defaultViewMode,
  fullSizeRenderScale,
  pageRenderScale,
  resolveSectionPicture,
  sheetCssSize,
  toViewerPictures,
} from '@/lib/document-views'

const image = (overrides: Partial<DocumentImage> = {}): DocumentImage => ({
  id: 'img-1',
  role: 'inline',
  status: 'stored',
  alt: '',
  caption: null,
  width: 800,
  height: 600,
  sourceUrl: 'https://cdn.example/a.jpg',
  siteWide: false,
  src: '/images/img-1/640',
  ...overrides,
})

describe('view mode', () => {
  it('opens a PDF on its original and everything else as read', () => {
    expect(defaultViewMode({ filename: 'a.pdf', sizeBytes: 1, kind: 'pdf' })).toBe('original')
    expect(defaultViewMode({ filename: 'a.docx', sizeBytes: 1, kind: 'other' })).toBe('as-read')
    expect(defaultViewMode(null)).toBe('as-read')
    expect(defaultViewMode(undefined)).toBe('as-read')
  })
})

describe('page sheets', () => {
  const a4 = { width: 595, height: 842 }

  it('keeps the page proportions and never grows past the maximum width', () => {
    const narrow = sheetCssSize(a4, 400)
    expect(narrow.width).toBe(400)
    expect(narrow.height).toBeCloseTo(400 * (842 / 595))
    expect(sheetCssSize(a4, 4000).width).toBe(MAX_SHEET_CSS_WIDTH)
  })

  it('renders at the sheet width times the pixel ratio, at most 2', () => {
    expect(pageRenderScale(a4, 595, 1)).toBeCloseTo(1)
    expect(pageRenderScale(a4, 595, 2)).toBeCloseTo(2)
    expect(pageRenderScale(a4, 595, 3)).toBeCloseTo(2)
    expect(pageRenderScale(a4, 595, 0)).toBeCloseTo(1)
  })

  it('caps the canvas size for a very large page', () => {
    const poster = { width: 4000, height: 6000 }
    const scale = pageRenderScale(poster, 880, 2)
    expect(poster.width * scale * poster.height * scale).toBeLessThanOrEqual(MAX_PAGE_CANVAS_PIXELS + 1)
  })

  it('draws the full-size copy with its long edge near 2400 px', () => {
    expect(fullSizeRenderScale(a4) * 842).toBeCloseTo(2400)
    expect(fullSizeRenderScale({ width: 20000, height: 20000 })).toBeLessThan(0.2)
  })
})

describe('pictures', () => {
  it('offers only stored pictures to the viewer, labelled by page when it has one', () => {
    const pictures = toViewerPictures([
      image({ id: 'a', pageNumber: 3 }),
      image({ id: 'b', status: 'skipped', src: undefined }),
      image({ id: 'c', alt: 'The north face', fullSizeSrc: '/images/c/2048' }),
    ])
    expect(pictures.map((picture) => picture.key)).toEqual(['a', 'c'])
    expect(pictures[0]?.caption).toBe('Page 3')
    expect(pictures[1]?.image).toMatchObject({ alt: 'The north face', fullSizeSrc: '/images/c/2048' })
  })

  it('resolves a picture section to a stored picture only', () => {
    const images = [image({ id: 'a' }), image({ id: 'b', status: 'over_limit', src: undefined })]
    expect(resolveSectionPicture({ kind: 'picture', imageId: 'a' }, images)?.id).toBe('a')
    expect(resolveSectionPicture({ kind: 'picture', imageId: 'b' }, images)).toBeNull()
    expect(resolveSectionPicture({ kind: 'picture', imageId: 'zzz' }, images)).toBeNull()
  })
})
