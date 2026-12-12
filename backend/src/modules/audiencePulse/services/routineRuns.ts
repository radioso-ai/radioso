import type {
  AudiencePulseHistoryHorizon,
  AudiencePulseHistoryHorizonSource,
  AudiencePulseSnapshotStore,
} from "../contracts.js";
import { AUDIENCE_PULSE_ANALYSIS_DAYS } from "../contracts.js";
import type {
  AudiencePulseRoutineCatalog,
  AudiencePulseRoutineRunSource,
  AudiencePulseRoutineStoppedRunsResult,
} from "../contracts/routines.js";
import { audiencePulseVisibleFrom } from "../domain/periodTotals.js";
import {
  AUDIENCE_PULSE_ROUTINE_LIMIT,
  buildAudiencePulseRoutinesSection,
  busiestRoutineIds,
  type AudiencePulseRoutineDrillDownBasis,
  type AudiencePulseRoutineEntrySteps,
  type AudiencePulseRoutinesSection,
} from "../domain/routines.js";

interface SafeLogger {
  info?(context: Record<string, unknown>, message: string): void;
  warn?(context: Record<string, unknown>, message: string): void;
}

interface AudiencePulseRoutineReadDependencies {
  routineRuns: AudiencePulseRoutineRunSource;
  routineCatalog: AudiencePulseRoutineCatalog;
  historyHorizon: AudiencePulseHistoryHorizonSource;
  logger?: SafeLogger;
  now: () => Date;
}

const ANALYSIS_WINDOW_MS = AUDIENCE_PULSE_ANALYSIS_DAYS * 24 * 60 * 60 * 1000;

/**
 * Whether routine run history covers the whole of the previous period: it starts after the
 * workspace was created and inside what retention keeps, and after the history began. Not knowing
 * when it began makes no comparison, rather than reading a partial period as a quiet one.
 */
const previousPeriodInSight = (
  horizon: AudiencePulseHistoryHorizon | null,
  previousStart: Date,
  now: Date,
): boolean => {
  if (!horizon?.routineRunsRecordedFrom) return false;
  return previousStart >= audiencePulseVisibleFrom({ ...horizon, now }) && previousStart >= horizon.routineRunsRecordedFrom;
};

/** The routines section a refresh saves, and what its drill-down reads to list the runs it counted. */
export interface AudiencePulseRoutinesRead {
  section: AudiencePulseRoutinesSection;
  drillDown: AudiencePulseRoutineDrillDownBasis;
}

/**
 * The report's routines section (#2032), read beside the census. Like the previous-period
 * comparison it is a nicety: a failed read saves the report without it and is logged.
 */
export const readAudiencePulseRoutines = async (
  deps: AudiencePulseRoutineReadDependencies,
  input: { workspaceId: string; period: { start: Date; end: Date } },
): Promise<AudiencePulseRoutinesRead | null> => {
  const startedAt = deps.now();
  const durationMs = () => Math.max(0, deps.now().getTime() - startedAt.getTime());
  const previousPeriod = { start: new Date(input.period.start.getTime() - ANALYSIS_WINDOW_MS), end: input.period.start };
  try {
    const [current, previous] = await Promise.all([
      deps.routineRuns.readPeriod({ workspaceId: input.workspaceId, analysisStart: input.period.start, analysisEnd: input.period.end }),
      deps.historyHorizon.read(input.workspaceId).then(async (horizon) => previousPeriodInSight(horizon, previousPeriod.start, startedAt)
        ? deps.routineRuns.readPeriodOutcomes({
            workspaceId: input.workspaceId,
            analysisStart: previousPeriod.start,
            analysisEnd: previousPeriod.end,
          })
        : null),
    ]);
    const currentById = new Map(current.map((tally) => [tally.routineId, tally]));
    const previousById = new Map((previous ?? []).map((tally) => [tally.routineId, tally]));
    const listed = busiestRoutineIds({ current, previous: previous ?? [] }).slice(0, AUDIENCE_PULSE_ROUTINE_LIMIT);
    const descriptions = await deps.routineCatalog.describe({
      workspaceId: input.workspaceId,
      routines: listed.map((routineId) => {
        const tally = currentById.get(routineId);
        return {
          routineId,
          agentId: tally?.agentId ?? previousById.get(routineId)?.agentId ?? null,
          revisionIds: tally?.revisionIds ?? [],
          ranWithoutRevision: tally?.ranWithoutRevision ?? false,
          stepIds: tally?.steps.map((step) => step.stepId) ?? [],
        };
      }),
    });
    const entrySteps = listed.flatMap((routineId) => {
      const described = descriptions.get(routineId)?.entrySteps;
      return described ? [{ routineId, ...described }] : [];
    });
    const entryCounts = await deps.routineRuns.readEntryStepCounts({
      workspaceId: input.workspaceId,
      analysisStart: input.period.start,
      analysisEnd: input.period.end,
      routines: entrySteps,
    });
    const section = buildAudiencePulseRoutinesSection({
      current,
      previous: previous ? { period: previousPeriod, routines: previous } : null,
      descriptions,
      entryCounts,
    });
    deps.logger?.info?.({
      workspaceId: input.workspaceId,
      routineCount: current.length,
      runCount: section.totals.started,
      previousPeriodCompared: previous !== null,
      durationMs: durationMs(),
    }, "audience_pulse_routines_read");
    // When the reads began: a run that changes later is not in these counts, so the drill-down leaves it out.
    return { section, drillDown: { asOf: startedAt.toISOString(), entrySteps } };
  } catch (error) {
    deps.logger?.warn?.({
      workspaceId: input.workspaceId,
      durationMs: durationMs(),
      errorName: error instanceof Error ? error.name : "unknown",
    }, "audience_pulse_routines_read_failed");
    return null;
  }
};

const entryStepsOf = (
  basis: AudiencePulseRoutineDrillDownBasis | undefined,
  routineId: string,
): AudiencePulseRoutineEntrySteps | null => {
  const routine = basis?.entrySteps.find((candidate) => candidate.routineId === routineId);
  return routine ? { stepId: routine.stepId, versions: routine.versions } : null;
};

/**
 * One page of a saved report's routine: its dropped and stuck runs started in the report's period
 * as the report counted them, read now, so a run whose conversation is gone is not listed.
 */
export const listAudiencePulseRoutineStoppedRuns = async (
  deps: {
    snapshotStore: Pick<AudiencePulseSnapshotStore, "find">;
    routineRuns: Pick<AudiencePulseRoutineRunSource, "listStoppedRuns">;
  },
  input: {
    workspaceId: string;
    routineId: string;
    reportGeneratedAt: string;
    stepId?: string;
    offset: number;
    limit: number;
  },
): Promise<AudiencePulseRoutineStoppedRunsResult> => {
  const snapshot = await deps.snapshotStore.find(input.workspaceId);
  if (!snapshot || Date.parse(snapshot.report.generatedAt) !== Date.parse(input.reportGeneratedAt)) {
    return { kind: "report_changed" };
  }
  if (!snapshot.report.routines?.routines.some((routine) => routine.routineId === input.routineId)) {
    return { kind: "routine_not_in_report" };
  }
  const { runs, total } = await deps.routineRuns.listStoppedRuns({
    workspaceId: input.workspaceId,
    routineId: input.routineId,
    entrySteps: entryStepsOf(snapshot.report.routineDrillDown, input.routineId),
    asOf: snapshot.report.routineDrillDown ? new Date(snapshot.report.routineDrillDown.asOf) : snapshot.generatedAt,
    stepId: input.stepId ?? null,
    analysisStart: snapshot.period.start,
    analysisEnd: snapshot.period.end,
    offset: input.offset,
    limit: input.limit,
  });
  const scanned = input.offset + runs.length;
  return {
    kind: "completed",
    page: {
      runs: runs.map((run) => ({ ...run, endedAt: run.endedAt.toISOString() })),
      total,
      nextOffset: runs.length > 0 && scanned < total ? scanned : null,
    },
  };
};
