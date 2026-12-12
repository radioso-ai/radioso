'use client'

import { useState } from 'react'
import { X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { formatCount } from '@/lib/audience-pulse-figures'
import { stoppedRunLabel, type RoutineRow, type RoutineStepRow } from '@/lib/audience-pulse-routines'
import { cn } from '@/lib/utils'

import { formatDay } from './pulse-dates'
import { QuestionButton } from './topic-question-list'
import { useRoutineStoppedRuns } from './use-routine-stopped-runs'

/** Where a routine's stopped runs open: the report they are read from and the conversation drawer. */
export interface RoutineDrillDown {
  /** The shown report's `generatedAt`: the runs are read from its period, never one saved since. */
  reportGeneratedAt: string
  onOpenRun: (conversationId: string) => void
}

/** "Completed 31 (2 handed off) · Dropped 9 · Stuck 2". */
function Outcomes({ row }: { row: RoutineRow }) {
  return (
    <p className="text-sm text-foreground">
      {row.outcomes.map((part, index) => (
        <span key={part.key}>
          {index > 0 ? <span className="text-muted-foreground"> · </span> : null}
          {part.label} <span className="tabular-nums">{formatCount(part.count)}</span>
          {part.key === 'completed' && row.handedOff > 0 ? (
            <span className="text-muted-foreground"> ({formatCount(row.handedOff)} handed off)</span>
          ) : null}
        </span>
      ))}
    </p>
  )
}

function StepList({
  steps,
  selectedStepId,
  onSelectStep,
}: {
  steps: readonly RoutineStepRow[]
  selectedStepId: string | null
  /** Absent where the stopped runs cannot be listed. */
  onSelectStep?: (stepId: string) => void
}) {
  if (steps.length === 0) return null
  return (
    <ol className="space-y-1" aria-label="Steps">
      {steps.map((step) => (
        <li key={step.stepId} className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
          <span className="min-w-0 text-foreground">
            {step.label}
            {step.former ? <span className="text-xs text-muted-foreground"> · no longer in the routine</span> : null}
          </span>
          <span className="inline-flex items-baseline gap-2 text-xs tabular-nums text-muted-foreground">
            {formatCount(step.reachedCount)} reached ({step.reachedPercent}%)
            {step.stoppedCount > 0 ? (
              onSelectStep ? (
                <button
                  type="button"
                  aria-pressed={selectedStepId === step.stepId}
                  onClick={() => onSelectStep(step.stepId)}
                  className={cn(
                    'rounded-sm underline decoration-muted-foreground/50 underline-offset-4 hover:text-foreground',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    selectedStepId === step.stepId && 'font-medium text-foreground',
                  )}
                >
                  {formatCount(step.stoppedCount)} stopped here
                </button>
              ) : <span>{formatCount(step.stoppedCount)} stopped here</span>
            ) : null}
          </span>
        </li>
      ))}
    </ol>
  )
}

/** A routine's dropped and stuck runs, the latest to end first, a page at a time. */
function StoppedRunList({
  routineId,
  stepId,
  steps,
  drillDown,
}: {
  routineId: string
  stepId: string | null
  steps: readonly RoutineStepRow[]
  drillDown: RoutineDrillDown
}) {
  const list = useRoutineStoppedRuns(routineId, drillDown.reportGeneratedAt, stepId)
  return (
    <div className="space-y-1">
      {list.runs.length > 0 ? (
        <ul className="-mx-2 space-y-0.5">
          {list.runs.map((run, index) => (
            <QuestionButton
              // Pages only append, and one conversation can end two runs at the same moment.
              key={`${index}-${run.conversationId}`}
              label={stoppedRunLabel(run, steps, stepId)}
              quoted={false}
              onOpen={() => drillDown.onOpenRun(run.conversationId)}
              details={formatDay(run.endedAt)}
            />
          ))}
        </ul>
      ) : null}
      {list.status === 'loading' ? (
        <div role="status" className="flex items-center gap-2 py-1 text-xs text-muted-foreground">
          <Spinner className="h-3.5 w-3.5" aria-hidden />
          Loading runs
        </div>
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
      {list.status === 'ready' && !list.hasMore && list.runs.length === 0 ? (
        <p className="text-xs text-muted-foreground">No runs to show.</p>
      ) : null}
    </div>
  )
}

/** An opened routine: how its runs ended, its steps, and, signed in, the runs that dropped or got stuck. */
export function RoutineDetail({
  id,
  row,
  drillDown,
}: {
  id: string
  row: RoutineRow
  /** Absent on a shared report, which lists no conversation. */
  drillDown?: RoutineDrillDown
}) {
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null)
  const selectedStep = row.steps.find((step) => step.stepId === selectedStepId) ?? null
  const listsRuns = drillDown !== undefined && row.stoppedCount > 0
  return (
    <div id={id} className={cn('grid gap-6 px-4 pb-5 pt-1 md:pl-10', listsRuns && 'md:grid-cols-2')}>
      <div className="space-y-3">
        <div className="space-y-1">
          {row.outcomes.length > 0 ? <Outcomes row={row} /> : null}
          {row.noAnswerStarts > 0 ? (
            <p className="text-xs text-muted-foreground">Started after a no-answer {formatCount(row.noAnswerStarts)}×</p>
          ) : null}
          {!row.inCurrentVersion ? (
            <p className="text-xs text-muted-foreground">Not in the published agent; its steps are from the version its runs used.</p>
          ) : null}
        </div>
        <StepList
          steps={row.steps}
          selectedStepId={selectedStepId}
          onSelectStep={listsRuns ? (stepId) => setSelectedStepId((current) => (current === stepId ? null : stepId)) : undefined}
        />
        {row.stoppedAtUnlistedSteps > 0 ? (
          <p className="text-xs text-muted-foreground">{formatCount(row.stoppedAtUnlistedSteps)} stopped at steps not listed</p>
        ) : null}
      </div>
      {listsRuns ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-xs text-muted-foreground">
              {selectedStep ? `Stopped at ${selectedStep.label}` : `Dropped or stuck · ${formatCount(row.stoppedCount)}`}
            </p>
            {selectedStep ? (
              <Button
                type="button"
                variant="link"
                className="h-auto gap-1 p-0 text-xs text-foreground"
                onClick={() => setSelectedStepId(null)}
              >
                <X className="size-3" aria-hidden />
                All steps
              </Button>
            ) : null}
          </div>
          <StoppedRunList
            key={selectedStepId ?? 'all'}
            routineId={row.routineId}
            stepId={selectedStepId}
            steps={row.steps}
            drillDown={drillDown}
          />
        </div>
      ) : null}
    </div>
  )
}
