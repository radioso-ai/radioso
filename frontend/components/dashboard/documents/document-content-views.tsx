'use client'

import { useState } from 'react'

import { DocumentAsReadView } from '@/components/dashboard/documents/document-as-read-view'
import { DocumentImagesList } from '@/components/dashboard/documents/document-images-list'
import { DocumentOriginalView } from '@/components/dashboard/documents/document-original-view'
import { MarkdownContent } from '@/components/markdown/markdown-content'
import { SegmentedControl } from '@/components/ui/segmented-control'
import type { DocumentImage, DocumentOriginal } from '@/lib/document-view-contract'
import { defaultViewMode, hasOriginalView, type DocumentViewMode } from '@/lib/document-views'

const VIEW_OPTIONS = [
  { value: 'original', label: 'Original' },
  { value: 'as-read', label: 'As read' },
] as const

/** What shows when the reading cannot be loaded: the stored text, as plain text for a PDF and as markdown otherwise. */
function StoredContent({ content, plain }: { content: string; plain: boolean }) {
  if (content.trim().length === 0) return <p className="text-muted-foreground">This document has no content.</p>
  return plain ? <p className="whitespace-pre-wrap">{content}</p> : <MarkdownContent content={content} variant="document" />
}

/**
 * A document's pictures and its content in the two ways to read it. A PDF opens on its original and
 * can switch to what the agent reads; every other document is shown as read only. A view loads when
 * first opened and stays loaded.
 */
export function DocumentContentViews({
  documentId,
  original,
  images,
  content,
}: {
  documentId: string
  original: DocumentOriginal | null | undefined
  images: DocumentImage[] | undefined
  content: string
}) {
  const canShowOriginal = hasOriginalView(original)
  const [mode, setMode] = useState<DocumentViewMode>(defaultViewMode(original))
  const [asReadOpened, setAsReadOpened] = useState(!canShowOriginal)
  const showingOriginal = canShowOriginal && mode === 'original'

  const changeMode = (next: DocumentViewMode) => {
    setMode(next)
    if (next === 'as-read') setAsReadOpened(true)
  }

  return (
    <>
      {images ? <DocumentImagesList images={images} /> : null}
      {canShowOriginal ? (
        <div className="mb-3">
          <SegmentedControl value={mode} onValueChange={changeMode} options={VIEW_OPTIONS} aria-label="Document view" />
        </div>
      ) : null}
      {canShowOriginal ? (
        <div hidden={!showingOriginal}>
          <DocumentOriginalView documentId={documentId} />
        </div>
      ) : null}
      {asReadOpened ? (
        <div
          hidden={showingOriginal}
          id="document-content"
          className="min-h-[65vh] rounded-md bg-muted/30 px-4 py-3 text-sm leading-7 text-foreground [overflow-wrap:anywhere]"
        >
          <DocumentAsReadView
            documentId={documentId}
            images={images ?? []}
            fallback={<StoredContent content={content} plain={canShowOriginal} />}
          />
        </div>
      ) : null}
    </>
  )
}
