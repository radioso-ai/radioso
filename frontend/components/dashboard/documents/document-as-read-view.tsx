'use client'

import { useEffect, useState, type ReactNode } from 'react'

import { DocumentPictureViewer } from '@/components/dashboard/documents/document-picture-viewer'
import { MarkdownContent } from '@/components/markdown/markdown-content'
import { Spinner } from '@/components/ui/spinner'
import { documentsApi } from '@/lib/api-documents'
import type { DocumentImage, DocumentReading, ReadingSection } from '@/lib/document-view-contract'
import { pageLabel, resolveSectionPicture, toViewerPictures } from '@/lib/document-views'

type Loaded = { status: 'loading' } | { status: 'failed' } | { status: 'ready'; reading: DocumentReading }

function PictureSection({ image, onOpen }: { image: DocumentImage; onOpen: () => void }) {
  const label = image.alt || image.caption || 'Picture'
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`Open ${label} full size`}
      className="block cursor-zoom-in rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- a stored copy served by the backend's image route */}
      <img src={image.src} alt="" loading="lazy" className="max-h-40 max-w-full rounded-md border border-border object-contain" />
    </button>
  )
}

function SectionView({
  section,
  images,
  onOpenPicture,
}: {
  section: ReadingSection
  images: readonly DocumentImage[]
  onOpenPicture: (imageId: string) => void
}) {
  switch (section.kind) {
    case 'text':
      return <p className="whitespace-pre-wrap">{section.text}</p>
    case 'markdown':
      return <MarkdownContent content={section.markdown} variant="document" />
    case 'table':
    case 'figure':
      return (
        <div className="space-y-2 rounded-md border border-border/70 bg-background/60 px-3 py-2">
          <p className="text-xs text-muted-foreground">Read from the page image</p>
          {section.description ? <p>{section.description}</p> : null}
          {section.markdown ? <MarkdownContent content={section.markdown} variant="document" keepLineBreaks /> : null}
        </div>
      )
    case 'picture': {
      const image = resolveSectionPicture(section, images)
      return image ? <PictureSection image={image} onOpen={() => onOpenPicture(image.id)} /> : null
    }
  }
}

/**
 * The document as the agent reads it, one block per page: extracted text as written, authored
 * markdown as markdown, tables and figures read from a page image with a note saying so, and the
 * document's pictures where they sit. `fallback` is shown when the reading cannot be loaded.
 */
export function DocumentAsReadView({
  documentId,
  images,
  fallback,
}: {
  documentId: string
  images: readonly DocumentImage[]
  fallback: ReactNode
}) {
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' })
  const [viewing, setViewing] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    documentsApi.getDocumentReading(documentId, controller.signal).then(
      (reading) => { if (!controller.signal.aborted) setLoaded({ status: 'ready', reading }) },
      () => { if (!controller.signal.aborted) setLoaded({ status: 'failed' }) },
    )
    return () => controller.abort()
  }, [documentId])

  if (loaded.status === 'loading') {
    return (
      <div className="flex min-h-[40vh] items-center justify-center" role="status" aria-label="Loading the reading">
        <Spinner className="size-6" />
      </div>
    )
  }
  if (loaded.status === 'failed') return <>{fallback}</>

  const { pages } = loaded.reading
  const pictures = toViewerPictures(images)
  const viewingIndex = pictures.findIndex((picture) => picture.key === viewing)

  if (pages.every((page) => page.sections.length === 0)) {
    return <p className="text-muted-foreground">This document has no content.</p>
  }

  return (
    <div className="space-y-6">
      {pages.map((page, pageIndex) => (
        <section
          key={page.pageNumber ?? `unpaged-${pageIndex}`}
          aria-label={page.pageNumber === null ? 'Document' : pageLabel(page.pageNumber)}
          className="space-y-3"
        >
          {page.pageNumber === null ? null : (
            <h3 className="flex items-center gap-3 font-sans text-xs font-medium text-muted-foreground after:h-px after:flex-1 after:bg-border">
              {pageLabel(page.pageNumber)}
            </h3>
          )}
          {page.sections.map((section, index) => (
            <SectionView key={index} section={section} images={images} onOpenPicture={setViewing} />
          ))}
        </section>
      ))}
      {viewingIndex >= 0 ? (
        <DocumentPictureViewer
          pictures={pictures}
          index={viewingIndex}
          onIndexChange={(next) => setViewing(pictures[next]?.key ?? null)}
          onClose={() => setViewing(null)}
        />
      ) : null}
    </div>
  )
}
