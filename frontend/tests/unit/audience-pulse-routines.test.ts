import { describe, expect, it } from 'vitest'

import type {
  AudiencePulseRoutine,
  AudiencePulseRoutineCounts,
  AudiencePulseRoutinesSection,
} from '@/lib/api-audience-pulse'
import {
  ROUTINE_MIN_SAMPLE,
  routineRows,
  routinesTile,
  stoppedRunLabel,
  unlistedRoutinesNote,
} from '@/lib/audience-pulse-routines'

const counts = (overrides: Partial<AudiencePulseRoutineCounts> = {}): AudiencePulseRoutineCounts => ({
  started: 0,
  completed: 0,
  handedOff: 0,
  stuck: 0,
  declined: 0,
  dropped: 0,
  inProgress: 0,
  startedAfterNoAnswer: 0,
  ...overrides,
})

const routine = (overrides: Partial<AudiencePulseRoutine> = {}): AudiencePulseRoutine => ({
  routineId: 'booking',
  name: 'Table booking',
  inCurrentVersion: true,
  counts: counts({ started: 44, completed: 31, handedOff: 2, dropped: 9, stuck: 2, declined: 1, inProgress: 1, startedAfterNoAnswer: 5 }),
  previous: counts({ started: 40, completed: 24 }),
  mostStoppedStepId: 'ask_email',
  steps: [
    { stepId: 'ask_guests', label: 'Ask for guests', inCurrentVersion: true, reachedCount: 44, stoppedCount: 1 },
    { stepId: 'ask_email', label: 'Ask for email', inCurrentVersion: true, reachedCount: 40, stoppedCount: 9 },
    { stepId: 'ask_phone', label: 'Ask for phone', inCurrentVersion: false, reachedCount: 3, stoppedCount: 1 },
  ],
  ...overrides,
})

const section = (overrides: Partial<AudiencePulseRoutinesSection> = {}): AudiencePulseRoutinesSection => ({
  totals: counts({ started: 44, completed: 31, handedOff: 2, dropped: 9, stuck: 2, declined: 1, inProgress: 1, startedAfterNoAnswer: 5 }),
  previousPeriod: {
    period: { start: '2026-06-01T00:00:00.000Z', end: '2026-07-01T00:00:00.000Z' },
    totals: counts({ started: 40, completed: 24 }),
  },
  routines: [routine()],
  unlistedRoutineCount: 0,
  ...overrides,
})

describe('routinesTile', () => {
  it('shows runs completed of started, the rate, and its change in points against the previous 30 days', () => {
    expect(routinesTile(section())).toEqual({
      value: '70%',
      base: '31 of 44 started',
      delta: { text: '+10 pts vs previous 30 days', trend: 'up', tone: 'good' },
      noAnswerStarts: 5,
    })
  })

  it(`shows a count and no change below ${ROUTINE_MIN_SAMPLE} runs started in either period`, () => {
    const quiet = section({ totals: counts({ started: ROUTINE_MIN_SAMPLE - 1, completed: 12 }) })
    const quietBefore = section({
      previousPeriod: { period: { start: '2026-06-01T00:00:00.000Z', end: '2026-07-01T00:00:00.000Z' }, totals: counts({ started: 5, completed: 1 }) },
    })

    expect(routinesTile(quiet)).toMatchObject({ value: '12 of 19', base: null, delta: null })
    expect(routinesTile(quietBefore)).toMatchObject({ value: '70%', delta: null })
  })

  it('makes no comparison when run history does not cover the previous period', () => {
    expect(routinesTile(section({ previousPeriod: null }))?.delta).toBeNull()
  })

  it('is absent when no routine started, or the report has no routines', () => {
    expect(routinesTile(section({ totals: counts(), routines: [] }))).toBeNull()
    expect(routinesTile(undefined)).toBeNull()
  })
})

describe('routineRows', () => {
  it('gives each listed routine its completion, change, outcomes and the step most runs stopped at', () => {
    const [row] = routineRows(section())

    expect(row).toMatchObject({
      routineId: 'booking',
      name: 'Table booking',
      started: 44,
      completed: '31 of 44',
      completedRate: '70%',
      change: { text: '+10 pts', trend: 'up', tone: 'good' },
      mostStoppedStep: 'Ask for email',
      stoppedCount: 11,
      noAnswerStarts: 5,
      inCurrentVersion: true,
    })
    expect(row.outcomes).toEqual([
      { key: 'completed', label: 'Completed', count: 31 },
      { key: 'dropped', label: 'Dropped', count: 9 },
      { key: 'stuck', label: 'Stuck', count: 2 },
      { key: 'declined', label: 'Declined consent', count: 1 },
      { key: 'inProgress', label: 'In progress', count: 1 },
    ])
    expect(row.handedOff).toBe(2)
  })

  it('lists the steps in order with the share of runs started that reached each, the former ones marked', () => {
    const [row] = routineRows(section())

    expect(row.steps).toEqual([
      { stepId: 'ask_guests', label: 'Ask for guests', former: false, reachedCount: 44, reachedPercent: 100, stoppedCount: 1 },
      { stepId: 'ask_email', label: 'Ask for email', former: false, reachedCount: 40, reachedPercent: 91, stoppedCount: 9 },
      { stepId: 'ask_phone', label: 'Ask for phone', former: true, reachedCount: 3, reachedPercent: 7, stoppedCount: 1 },
    ])
  })

  it('calls a routine no version of which could be read an unnamed routine, never by its id', () => {
    const [row] = routineRows(section({ routines: [routine({ routineId: '4f1c2b9e-0000-4000-8000-000000000001', name: null, steps: [] })] }))

    expect(row.name).toBe('Unnamed routine')
  })

  it('counts the dropped and stuck runs that stopped at a step the routine does not list', () => {
    const [all] = routineRows(section())
    const [cut] = routineRows(section({ routines: [routine({ steps: routine().steps.slice(0, 2) })] }))

    expect(all.stoppedAtUnlistedSteps).toBe(0)
    expect(cut).toMatchObject({ stoppedCount: 11, stoppedAtUnlistedSteps: 1 })
  })

  it('leaves out outcomes no run had, and the change and rate below the floor', () => {
    const [row] = routineRows(section({
      routines: [routine({ counts: counts({ started: 6, completed: 6 }), previous: counts({ started: 30, completed: 15 }), mostStoppedStepId: null })],
    }))

    expect(row.outcomes).toEqual([{ key: 'completed', label: 'Completed', count: 6 }])
    expect(row).toMatchObject({ completed: '6 of 6', completedRate: null, change: null, mostStoppedStep: null })
  })

  it('lists a routine that ran only in the previous period with no runs started and no rate', () => {
    const [row] = routineRows(section({ routines: [routine({ counts: counts(), previous: counts({ started: 25, completed: 20 }) })] }))

    expect(row).toMatchObject({ started: 0, completed: '—', completedRate: null, change: null })
  })
})

describe('unlistedRoutinesNote', () => {
  it('says how many routines ran beyond the listed ones', () => {
    expect(unlistedRoutinesNote(section({ unlistedRoutineCount: 3 }))).toBe('3 more routines ran; the totals count them')
    expect(unlistedRoutinesNote(section({ unlistedRoutineCount: 1 }))).toBe('1 more routine ran; the totals count it')
    expect(unlistedRoutinesNote(section())).toBeNull()
  })
})

describe('stoppedRunLabel', () => {
  it('names how the run stopped and the step, by its label when the routine lists it', () => {
    const steps = routineRows(section())[0].steps

    expect(stoppedRunLabel({ outcome: 'dropped', stepId: 'ask_email' }, steps, null)).toBe('Dropped at Ask for email')
    expect(stoppedRunLabel({ outcome: 'stuck', stepId: 'ask_phone' }, steps, null)).toBe('Stuck at Ask for phone')
  })

  it('names only how the run stopped in a list of one step, which its header names', () => {
    const steps = routineRows(section())[0].steps

    expect(stoppedRunLabel({ outcome: 'dropped', stepId: 'ask_email' }, steps, 'ask_email')).toBe('Dropped')
    expect(stoppedRunLabel({ outcome: 'stuck', stepId: 'ask_email' }, steps, 'ask_email')).toBe('Stuck')
  })

  it('names only how the run stopped when its step is not listed or not known', () => {
    const steps = routineRows(section())[0].steps

    expect(stoppedRunLabel({ outcome: 'stuck', stepId: 'ask_fax' }, steps, null)).toBe('Stuck')
    expect(stoppedRunLabel({ outcome: 'dropped', stepId: null }, steps, null)).toBe('Dropped')
  })
})
