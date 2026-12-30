'use client'

import { Check, ChevronDown } from 'lucide-react'

import { assistantNameOf, type OnboardingBrief, type SetupOutcome } from '@/lib/api-onboarding'
import type { OnboardingCopy } from '@/lib/onboarding/copy'
import { cn } from '@/lib/utils'

type OutcomeId = SetupOutcome['id']
type Light = SetupOutcome['state']

const OUTCOME_ORDER: readonly OutcomeId[] = ['job_description_signed', 'material_read', 'hand_off_tested', 'live', 'first_conversation']

interface PlanRow {
  id: OutcomeId
  label: string
  state: Light
  detail: string | null
}

/** Reading finished, per source: pages for a site, files read and the ones that failed, the operator's notes. */
const materialDetail = (brief: OnboardingBrief, copy: OnboardingCopy): string | null => {
  const parts: string[] = []
  for (const source of brief.sources) {
    if (source.kind !== 'website') continue
    const ready = source.website?.pagesReady ?? 0
    const known = source.website?.pagesKnown ?? 0
    if (source.state === 'failed') parts.push(copy.outcomeDetails.crawl_failed)
    else if (source.state === 'limited_by_plan') parts.push(`${copy.pagesReadDone(ready)} · ${copy.outcomeDetails.limited_by_plan}`)
    else if (source.state === 'nothing_read') parts.push(copy.outcomeDetails.nothing_readable)
    else if (source.state === 'read') parts.push(copy.pagesReadDone(ready))
    else if (known > 0) parts.push(copy.pagesRead(ready, known))
    else parts.push(copy.outcomeDetails.reading)
  }
  const files = brief.sources.flatMap((source) => (source.kind === 'file' && source.document ? [source.document] : []))
  if (files.length > 0) {
    const ready = files.filter((file) => file.status === 'ready').length
    parts.push(ready === files.length ? copy.filesReadDone(ready) : copy.filesRead(ready, files.length))
    const withoutText = files.filter((file) => file.failure === 'empty_content').length
    const unopened = files.filter((file) => file.failure === 'unreadable' || file.failure === 'too_large').length
    if (withoutText > 0) parts.push(copy.withoutText(withoutText))
    if (unopened > 0) parts.push(copy.couldNotOpen(unopened))
    if (files.some((file) => file.failure === 'usage_limit')) parts.push(copy.outcomeDetails.limited_by_plan)
  }
  if (brief.sources.some((source) => source.kind === 'text')) parts.push(copy.pastedText)
  if (brief.sources.some((source) => source.kind === 'tell_myself')) parts.push(copy.notesFromYou)
  return parts.length > 0 ? parts.join(' · ') : null
}

const planRows = (brief: OnboardingBrief, copy: OnboardingCopy): PlanRow[] => OUTCOME_ORDER.map((id) => {
  const outcome = brief.outcomes.find((candidate) => candidate.id === id)
  const state = outcome?.state ?? 'todo'
  const detail = id === 'material_read' && brief.sources.length > 0
    ? materialDetail(brief, copy)
    : outcome?.detail ? (outcome.detail.kind === 'destination_only' && outcome.detail.to ? copy.destinationOnly[outcome.detail.to] : copy.outcomeDetails[outcome.detail.kind]) : null
  return { id, label: copy.outcomes[id], state, detail }
})

function Lamp({ state }: { state: Light }) {
  return (
    <span
      className={cn(
        'mt-0.5 flex size-[18px] shrink-0 items-center justify-center rounded-full',
        state === 'todo' && 'border-2 border-border',
        state === 'in_progress' && 'border-2 border-amber-600 dark:border-amber-500',
        state === 'done' && 'bg-emerald-600 text-white dark:bg-emerald-500',
      )}
      aria-hidden
    >
      {state === 'in_progress' ? <span className="size-2 rounded-full bg-amber-600 dark:bg-amber-500" /> : null}
      {state === 'done' ? <Check className="size-3" strokeWidth={3} /> : null}
    </span>
  )
}

/**
 * The five setup outcomes as lamps: empty, amber while in progress, green when done, each with
 * the line that says where it stands. Once setup is complete only what is still open stays.
 */
export function PlanColumn({ brief, copy }: { brief: OnboardingBrief; copy: OnboardingCopy }) {
  const rows = planRows(brief, copy).filter((row) => !brief.setupCompleted || row.state !== 'done')
  if (rows.length === 0) return null
  return (
    <section aria-labelledby="onboarding-plan-heading" className="space-y-3">
      <h2 id="onboarding-plan-heading" className="text-sm font-medium">{copy.planHeading}</h2>
      <ol className="space-y-3">
        {rows.map((row) => (
          <li key={row.id} className="flex gap-3" data-outcome={row.id} data-state={row.state}>
            <Lamp state={row.state} />
            <div className="min-w-0">
              <p className="text-sm">{row.label}<span className="sr-only">: {copy.lightStates[row.state]}</span></p>
              {row.detail ? <p className="text-[13px] leading-5 text-muted-foreground">{row.detail}</p> : null}
            </div>
          </li>
        ))}
      </ol>
    </section>
  )
}

/**
 * The plan in one line for the top bar: who is answering once setup is complete; before that, how
 * many outcomes are done, as the toggle that shows the plan on a narrow screen.
 */
export function PlanStatusLine({ brief, copy, expanded, onToggle }: { brief: OnboardingBrief; copy: OnboardingCopy; expanded: boolean; onToggle: () => void }) {
  if (brief.setupCompleted) {
    return (
      <p className="flex items-center gap-2 text-sm" role="status">
        <span className="size-2 rounded-full bg-emerald-600 dark:bg-emerald-500" aria-hidden />
        {copy.answering(assistantNameOf(brief) ?? copy.yourAssistant)}
      </p>
    )
  }
  const done = OUTCOME_ORDER.filter((id) => brief.outcomes.find((outcome) => outcome.id === id)?.state === 'done').length
  return (
    <button
      type="button"
      className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-muted lg:hidden"
      aria-expanded={expanded}
      aria-controls="onboarding-plan-panel"
      aria-label={expanded ? copy.hidePlan : copy.showPlan}
      onClick={onToggle}
    >
      {copy.planProgress(done, OUTCOME_ORDER.length)}
      <ChevronDown className={cn('size-4 transition-transform', expanded && 'rotate-180')} aria-hidden />
    </button>
  )
}
