'use client'

import { useState } from 'react'
import { Bot } from 'lucide-react'

import { AssistantMarkdownContent } from '@/components/dashboard/chat-markdown'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { assistantNameOf } from '@/lib/api-onboarding'
import { firstAnswerCardAnswer, pagePath } from '@/lib/onboarding/card-answers'
import type { OnboardingCopy } from '@/lib/onboarding/copy'
import { CardReceipt } from './card-receipt'
import type { OnboardingCardProps } from './registry'

interface CitedSource {
  title: string
  url: string | null
  page: number | null
  readPosition: { position: number; of: number } | null
}

/** Why the draft answered as it did, as the backend's closed set names it; `answered` needs no line. */
type AnswerWhy = 'answered' | keyof OnboardingCopy['answerWhy']

interface FirstAnswerData {
  question: string
  why: AnswerWhy | null
  answer: string | null
  cited: CitedSource[]
  readSoFar: { pages: number; files: number }
  stillReading: boolean
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

const readCited = (value: unknown): CitedSource | null => {
  if (!isRecord(value) || typeof value.title !== 'string') return null
  const position = isRecord(value.readPosition) && typeof value.readPosition.position === 'number' && typeof value.readPosition.of === 'number'
    ? { position: value.readPosition.position, of: value.readPosition.of }
    : null
  return {
    title: value.title,
    url: typeof value.url === 'string' ? value.url : null,
    page: typeof value.page === 'number' ? value.page : null,
    readPosition: position,
  }
}

const readWhy = (value: unknown, copy: OnboardingCopy): AnswerWhy | null =>
  value === 'answered' || (typeof value === 'string' && Object.hasOwn(copy.answerWhy, value)) ? (value as AnswerWhy) : null

const readFirstAnswerData = (data: Record<string, unknown>, copy: OnboardingCopy): FirstAnswerData | null => {
  if (typeof data.question !== 'string' || !isRecord(data.readSoFar)) return null
  const { pages, files } = data.readSoFar
  return {
    question: data.question,
    why: readWhy(data.why, copy),
    answer: typeof data.answer === 'string' ? data.answer : null,
    cited: (Array.isArray(data.cited) ? data.cited : []).map(readCited).filter((source): source is CitedSource => source !== null),
    readSoFar: { pages: typeof pages === 'number' ? pages : 0, files: typeof files === 'number' ? files : 0 },
    stillReading: data.stillReading === true,
  }
}

function CitedSourceNote({ source, rankedUrls, copy }: { source: CitedSource; rankedUrls: ReadonlySet<string>; copy: OnboardingCopy }) {
  return (
    <li className="space-y-0.5">
      {source.url ? (
        <a href={source.url} target="_blank" rel="noreferrer" className="break-all font-mono text-foreground underline-offset-4 hover:underline">{pagePath(source.url)}</a>
      ) : (
        <span className="text-foreground">{source.page ? `${source.title} · ${copy.page(source.page)}` : source.title}</span>
      )}
      {source.readPosition ? <span className="block">{copy.readPosition(source.readPosition.position, source.readPosition.of)}</span> : null}
      {source.url && rankedUrls.has(source.url) ? <span className="block">{copy.readEarly}</span> : null}
      {!source.url ? <span className="block">{copy.readInFull}</span> : null}
    </li>
  )
}

/**
 * The draft's first real answer to the operator's question, run through Test Chat before the
 * operator explained anything: the visitor's question, the answer as the assistant gave it, what
 * it cited and how much was read, and the operator's verdict.
 */
export function FirstAnswerCard({ card, receipt, answerable, copy, brief, onAnswer }: OnboardingCardProps) {
  const [correcting, setCorrecting] = useState(false)
  const [correction, setCorrection] = useState('')
  const data = readFirstAnswerData(card.data, copy)
  if (!data) return receipt ? <CardReceipt text={receipt.content} copy={copy} /> : null

  const name = assistantNameOf(brief)
  // A card stored before turns reported why reads by what it cited.
  const why = data.why ?? (data.cited.length > 0 ? 'answered' : 'answered_without_sources')
  const rankedUrls = new Set(brief.sources.flatMap((source) => source.website?.rankedUrls ?? []))
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{copy.aVisitorAsks} {data.question}</p>
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_11rem]">
        <div className="flex min-w-0 gap-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary font-medium text-primary-foreground" aria-hidden>
            {name ? name.slice(0, 1).toUpperCase() : <Bot className="size-4" />}
          </span>
          <div className="min-w-0 flex-1 space-y-3">
            <p className="text-sm"><span className="font-medium">{name ?? copy.yourNewAssistant}</span> · {copy.aiAssistant}</p>
            <div className="font-display text-[17px] leading-7 [&>*+*]:mt-3">
              {data.answer ? <AssistantMarkdownContent content={data.answer} /> : <p className="text-muted-foreground">{copy.answerUnavailable}</p>}
            </div>
            {receipt ? <CardReceipt text={receipt.content} copy={copy} /> : correcting ? (
              <form
                className="space-y-2"
                onSubmit={(event) => {
                  event.preventDefault()
                  if (correction.trim()) onAnswer(firstAnswerCardAnswer({ verdict: 'not_quite', correction }, copy))
                }}
              >
                <Textarea value={correction} onChange={(event) => setCorrection(event.target.value)} placeholder={copy.correctionPlaceholder} aria-label={copy.correctionPlaceholder} maxLength={1000} className="min-h-20" />
                <div className="flex gap-2">
                  <Button type="submit" disabled={!answerable || !correction.trim()}>{copy.save}</Button>
                  <Button type="button" variant="ghost" onClick={() => setCorrecting(false)}>{copy.cancel}</Button>
                </div>
              </form>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button type="button" disabled={!answerable} onClick={() => onAnswer(firstAnswerCardAnswer({ verdict: 'right' }, copy))}>{copy.thatsRight}</Button>
                <Button type="button" variant="outline" disabled={!answerable} onClick={() => setCorrecting(true)}>{copy.notQuite}</Button>
              </div>
            )}
          </div>
        </div>
        <aside className="space-y-3 text-xs leading-5 text-muted-foreground sm:pt-7">
          {data.cited.length > 0 ? (
            <ul className="space-y-2">{data.cited.map((source, index) => <CitedSourceNote key={`${source.url ?? source.title}-${index}`} source={source} rankedUrls={rankedUrls} copy={copy} />)}</ul>
          ) : null}
          {why !== 'answered' ? <p data-answer-why={why}>{copy.answerWhy[why]}</p> : null}
          <p>{copy.writtenBefore}</p>
          <p>{copy.readSoFar(data.readSoFar.pages, data.readSoFar.files)}</p>
          {data.stillReading ? <p>{copy.stillReading}</p> : null}
        </aside>
      </div>
    </div>
  )
}
