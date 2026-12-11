'use client'

import { useState, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import type { AudiencePulseQuestionAnchor, AudiencePulseTheme, AudiencePulseThemeEvidence } from '@/lib/api-audience-pulse'
import { formatCount, topicAnswerBreakdown } from '@/lib/audience-pulse-figures'
import { questionLabel } from '@/lib/visitor-image-input'

import { AnswerBreakdown } from './answer-split-bar'
import { NotAssessedNote } from './not-assessed-note'
import { AnswerStatusLabel, QuestionButton, TopicQuestionList } from './topic-question-list'

const EXAMPLE_LIMIT = 5

function Example({
  evidence,
  onOpen,
}: {
  evidence: AudiencePulseThemeEvidence
  onOpen: (question: AudiencePulseQuestionAnchor) => void
}) {
  const repeated = evidence.occurrenceCount > 1
  return (
    <QuestionButton
      label={questionLabel(evidence)}
      onOpen={() => onOpen(evidence)}
      details={repeated || evidence.answerStatus ? (
        <>
          {repeated ? `asked ${formatCount(evidence.occurrenceCount)}×` : null}
          {repeated && evidence.answerStatus ? ' · ' : null}
          {evidence.answerStatus ? <AnswerStatusLabel status={evidence.answerStatus} contentGapEligible={evidence.contentGapEligible} /> : null}
        </>
      ) : null}
    />
  )
}

/** An expanded topic: what it is, how it was answered, a few of its questions, and Draft when it is in the queue. */
export function TopicDetail({
  id,
  theme,
  reportGeneratedAt,
  onOpenConversation,
  draftControl,
}: {
  id: string
  theme: AudiencePulseTheme
  /** The shown report's `generatedAt`, which names the report a topic's full list is read from. */
  reportGeneratedAt: string
  onOpenConversation: (question: AudiencePulseQuestionAnchor) => void
  draftControl: ReactNode
}) {
  const examples = theme.evidence.slice(0, EXAMPLE_LIMIT)
  // The full list belongs to the report it was opened from: a refreshed report starts on its examples.
  const [listedTheme, setListedTheme] = useState<AudiencePulseTheme | null>(null)
  const showingAll = listedTheme === theme
  const breakdown = theme.answers ? topicAnswerBreakdown(theme.answers, theme.grounding.contentGapEligible) : null
  const exampleCount = examples.reduce((sum, evidence) => sum + evidence.occurrenceCount, 0)
  const allLabel = `All ${formatCount(theme.memberCount)} ${theme.memberCount === 1 ? 'question' : 'questions'}`
  return (
    <div id={id} className="grid gap-6 px-4 pb-5 pt-1 md:grid-cols-2 md:pl-10">
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">{theme.description}</p>
        {breakdown ? (
          <div className="space-y-2.5">
            <p className="text-xs tabular-nums text-muted-foreground">
              {formatCount(breakdown.parts.find((part) => part.key === 'answered')?.count ?? 0)} of {formatCount(breakdown.assessedCount)} assessed questions answered
            </p>
            <AnswerBreakdown parts={breakdown.parts} assessed={breakdown.assessedCount} />
            <NotAssessedNote notAssessedCount={breakdown.notAssessedCount} questionCount={breakdown.questionCount} />
          </div>
        ) : null}
      </div>
      <div className="space-y-3">
        {examples.length > 0 || theme.memberCount > exampleCount ? (
          <div>
            <div className="mb-1 flex items-baseline justify-between gap-3">
              <p className="text-xs text-muted-foreground">{showingAll ? allLabel : 'Examples'}</p>
              {theme.memberCount > exampleCount ? (
                <Button
                  type="button"
                  variant="link"
                  className="h-auto p-0 text-xs text-foreground"
                  onClick={() => setListedTheme(showingAll ? null : theme)}
                >
                  {showingAll ? 'Back to examples' : allLabel}
                </Button>
              ) : null}
            </div>
            {showingAll ? (
              <TopicQuestionList topicId={theme.id} reportGeneratedAt={reportGeneratedAt} onOpenConversation={onOpenConversation} />
            ) : (
              <ul className="-mx-2 space-y-0.5">
                {examples.map((evidence) => (
                  <Example key={evidence.reference} evidence={evidence} onOpen={onOpenConversation} />
                ))}
              </ul>
            )}
          </div>
        ) : null}
        {draftControl ? <div>{draftControl}</div> : null}
      </div>
    </div>
  )
}
