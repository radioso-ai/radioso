'use client'

import { Button } from '@/components/ui/button'
import { isQuestionAnswered, questionCardAnswer } from '@/lib/onboarding/card-answers'
import { CardReceipt } from './card-receipt'
import type { OnboardingCardProps } from './registry'

interface QuestionCardData {
  slot?: string
  status: string
  chips: Array<{ index: number; text: string }>
}

const readQuestionData = (data: Record<string, unknown>): QuestionCardData | null => {
  if (typeof data.status !== 'string' || !Array.isArray(data.chips)) return null
  const chips = data.chips.filter((chip): chip is { index: number; text: string } => (
    Boolean(chip) && typeof chip === 'object' && typeof (chip as { index?: unknown }).index === 'number' && typeof (chip as { text?: unknown }).text === 'string'
  ))
  return { slot: typeof data.slot === 'string' ? data.slot : undefined, status: data.status, chips }
}

/**
 * One interview question: Ray's guesses from the first read as chips, and a skip. Ray's line above
 * the card asks the question; words the operator types go through the composer instead.
 */
export function QuestionCard({ card, receipt, answerable, copy, brief, onAnswer }: OnboardingCardProps) {
  const data = readQuestionData(card.data)
  if (receipt) return <CardReceipt text={receipt.content} copy={copy} />
  if (!data) return null
  // Answered in words through the composer, or by a skip: the operator's own message is the answer, and no control is left.
  if (isQuestionAnswered(data, brief)) return null

  return (
    <div className="space-y-2">
      {data.chips.length > 0 ? (
        <div className="flex flex-col items-start gap-2">
          {data.chips.map((chip) => (
            <Button
              key={chip.index}
              type="button"
              variant="outline"
              className="h-auto min-h-9 max-w-full justify-start whitespace-normal py-2 text-left"
              disabled={!answerable}
              onClick={() => onAnswer(questionCardAnswer({ kind: 'chip', index: chip.index, text: chip.text }, copy))}
            >
              {chip.text}
            </Button>
          ))}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
        <span>{copy.typeYourAnswer}</span>
        <Button type="button" variant="link" size="sm" className="h-auto px-0 text-xs" disabled={!answerable} onClick={() => onAnswer(questionCardAnswer({ kind: 'skip' }, copy))}>
          {copy.skip}
        </Button>
      </div>
    </div>
  )
}
