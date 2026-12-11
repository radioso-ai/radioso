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

const figure = (part: AnswerSplitPart, assessed: number) =>
  `${formatCount(part.count)} · ${percentOf(part.count, assessed)}%`

function SplitBar({ parts, assessed }: { parts: readonly AnswerSplitPart[]; assessed: number }) {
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
          <TooltipContent>{part.label} · {figure(part, assessed)}</TooltipContent>
        </Tooltip>
      ))}
    </div>
  )
}

/**
 * Assessed questions by how they were answered: one thin bar and its legend. Every share is over
 * `assessed`; a part with no questions is left out of both. `extras` adds a note beside a legend line.
 */
export function AnswerBreakdown({
  parts,
  assessed,
  extras,
}: {
  parts: readonly AnswerSplitPart[]
  assessed: number
  extras?: Partial<Record<AnswerSplitKey, ReactNode>>
}) {
  const shown = parts.filter((part) => part.count > 0)
  return (
    <div className="space-y-2.5">
      <SplitBar parts={shown} assessed={assessed} />
      <ul className="grid gap-1 text-sm text-foreground">
        {shown.map((part) => (
          <li key={part.key} className="flex items-center gap-2">
            <span className={cn('inline-block size-2.5 shrink-0 rounded-[2px]', SPLIT_FILL[part.key])} aria-hidden />
            {part.label}
            <span className="tabular-nums text-muted-foreground">{figure(part, assessed)}</span>
            {extras?.[part.key]}
          </li>
        ))}
      </ul>
    </div>
  )
}
