'use client'

import { PictureViewer } from '@/components/chat/picture-viewer'
import { DOCUMENT_VIEWER_LABELS, type DocumentViewerPicture } from '@/lib/document-views'

/** The chat's full-size picture viewer, with the dashboard's wording, for a document's pictures. */
export function DocumentPictureViewer({
  pictures,
  index,
  onIndexChange,
  onClose,
}: {
  pictures: readonly DocumentViewerPicture[]
  index: number
  onIndexChange: (index: number) => void
  onClose: () => void
}) {
  return (
    <PictureViewer
      pictures={pictures}
      index={index}
      onIndexChange={onIndexChange}
      onClose={onClose}
      onCloseAutoFocus={() => {}}
      labels={DOCUMENT_VIEWER_LABELS}
    />
  )
}
