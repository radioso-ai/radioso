'use client'

import type { ReactNode } from 'react'

import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { formatCount, percentOf, type AnswerSplitKey, type AnswerSplitPart } from '@/lib/audience-pulse-figures'
import { cn } from '@/lib/utils'

/** No answer in your content is the one figure the page asks the operator to act on, so it alone is warm. */
export const NO_ANSWER_FILL = 'bg-orange-500'

const SPLIT_FILL: Record<AnswerSplitKey, string> = {
  answered: 'bg-chart-1',
  noAnswer: NO_ANSWER_FILL,
  partly: 'bg-muted-foreground/60',
  outside: 'bg-muted-foreground/35',
}

const figure = (part: AnswerSplitPart, assessed: number, showShares: boolean) =>
  showShares ? `${formatCount(part.count)} · ${percentOf(part.count, assessed)}%` : formatCount(part.count)

function SplitBar({ parts, assessed, showShares }: { parts: readonly AnswerSplitPart[]; assessed: number; showShares: boolean }) {
  return (
    <div
      role="img"
      aria-label={`Assessed questions: ${parts.map((part) => `${part.label} ${formatCount(part.count)}`).join(', ')}`}
      className="flex h-1.5 w-full gap-px overflow-hidden rounded-full bg-muted"
    >
      {parts.map((part) => (
        <Tooltip key={part.key}>
          <TooltipTrigger asChild>
            <span className={cn('h-full', SPLIT_FILL[part.key])} style={{ flex: `${part.count} 1 0` }} />
          </TooltipTrigger>
          <TooltipContent>{part.label} · {figure(part, assessed, showShares)}</TooltipContent>
        </Tooltip>
      ))}
    </div>
  )
}

/**
 * Assessed questions by how they were answered: one thin bar and its legend. Every share is over
 * `assessed`; a part with no questions is left out of the bar, and out of the legend unless it has an
 * `extras` note, which adds a change beside its line: a drop to zero stays visible.
 */
export function AnswerBreakdown({
  parts,
  assessed,
  showShares = true,
  extras,
}: {
  parts: readonly AnswerSplitPart[]
  assessed: number
  /** False where the sample is too small for a percentage: the legend then prints counts only. */
  showShares?: boolean
  extras?: Partial<Record<AnswerSplitKey, ReactNode>>
}) {
  const inBar = parts.filter((part) => part.count > 0)
  const listed = parts.filter((part) => part.count > 0 || extras?.[part.key] !== undefined)
  return (
    <div className="space-y-2.5">
      <SplitBar parts={inBar} assessed={assessed} showShares={showShares} />
      <ul className="grid gap-1 text-sm text-foreground">
        {listed.map((part) => (
          <li key={part.key} className="flex items-center gap-2">
            <span className={cn('inline-block size-2.5 shrink-0 rounded-[2px]', SPLIT_FILL[part.key])} aria-hidden />
            {part.label}
            <span className="tabular-nums text-muted-foreground">{figure(part, assessed, showShares)}</span>
            {extras?.[part.key]}
          </li>
        ))}
      </ul>
    </div>
  )
}
