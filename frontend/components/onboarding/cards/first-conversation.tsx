'use client'

import Link from 'next/link'
import { ExternalLink } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { firstConversationCardAnswer } from '@/lib/onboarding/card-answers'
import { readFirstConversation, resultLine, routineLine } from '@/lib/onboarding/first-conversation'
import { CardReceipt } from './card-receipt'
import type { OnboardingCardProps } from './registry'

const DOCS_URL = process.env.NEXT_PUBLIC_DOCS_URL ?? 'https://docs.radioso.ai'
const MAIL_SETUP_URL = `${DOCS_URL}/operators/mail-setup`

const timeOf = (iso: string, language: string | null): string => {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat(language ?? undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}

/**
 * Someone used the chat link: when, where, the routine that ran, and what came of the hand-off,
 * read from the conversation's rows and never from what the visitor wrote. The operator says
 * whose conversation it was; that answer completes setup.
 */
export function FirstConversationCard({ card, receipt, answerable, copy, brief, inboxHref, onAnswer }: OnboardingCardProps) {
  const data = readFirstConversation(card.data)
  if (!data) return receipt ? <CardReceipt text={receipt.content} copy={copy} /> : null

  const result = resultLine(data.result, copy, data.recipient)
  const routine = routineLine(data.routine, copy)
  const answered = receipt !== null || data.answeredBy !== null
  const inbox = data.conversationId ? inboxHref(data.conversationId) : null
  return (
    <div className="space-y-3">
      <div className="space-y-1.5 text-sm">
        <p className="text-muted-foreground">{copy.fcWhen(timeOf(data.startedAt, brief.operatorLanguage), data.channel ? copy.fcChannels[data.channel] : '')}</p>
        {routine ? <p>{routine}</p> : null}
        <p className="font-medium" data-hand-off-result={data.result.kind}>{result.text}</p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
          {result.mailSetupHelp ? (
            <a href={MAIL_SETUP_URL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline underline-offset-4">{copy.fcMailDocs}<ExternalLink className="size-3" aria-hidden /></a>
          ) : null}
          {inbox ? <Link href={inbox} className="underline underline-offset-4">{copy.fcOpenInbox}</Link> : null}
        </div>
      </div>
      {answered ? (
        <CardReceipt text={receipt?.content ?? (data.answeredBy === 'operator' ? copy.fcThatWasMeLabel : copy.fcNoGuestLabel)} copy={copy} />
      ) : (
        <div className="space-y-2">
          <p className="text-sm font-medium">{copy.fcWasThisYou}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={!answerable} onClick={() => onAnswer(firstConversationCardAnswer('operator', copy))}>{copy.fcThatWasMe}</Button>
            <Button type="button" variant="outline" disabled={!answerable} onClick={() => onAnswer(firstConversationCardAnswer('visitor', copy))}>{copy.fcNoGuest}</Button>
          </div>
        </div>
      )}
    </div>
  )
}
