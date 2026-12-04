'use client'

import { useState } from 'react'
import { Download } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { documentsApi } from '@/lib/api-documents'
import type { DocumentOriginal } from '@/lib/document-view-contract'

/**
 * Saves a document's stored original. The route needs the workspace header a plain link cannot
 * send, so the file is fetched and saved from a blob under its own filename.
 */
export function DocumentDownloadButton({ documentId, original }: { documentId: string; original: DocumentOriginal }) {
  const [downloading, setDownloading] = useState(false)
  const [failed, setFailed] = useState(false)

  const download = async () => {
    setDownloading(true)
    setFailed(false)
    try {
      const url = URL.createObjectURL(await documentsApi.getDocumentOriginal(documentId))
      const link = document.createElement('a')
      link.href = url
      link.download = original.filename
      document.body.appendChild(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
    } catch {
      setFailed(true)
    } finally {
      setDownloading(false)
    }
  }

  return (
    <>
      <Button type="button" variant="outline" onClick={() => { void download() }} loading={downloading} icon={<Download />}>
        Download
      </Button>
      {failed ? <span role="alert" className="text-sm text-destructive">The file could not be downloaded.</span> : null}
    </>
  )
}
