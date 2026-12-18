'use client'

import { type ChangeEvent, type FormEvent, useRef, useState } from 'react'
import { ClipboardPaste, MessageSquareText, Upload } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { documentsApi } from '@/lib/api'
import {
  ACCEPTED_FILE_INPUT,
  isAcceptedFileName,
  sourcesCardAnswer,
  uploadFailureMessage,
  uploadFailureOf,
} from '@/lib/onboarding/card-answers'
import { CardReceipt } from './card-receipt'
import type { OnboardingCardProps } from './registry'

interface SourcesCardData {
  accepts: { website: boolean; pastedTextMaxChars: number; filesPerSource: number }
}

const readSourcesData = (data: Record<string, unknown>): SourcesCardData | null => {
  const accepts = data.accepts
  if (!accepts || typeof accepts !== 'object') return null
  const { website, pastedTextMaxChars, filesPerSource } = accepts as Record<string, unknown>
  if (typeof website !== 'boolean' || typeof pastedTextMaxChars !== 'number' || typeof filesPerSource !== 'number') return null
  return { accepts: { website, pastedTextMaxChars, filesPerSource } }
}

/**
 * The first material: a site, files, pasted text, or the operator's own account. Files upload
 * through the documents import first, and the answer carries their document ids. The ids stay with
 * the card until a receipt shows the answer landed, so a refused answer is sent again as it was
 * rather than uploading the files a second time.
 */
export function SourcesCard({ card, receipt, answerable, copy, onAnswer, onWorkingChange }: OnboardingCardProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const uploadingRef = useRef(false)
  const [url, setUrl] = useState('')
  const [pasting, setPasting] = useState(false)
  const [pastedText, setPastedText] = useState('')
  const [pastedTitle, setPastedTitle] = useState('')
  const [uploading, setUploading] = useState(false)
  const [uploadedIds, setUploadedIds] = useState<string[]>([])
  const [uploadErrors, setUploadErrors] = useState<string[]>([])
  const data = readSourcesData(card.data)
  if (!data) return receipt ? <CardReceipt text={receipt.content} copy={copy} /> : null

  const { filesPerSource, pastedTextMaxChars } = data.accepts
  const sendFiles = (documentIds: string[]) => onAnswer(sourcesCardAnswer({ kind: 'files', documentIds }, copy))
  const uploadFiles = async (files: File[]) => {
    if (files.length === 0 || uploadingRef.current || !answerable) return
    const accepted = files.filter((file) => isAcceptedFileName(file.name))
    const errors = files.filter((file) => !isAcceptedFileName(file.name)).map((file) => uploadFailureMessage('wrong_type', file.name, copy))
    if (uploadedIds.length + accepted.length > filesPerSource) {
      setUploadErrors([copy.tooManyFiles(filesPerSource)])
      return
    }
    uploadingRef.current = true
    setUploading(true)
    onWorkingChange(true)
    const documentIds = [...uploadedIds]
    for (const file of accepted) {
      // One at a time: the import route reserves a document per file and limits uploads a minute.
      const outcome = await documentsApi.importDocument(file).then(
        (created) => ({ documentId: created.documentId }),
        (error: unknown) => ({ error: uploadFailureMessage(uploadFailureOf(error), file.name, copy) }),
      )
      if ('documentId' in outcome) documentIds.push(outcome.documentId)
      else errors.push(outcome.error)
    }
    uploadingRef.current = false
    setUploading(false)
    setUploadedIds(documentIds)
    setUploadErrors(errors)
    onWorkingChange(false)
    if (documentIds.length > uploadedIds.length) sendFiles(documentIds)
  }

  const body = (
    <div className="space-y-3">
      {data.accepts.website ? (
        <form
          className="flex gap-2"
          onSubmit={(event: FormEvent) => {
            event.preventDefault()
            if (url.trim()) onAnswer(sourcesCardAnswer({ kind: 'website', url }, copy))
          }}
        >
          <Input
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder={copy.websitePlaceholder}
            aria-label={copy.websiteLabel}
            inputMode="url"
            autoComplete="url"
            className="min-w-0 flex-1"
          />
          <Button type="submit" disabled={!answerable || !url.trim()}>{copy.readSite}</Button>
        </form>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" disabled={!answerable || uploading} onClick={() => fileInputRef.current?.click()}>
          <Upload className="size-4" aria-hidden />{uploading ? copy.uploading : copy.uploadFiles}
        </Button>
        {uploadedIds.length > 0 && !receipt ? (
          <Button type="button" disabled={!answerable} onClick={() => sendFiles(uploadedIds)}>{copy.sendUploaded(uploadedIds.length)}</Button>
        ) : null}
        <Button type="button" variant="outline" disabled={!answerable} aria-expanded={pasting} onClick={() => setPasting((value) => !value)}>
          <ClipboardPaste className="size-4" aria-hidden />{copy.pasteText}
        </Button>
        <Button type="button" variant="outline" disabled={!answerable} onClick={() => onAnswer(sourcesCardAnswer({ kind: 'tell_myself' }, copy))}>
          <MessageSquareText className="size-4" aria-hidden />{copy.tellMyself}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{copy.acceptedFiles(filesPerSource)}</p>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={ACCEPTED_FILE_INPUT}
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(event: ChangeEvent<HTMLInputElement>) => {
          const files = Array.from(event.target.files ?? [])
          event.target.value = ''
          void uploadFiles(files)
        }}
      />
      {pasting ? (
        <div className="space-y-2">
          <Input value={pastedTitle} onChange={(event) => setPastedTitle(event.target.value)} placeholder={copy.pasteTitlePlaceholder} aria-label={copy.pasteTitlePlaceholder} maxLength={200} />
          <Textarea value={pastedText} onChange={(event) => setPastedText(event.target.value)} placeholder={copy.pastePlaceholder} aria-label={copy.pastePlaceholder} maxLength={pastedTextMaxChars} className="min-h-28" />
          <div className="flex gap-2">
            <Button type="button" disabled={!answerable || !pastedText.trim()} onClick={() => onAnswer(sourcesCardAnswer({ kind: 'text', text: pastedText, title: pastedTitle }, copy))}>{copy.addText}</Button>
            <Button type="button" variant="ghost" onClick={() => setPasting(false)}>{copy.cancel}</Button>
          </div>
        </div>
      ) : null}
      {uploadErrors.length > 0 ? (
        <div className="space-y-1 text-sm text-orange-700 dark:text-orange-400" role="alert">
          {uploadErrors.map((message) => <p key={message}>{message}</p>)}
        </div>
      ) : null}
    </div>
  )

  return receipt ? <CardReceipt text={receipt.content} copy={copy}>{body}</CardReceipt> : body
}
