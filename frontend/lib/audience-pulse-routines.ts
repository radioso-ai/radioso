import type {
  AudiencePulseRoutine,
  AudiencePulseRoutineCounts,
  AudiencePulseRoutineStoppedRun,
  AudiencePulseRoutinesSection,
} from '@/lib/api-audience-pulse'
import { formatCount, percentOf, rateDelta } from '@/lib/audience-pulse-figures'
import type { StatDelta } from '@/lib/stat-tile'

/**
 * Below this many runs started a routine's completion rate, and its change against the previous
 * period, is noise: the figure shows "X of Y" and no change. Both periods have to clear it.
 */
export const ROUTINE_MIN_SAMPLE = 20

const DAY_MS = 86_400_000

const isAboveRoutineFloor = (started: number): boolean => started >= ROUTINE_MIN_SAMPLE

/** The completion rate's change in points, when both periods started enough runs to carry one. */
const completionChange = (
  current: AudiencePulseRoutineCounts,
  previous: AudiencePulseRoutineCounts | null,
  label: string,
): StatDelta | null => {
  if (!previous || !isAboveRoutineFloor(current.started) || !isAboveRoutineFloor(previous.started)) return null
  return rateDelta(current.completed / current.started, previous.completed / previous.started, label, true)
}

export interface RoutinesTile {
  /** The completion rate above the floor, "31 of 44" below it. */
  value: string
  /** "31 of 44 started" beside a rate; null when the value is already the count. */
  base: string | null
  delta: StatDelta | null
  noAnswerStarts: number
}

/** The routines tile, or null when no routine started in the period or the report predates routines. */
export const routinesTile = (section: AudiencePulseRoutinesSection | null | undefined): RoutinesTile | null => {
  if (!section || section.totals.started === 0) return null
  const { totals, previousPeriod } = section
  const counted = `${formatCount(totals.completed)} of ${formatCount(totals.started)}`
  const aboveFloor = isAboveRoutineFloor(totals.started)
  const previousDays = previousPeriod
    ? Math.round((Date.parse(previousPeriod.period.end) - Date.parse(previousPeriod.period.start)) / DAY_MS)
    : 0
  return {
    value: aboveFloor ? `${percentOf(totals.completed, totals.started)}%` : counted,
    base: aboveFloor ? `${counted} started` : null,
    delta: completionChange(totals, previousPeriod?.totals ?? null, `vs previous ${previousDays} days`),
    noAnswerStarts: totals.startedAfterNoAnswer,
  }
}

/** A routine no version of which could be read, deleted with its agent, say: never named by its id. */
const UNNAMED_ROUTINE = 'Unnamed routine'

type RoutineOutcomeKey = 'completed' | 'dropped' | 'stuck' | 'declined' | 'inProgress'

export interface RoutineOutcomePart {
  key: RoutineOutcomeKey
  label: string
  count: number
}

const OUTCOMES: ReadonlyArray<{ key: RoutineOutcomeKey; label: string }> = [
  { key: 'completed', label: 'Completed' },
  { key: 'dropped', label: 'Dropped' },
  { key: 'stuck', label: 'Stuck' },
  { key: 'declined', label: 'Declined consent' },
  { key: 'inProgress', label: 'In progress' },
]

export interface RoutineStepRow {
  stepId: string
  label: string
  /** A step the routine's current version no longer has. */
  former: boolean
  reachedCount: number
  /** Of the runs started, the share that reached the step. */
  reachedPercent: number
  stoppedCount: number
}

export interface RoutineRow {
  routineId: string
  name: string
  inCurrentVersion: boolean
  started: number
  /** "31 of 44"; a dash when no run started. */
  completed: string
  /** The completion rate above the floor; null below it. */
  completedRate: string | null
  /** The completion rate's change in points; null below the floor or with nothing to compare. */
  change: StatDelta | null
  /** How the runs ended, those no run had left out. */
  outcomes: RoutineOutcomePart[]
  /** The completed runs that ended in a hand-off. */
  handedOff: number
  /** Dropped and stuck runs, the ones the drill-down lists. */
  stoppedCount: number
  /** Of those, the ones that stopped at a step `steps` does not list. */
  stoppedAtUnlistedSteps: number
  noAnswerStarts: number
  /** The label of the step most dropped or stuck runs stopped at; null when none stopped. */
  mostStoppedStep: string | null
  steps: RoutineStepRow[]
}

const routineRow = (routine: AudiencePulseRoutine): RoutineRow => {
  const { counts } = routine
  return {
    routineId: routine.routineId,
    name: routine.name ?? UNNAMED_ROUTINE,
    inCurrentVersion: routine.inCurrentVersion,
    started: counts.started,
    completed: counts.started > 0 ? `${formatCount(counts.completed)} of ${formatCount(counts.started)}` : '—',
    completedRate: isAboveRoutineFloor(counts.started) ? `${percentOf(counts.completed, counts.started)}%` : null,
    change: completionChange(counts, routine.previous, ''),
    outcomes: OUTCOMES.map(({ key, label }) => ({ key, label, count: counts[key] })).filter((part) => part.count > 0),
    handedOff: counts.handedOff,
    stoppedCount: counts.dropped + counts.stuck,
    stoppedAtUnlistedSteps: Math.max(
      0,
      counts.dropped + counts.stuck - routine.steps.reduce((sum, step) => sum + step.stoppedCount, 0),
    ),
    noAnswerStarts: counts.startedAfterNoAnswer,
    mostStoppedStep: routine.steps.find((step) => step.stepId === routine.mostStoppedStepId)?.label ?? null,
    steps: routine.steps.map((step) => ({
      stepId: step.stepId,
      label: step.label,
      former: routine.inCurrentVersion && !step.inCurrentVersion,
      reachedCount: step.reachedCount,
      reachedPercent: percentOf(step.reachedCount, counts.started),
      stoppedCount: step.stoppedCount,
    })),
  }
}

/** The listed routines in the report's order, the busiest first. */
export const routineRows = (section: AudiencePulseRoutinesSection): RoutineRow[] => section.routines.map(routineRow)

/** The routines that ran beyond the listed ones, which the totals still count. */
export const unlistedRoutinesNote = (section: AudiencePulseRoutinesSection): string | null => {
  const count = section.unlistedRoutineCount
  if (count === 0) return null
  return count === 1
    ? '1 more routine ran; the totals count it'
    : `${formatCount(count)} more routines ran; the totals count them`
}

/**
 * "Dropped at Ask for email": how a run stopped, at the step when the routine lists it. In a list
 * of the runs that stopped at one step, `listedStepId`, the list's header names the step instead.
 */
export const stoppedRunLabel = (
  run: Pick<AudiencePulseRoutineStoppedRun, 'outcome' | 'stepId'>,
  steps: ReadonlyArray<Pick<RoutineStepRow, 'stepId' | 'label'>>,
  listedStepId: string | null,
): string => {
  const outcome = run.outcome === 'stuck' ? 'Stuck' : 'Dropped'
  const step = listedStepId === null ? steps.find((candidate) => candidate.stepId === run.stepId)?.label : undefined
  return step === undefined ? outcome : `${outcome} at ${step}`
}
