'use client'

import { useState } from 'react'

import { DocumentPictureViewer } from '@/components/dashboard/documents/document-picture-viewer'
import type { DocumentImage } from '@/lib/document-view-contract'
import { pageLabel, toViewerPictures } from '@/lib/document-views'

const ROLE_LABEL: Record<DocumentImage['role'], string> = {
  primary: 'Main picture',
  inline: 'Picture',
}

/** A main picture many documents share is the site's, not this document's: answers never show it as its own. */
const imageLabel = (image: DocumentImage): string => {
  if (image.siteWide) return 'Site-wide, not shown'
  if (image.pageNumber) return pageLabel(image.pageNumber)
  return ROLE_LABEL[image.role]
}

const WAITING_LABEL: Record<Exclude<DocumentImage['status'], 'stored'>, string> = {
  pending: 'Not fetched yet',
  skipped: 'Not kept',
  over_limit: 'Over the picture limit',
}

/**
 * The pictures captured from a document's content, the ones an agent with reply cards on can show
 * beside an answer, as one strip. A stored picture opens full size, with the others a step away; one
 * that is waiting, was not kept, or is past the document's limit says so.
 */
export function DocumentImagesList({ images }: { images: DocumentImage[] }) {
  const [viewing, setViewing] = useState<string | null>(null)
  if (images.length === 0) return null

  const pictures = toViewerPictures(images)
  const viewingIndex = pictures.findIndex((picture) => picture.key === viewing)

  return (
    <section aria-labelledby="document-images-heading" className="mb-4">
      <h2 id="document-images-heading" className="mb-2 text-sm font-medium text-foreground">
        Pictures ({images.length})
      </h2>
      <ul className="flex gap-2 overflow-x-auto pb-1">
        {images.map((image) => {
          const label = imageLabel(image)
          return (
            <li key={image.id} className="w-24 shrink-0">
              {image.status === 'stored' && image.src ? (
                <button
                  type="button"
                  onClick={() => setViewing(image.id)}
                  aria-label={`Open ${image.alt || image.caption || label} full size`}
                  className="block cursor-zoom-in rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- a stored copy served by the backend's image route */}
                  <img
                    src={image.src}
                    alt=""
                    loading="lazy"
                    className="h-16 w-24 rounded-md border border-border object-cover"
                  />
                </button>
              ) : (
                <div className="flex h-16 w-24 items-center justify-center rounded-md border border-dashed border-border px-1 text-center text-xs text-muted-foreground">
                  {WAITING_LABEL[image.status === 'stored' ? 'pending' : image.status]}
                </div>
              )}
              <p className="mt-1 truncate text-xs text-muted-foreground" title={image.caption ?? image.alt}>
                {label}
              </p>
            </li>
          )
        })}
      </ul>
      {viewingIndex >= 0 ? (
        <DocumentPictureViewer
          pictures={pictures}
          index={viewingIndex}
          onIndexChange={(next) => setViewing(pictures[next]?.key ?? null)}
          onClose={() => setViewing(null)}
        />
      ) : null}
    </section>
  )
}
