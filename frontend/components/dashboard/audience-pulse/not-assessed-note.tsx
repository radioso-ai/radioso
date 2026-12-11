'use client'

import { Info } from 'lucide-react'

import { formatCount } from '@/lib/audience-pulse-figures'
import { cn } from '@/lib/utils'

import { PulsePopover } from './pulse-popover'

const EXCLUDED_KINDS = [
  'Greetings, thanks and small talk',
  'Replies given without searching your content, for example from the agent’s instructions',
  'Questions handed off to a person',
  'Checks still pending',
]

/**
 * "{n} of {N} questions not assessed" with the popover saying what that means. The window and each
 * topic carry the same line, so every rate on the page reads against the same explanation.
 */
export function NotAssessedNote({
  notAssessedCount,
  questionCount,
  className,
}: {
  notAssessedCount: number
  questionCount: number
  className?: string
}) {
  return (
    <div
      className={cn('flex items-center gap-1 border-t border-border pt-2.5 text-sm text-muted-foreground', className)}
      data-testid="audience-pulse-not-assessed"
    >
      <span className="tabular-nums">
        {formatCount(notAssessedCount)} of {formatCount(questionCount)} questions not assessed
      </span>
      <PulsePopover
        title="Not assessed"
        trigger={(
          <button
            type="button"
            aria-label="What not assessed means"
            className="inline-grid size-6 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-muted data-[state=open]:text-foreground"
          >
            <Info className="size-3.5" aria-hidden />
          </button>
        )}
      >
        <p className="mb-2">No answer check ran on these questions. They are left out of the answered rate.</p>
        <ul className="mb-3 list-disc space-y-0.5 pl-5">
          {EXCLUDED_KINDS.map((kind) => <li key={kind}>{kind}</li>)}
        </ul>
        <p className="border-t border-border pt-2 text-muted-foreground">
          A reply to a routine step, such as a name or an email, is not counted as a question.
        </p>
      </PulsePopover>
    </div>
  )
}
