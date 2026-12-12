'use client'

import type { ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import type { AnswerStatus } from '@/lib/answer-coverage'
import type { AudiencePulseQuestionAnchor } from '@/lib/api-audience-pulse'
import { answerStatusLegendLabel } from '@/lib/audience-pulse-figures'
import { cn } from '@/lib/utils'
import { questionLabel } from '@/lib/visitor-image-input'

import { NO_ANSWER_FILL } from './answer-split-bar'
import { formatDay } from './pulse-dates'
import { useTopicQuestions } from './use-topic-questions'

const STATUS_DOT: Record<AnswerStatus, string> = {
  answered: 'bg-chart-1',
  unanswered: NO_ANSWER_FILL,
  partial: 'bg-muted-foreground/60',
  unclear: 'bg-muted-foreground/60',
  out_of_scope: 'bg-muted-foreground/35',
  not_assessed: 'bg-muted-foreground/15',
}

export function AnswerStatusLabel({ status, contentGapEligible }: { status: AnswerStatus; contentGapEligible?: boolean }) {
  return (
    <>
      <span className={cn('size-2 rounded-full', STATUS_DOT[status])} aria-hidden />
      {answerStatusLegendLabel(status, contentGapEligible)}
    </>
  )
}

/** A question, or a routine run, as a line that opens its conversation in place. A question is quoted. */
export function QuestionButton({
  label,
  details,
  onOpen,
  quoted = true,
}: {
  label: string
  details: ReactNode
  onOpen: () => void
  quoted?: boolean
}) {
  return (
    <li>
      {/* The details sit inside the button so they are part of the question's accessible name. */}
      <button
        type="button"
        onClick={onOpen}
        className="group flex w-full flex-col gap-0.5 rounded-md px-2 py-1.5 text-left hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="text-sm text-foreground underline-offset-2 group-hover:underline">{quoted ? `“${label}”` : label}</span>
        {details ? <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">{details}</span> : null}
      </button>
    </li>
  )
}

/** Every question in a topic, the newest first, a page at a time. */
export function TopicQuestionList({
  topicId,
  reportGeneratedAt,
  onOpenConversation,
}: {
  topicId: string
  /** The shown report's `generatedAt`: the list is that report's, never one saved since. */
  reportGeneratedAt: string
  onOpenConversation: (question: AudiencePulseQuestionAnchor) => void
}) {
  const list = useTopicQuestions(topicId, reportGeneratedAt)
  return (
    <div className="space-y-1">
      {list.questions.length > 0 ? (
        <ul className="-mx-2 space-y-0.5">
          {list.questions.map((question) => (
            <QuestionButton
              key={question.messageId}
              label={questionLabel(question)}
              onOpen={() => onOpenConversation(question)}
              details={(
                <>
                  {formatDay(question.askedAt)} ·
                  <AnswerStatusLabel status={question.answerStatus} contentGapEligible={question.contentGapEligible} />
                </>
              )}
            />
          ))}
        </ul>
      ) : null}
      {list.status === 'loading' ? (
        <div role="status" className="flex items-center gap-2 py-1 text-xs text-muted-foreground">
          <Spinner className="h-3.5 w-3.5" aria-hidden />
          Loading questions
        </div>
      ) : null}
      {list.status === 'refresh-required' ? (
        <p className="text-xs text-muted-foreground">Refresh the report to list every question.</p>
      ) : null}
      {list.status === 'report-changed' ? (
        <p className="text-xs text-muted-foreground">This report has changed. Reload the page to see the new one.</p>
      ) : null}
      {list.status === 'forbidden' ? (
        <p className="text-xs text-muted-foreground">You don’t have access to these conversations.</p>
      ) : null}
      {list.status === 'failed' ? (
        <p className="text-xs text-destructive">
          {list.error}{' '}
          <Button type="button" variant="link" className="h-auto p-0 text-xs" onClick={list.loadMore}>Try again</Button>
        </p>
      ) : null}
      {list.status === 'ready' && list.hasMore ? (
        <Button type="button" variant="link" className="h-auto px-0 text-xs text-foreground" onClick={list.loadMore}>
          Show more
        </Button>
      ) : null}
      {list.status === 'ready' && !list.hasMore && list.questions.length === 0 ? (
        <p className="text-xs text-muted-foreground">No questions to show.</p>
      ) : null}
    </div>
  )
}
