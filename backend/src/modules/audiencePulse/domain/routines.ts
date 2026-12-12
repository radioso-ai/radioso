import { z } from "zod";

/*
 * How routines did in a report's period (#2032): every run started in the period lands in exactly
 * one bucket, so the buckets add up to the runs started, and each routine lists its steps with how
 * many runs reached each one and stopped there. Counts and authored names only: no slot value, no
 * visitor text, no conversation id.
 */

/** The busiest routines a report lists, by runs started; its totals still count every routine. */
export const AUDIENCE_PULSE_ROUTINE_LIMIT = 20;
/** The steps a report lists of one routine: no more than Ray reads of a list whole, so it reads the same routine. */
export const AUDIENCE_PULSE_ROUTINE_STEP_LIMIT = 40;
/**
 * The steps a report lists across its routines, so the section stays a small part of what one
 * read of the report carries, however many long-named steps its routines have.
 */
export const AUDIENCE_PULSE_ROUTINE_STEP_BUDGET = 100;
/** A routine name or step label, as a report keeps it. */
export const AUDIENCE_PULSE_ROUTINE_LABEL_MAX_CHARACTERS = 200;
/** The busiest routines the summary call sees by name. */
export const AUDIENCE_PULSE_SUMMARY_MAX_ROUTINES = 5;

/** A routine's runs by how they ended, as run history records them. */
export interface AudiencePulseRoutineRunOutcomes {
  complete: number;
  handoff: number;
  action: number;
  stuck: number;
  consentDeclined: number;
  abandoned: number;
  /** Runs not over yet, approval waits included. */
  open: number;
  /** Runs the coverage pass started after a no-answer, repeats included. */
  noAnswerStarts: number;
}

/** One routine's runs in a period, by step id, consent checks folded into the step they guard. */
export interface AudiencePulseRoutineRunTally {
  routineId: string;
  /** The agent whose conversations ran it; null when none of them names one. */
  agentId: string | null;
  outcomes: AudiencePulseRoutineRunOutcomes;
  /** The agent revisions its runs were pinned to, the most recently run first. */
  revisionIds: string[];
  /** Whether a run was pinned to no revision. */
  ranWithoutRevision: boolean;
  /** Every id the runs walked, endings included: the catalog says which are steps. */
  steps: Array<{ stepId: string; reachedCount: number; stoppedCount: number }>;
}

/**
 * Where a routine's runs start: each version's entry step, which a run's path leaves implicit.
 * `stepId` is the entry of the version the report's steps come from, for a run on a version not
 * listed; null when no version was read.
 */
export interface AudiencePulseRoutineEntrySteps {
  stepId: string | null;
  /** By the release a run was pinned to; `revisionId` is null for the runs pinned to none. */
  versions: Array<{ revisionId: string | null; stepId: string }>;
}

/**
 * What the routines drill-down needs to list the runs a report counted, where it counted them:
 * when the counts were read, and where each listed routine's runs start.
 */
export interface AudiencePulseRoutineDrillDownBasis {
  asOf: string;
  entrySteps: Array<{ routineId: string } & AudiencePulseRoutineEntrySteps>;
}

/** The runs a routine's paths leave on their entry step, by the entry their version starts on. */
export interface AudiencePulseRoutineEntryTally {
  routineId: string;
  stepId: string;
  /** Runs whose path does not hold the step: every run reached its entry. */
  reachedCount: number;
  /** Dropped and stuck runs that never moved past it. */
  stoppedCount: number;
}

/** A routine as its versions name it: the current version's steps in authored order, then the ones it no longer has. */
export interface AudiencePulseRoutineDescription {
  /** Null when no version of the routine could be read. */
  name: string | null;
  inCurrentVersion: boolean;
  steps: Array<{ stepId: string; label: string }>;
  /**
   * Step ids its runs walked or started on that the version `steps` come from does not have,
   * named from the version that did.
   */
  formerSteps: Array<{ stepId: string; label: string }>;
  entrySteps: AudiencePulseRoutineEntrySteps;
}

const count = z.number().int().min(0);
const dateTime = z.string().datetime();

export const audiencePulseRoutineCountsSchema = z.object({
  started: count,
  /** Runs that reached an ending their author wrote, hand-offs included. */
  completed: count,
  /** The completed runs that ended in an authored hand-off. */
  handedOff: count,
  stuck: count,
  declined: count,
  dropped: count,
  inProgress: count,
  startedAfterNoAnswer: count,
}).strict();

const label = z.string().max(AUDIENCE_PULSE_ROUTINE_LABEL_MAX_CHARACTERS);

export const audiencePulseRoutineStepSchema = z.object({
  stepId: z.string(),
  label,
  inCurrentVersion: z.boolean(),
  /** Runs whose path entered the step, once each however often a loop came back to it. */
  reachedCount: count,
  /** Dropped or stuck runs whose last step it is. */
  stoppedCount: count,
}).strict();

export const audiencePulseRoutineSchema = z.object({
  routineId: z.string(),
  /** Null for a routine no version of which could be read, deleted with its agent, say. */
  name: label.nullable(),
  inCurrentVersion: z.boolean(),
  counts: audiencePulseRoutineCountsSchema,
  /** Null when the previous period is out of sight. */
  previous: audiencePulseRoutineCountsSchema.nullable(),
  /** The step most dropped or stuck runs stopped at; null when none stopped. */
  mostStoppedStepId: z.string().nullable(),
  steps: z.array(audiencePulseRoutineStepSchema).max(AUDIENCE_PULSE_ROUTINE_STEP_LIMIT),
}).strict();

export const audiencePulseRoutinesSectionSchema = z.object({
  totals: audiencePulseRoutineCountsSchema,
  /** The 30 days before the report's period; null when run history does not cover all of them. */
  previousPeriod: z.object({
    period: z.object({ start: dateTime, end: dateTime }).strict(),
    totals: audiencePulseRoutineCountsSchema,
  }).strict().nullable(),
  routines: z.array(audiencePulseRoutineSchema).max(AUDIENCE_PULSE_ROUTINE_LIMIT),
  /** Routines that ran in the period but are not listed: the totals count them. */
  unlistedRoutineCount: count,
}).strict();

export type AudiencePulseRoutineCounts = z.infer<typeof audiencePulseRoutineCountsSchema>;
type AudiencePulseRoutineStep = z.infer<typeof audiencePulseRoutineStepSchema>;
type AudiencePulseRoutine = z.infer<typeof audiencePulseRoutineSchema>;
export type AudiencePulseRoutinesSection = z.infer<typeof audiencePulseRoutinesSectionSchema>;

const NO_OUTCOMES: AudiencePulseRoutineRunOutcomes = {
  complete: 0, handoff: 0, action: 0, stuck: 0, consentDeclined: 0, abandoned: 0, open: 0, noAnswerStarts: 0,
};

/** The buckets #2032 reports, from how runs ended. An `action` ending is an authored ending, so it completes. */
export const routineRunCounts = (outcomes: AudiencePulseRoutineRunOutcomes): AudiencePulseRoutineCounts => {
  const completed = outcomes.complete + outcomes.handoff + outcomes.action;
  return {
    started: completed + outcomes.stuck + outcomes.consentDeclined + outcomes.abandoned + outcomes.open,
    completed,
    handedOff: outcomes.handoff,
    stuck: outcomes.stuck,
    declined: outcomes.consentDeclined,
    dropped: outcomes.abandoned,
    inProgress: outcomes.open,
    startedAfterNoAnswer: outcomes.noAnswerStarts,
  };
};

const sumCounts = (list: readonly AudiencePulseRoutineCounts[]): AudiencePulseRoutineCounts =>
  list.reduce((sum, counts) => ({
    started: sum.started + counts.started,
    completed: sum.completed + counts.completed,
    handedOff: sum.handedOff + counts.handedOff,
    stuck: sum.stuck + counts.stuck,
    declined: sum.declined + counts.declined,
    dropped: sum.dropped + counts.dropped,
    inProgress: sum.inProgress + counts.inProgress,
    startedAfterNoAnswer: sum.startedAfterNoAnswer + counts.startedAfterNoAnswer,
  }), routineRunCounts(NO_OUTCOMES));

/** Started first, then the routine id, so a report lists the same routines however they were read. */
export const busiestRoutineIds = (input: {
  current: readonly AudiencePulseRoutineRunTally[];
  previous: ReadonlyArray<{ routineId: string }>;
}): string[] => {
  const started = new Map(input.current.map((tally) => [tally.routineId, routineRunCounts(tally.outcomes).started]));
  const ids = new Set([...input.current.map((tally) => tally.routineId), ...input.previous.map((tally) => tally.routineId)]);
  return [...ids].sort((left, right) => (started.get(right) ?? 0) - (started.get(left) ?? 0) || left.localeCompare(right));
};

/** Clipped to what a report keeps; the editor sets no length on a step's outline label. */
const clipped = (text: string): string => text.length <= AUDIENCE_PULSE_ROUTINE_LABEL_MAX_CHARACTERS
  ? text
  : `${text.slice(0, AUDIENCE_PULSE_ROUTINE_LABEL_MAX_CHARACTERS - 1)}…`;

/**
 * The steps a routine could list, with their counts, in the order it lists them: the described
 * version's steps in authored order, then the former steps runs reached, the most reached first.
 * An id the description does not list is an ending, which the outcome counts already report.
 */
const candidateSteps = (
  description: AudiencePulseRoutineDescription,
  countsById: ReadonlyMap<string, { reachedCount: number; stoppedCount: number }>,
): AudiencePulseRoutineStep[] => {
  const withCounts = (step: { stepId: string; label: string }, inCurrentVersion: boolean): AudiencePulseRoutineStep => ({
    stepId: step.stepId,
    label: clipped(step.label),
    inCurrentVersion,
    reachedCount: countsById.get(step.stepId)?.reachedCount ?? 0,
    stoppedCount: countsById.get(step.stepId)?.stoppedCount ?? 0,
  });
  const former = description.formerSteps
    .map((step) => withCounts(step, false))
    .filter((step) => step.reachedCount > 0)
    .sort((left, right) => right.reachedCount - left.reachedCount || left.stepId.localeCompare(right.stepId));
  return [...description.steps.map((step) => withCounts(step, description.inCurrentVersion)), ...former];
};

/**
 * The steps each listed routine keeps, within `AUDIENCE_PULSE_ROUTINE_STEP_BUDGET` across them
 * and `AUDIENCE_PULSE_ROUTINE_STEP_LIMIT` each: first the step most of each routine's runs stopped
 * at, then its other steps runs stopped at, the most first, then its steps in order, every pass
 * taking the busiest routine first. A routine lists what it keeps in its own order.
 */
const withinStepBudget = (
  routines: ReadonlyArray<{ steps: readonly AudiencePulseRoutineStep[]; mostStoppedStepId: string | null }>,
): AudiencePulseRoutineStep[][] => {
  const kept = routines.map(() => new Set<string>());
  let budget = AUDIENCE_PULSE_ROUTINE_STEP_BUDGET;
  const passes: ReadonlyArray<(routine: (typeof routines)[number]) => readonly AudiencePulseRoutineStep[]> = [
    (routine) => routine.steps.filter((step) => step.stepId === routine.mostStoppedStepId),
    (routine) => routine.steps.filter((step) => step.stoppedCount > 0).sort((left, right) => right.stoppedCount - left.stoppedCount),
    (routine) => routine.steps,
  ];
  for (const pass of passes) {
    routines.forEach((routine, index) => {
      for (const step of pass(routine)) {
        if (budget === 0 || kept[index].size >= AUDIENCE_PULSE_ROUTINE_STEP_LIMIT) return;
        if (kept[index].has(step.stepId)) continue;
        kept[index].add(step.stepId);
        budget -= 1;
      }
    });
  }
  return routines.map((routine, index) => routine.steps.filter((step) => kept[index].has(step.stepId)));
};

/** What a routine's paths hold of each step, with the entry steps they leave out added back. */
const stepCountsOf = (
  tally: AudiencePulseRoutineRunTally | undefined,
  entryCounts: readonly AudiencePulseRoutineEntryTally[],
): Map<string, { reachedCount: number; stoppedCount: number }> => {
  const counts = new Map((tally?.steps ?? []).map((step) => [step.stepId, { reachedCount: step.reachedCount, stoppedCount: step.stoppedCount }]));
  for (const entry of entryCounts) {
    const walked = counts.get(entry.stepId) ?? { reachedCount: 0, stoppedCount: 0 };
    counts.set(entry.stepId, {
      reachedCount: walked.reachedCount + entry.reachedCount,
      stoppedCount: walked.stoppedCount + entry.stoppedCount,
    });
  }
  return counts;
};

/** The step most runs stopped at, the earlier listed on a tie; null when none stopped. */
const mostStoppedStepId = (steps: readonly AudiencePulseRoutineStep[]): string | null => {
  let most: AudiencePulseRoutineStep | null = null;
  for (const step of steps) {
    if (step.stoppedCount > (most?.stoppedCount ?? 0)) most = step;
  }
  return most?.stepId ?? null;
};

/**
 * The report's routines section: the busiest `AUDIENCE_PULSE_ROUTINE_LIMIT` routines that ran in
 * the period or the one before, with totals over every routine. `previous` is null when the
 * previous period is out of sight; a routine that did not run in a period in sight counts zero.
 */
export const buildAudiencePulseRoutinesSection = (input: {
  current: readonly AudiencePulseRoutineRunTally[];
  previous: {
    period: { start: Date; end: Date };
    routines: ReadonlyArray<{ routineId: string; outcomes: AudiencePulseRoutineRunOutcomes }>;
  } | null;
  /** Names and steps for the listed routines, by routine id. */
  descriptions: ReadonlyMap<string, AudiencePulseRoutineDescription>;
  /** The listed routines' runs on the entry steps their paths leave out. */
  entryCounts: readonly AudiencePulseRoutineEntryTally[];
}): AudiencePulseRoutinesSection => {
  const currentById = new Map(input.current.map((tally) => [tally.routineId, tally]));
  const previousById = new Map((input.previous?.routines ?? []).map((tally) => [tally.routineId, tally.outcomes]));
  const ids = busiestRoutineIds({ current: input.current, previous: input.previous?.routines ?? [] });
  const listed = ids.slice(0, AUDIENCE_PULSE_ROUTINE_LIMIT).flatMap((routineId) => {
    const tally = currentById.get(routineId);
    const description = input.descriptions.get(routineId)
      ?? { name: null, inCurrentVersion: false, steps: [], formerSteps: [], entrySteps: { stepId: null, versions: [] } };
    // One no version of which could be read is listed only while it runs: there is nothing to name it by.
    if (description.name === null && routineRunCounts(tally?.outcomes ?? NO_OUTCOMES).started === 0) return [];
    const steps = candidateSteps(description, stepCountsOf(tally, input.entryCounts.filter((entry) => entry.routineId === routineId)));
    return [{ routineId, tally, description, steps, mostStoppedStepId: mostStoppedStepId(steps) }];
  });
  const keptSteps = withinStepBudget(listed);
  const routines = listed.map(({ routineId, tally, description, mostStoppedStepId: mostStopped }, index): AudiencePulseRoutine => ({
    routineId,
    name: description.name === null ? null : clipped(description.name),
    inCurrentVersion: description.inCurrentVersion,
    counts: routineRunCounts(tally?.outcomes ?? NO_OUTCOMES),
    previous: input.previous ? routineRunCounts(previousById.get(routineId) ?? NO_OUTCOMES) : null,
    mostStoppedStepId: mostStopped,
    steps: keptSteps[index],
  }));
  return {
    totals: sumCounts(input.current.map((tally) => routineRunCounts(tally.outcomes))),
    previousPeriod: input.previous
      ? {
          period: { start: input.previous.period.start.toISOString(), end: input.previous.period.end.toISOString() },
          totals: sumCounts(input.previous.routines.map((tally) => routineRunCounts(tally.outcomes))),
        }
      : null,
    routines,
    unlistedRoutineCount: ids.slice(AUDIENCE_PULSE_ROUTINE_LIMIT)
      .filter((routineId) => routineRunCounts(currentById.get(routineId)?.outcomes ?? NO_OUTCOMES).started > 0).length,
  };
};

/** What the summary call reads about routines: absent when no routine started in the period. */
export interface AudiencePulseSummaryRoutines {
  totals: AudiencePulseRoutineCounts;
  routines: Array<{ name: string; counts: AudiencePulseRoutineCounts; mostStoppedStep: string | null }>;
}

/** The routines the summary call names, in order: the busiest named ones that started in the period. */
export const summarizedRoutines = (
  section: AudiencePulseRoutinesSection | null | undefined,
): Array<AudiencePulseRoutine & { name: string }> => (section?.routines ?? [])
  .flatMap((routine) => routine.counts.started > 0 && routine.name !== null ? [{ ...routine, name: routine.name }] : [])
  .slice(0, AUDIENCE_PULSE_SUMMARY_MAX_ROUTINES);

export const summaryRoutines = (
  section: AudiencePulseRoutinesSection | null | undefined,
): AudiencePulseSummaryRoutines | undefined => {
  if (!section || section.totals.started === 0) return undefined;
  return {
    totals: section.totals,
    routines: summarizedRoutines(section).map((routine) => ({
      name: routine.name,
      counts: routine.counts,
      mostStoppedStep: routine.steps.find((step) => step.stepId === routine.mostStoppedStepId)?.label ?? null,
    })),
  };
};
