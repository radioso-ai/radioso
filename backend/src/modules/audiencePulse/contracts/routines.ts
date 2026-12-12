import { z } from "zod";

import type {
  AudiencePulseRoutineDescription,
  AudiencePulseRoutineEntrySteps,
  AudiencePulseRoutineEntryTally,
  AudiencePulseRoutineRunOutcomes,
  AudiencePulseRoutineRunTally,
} from "../domain/routines.js";

export type {
  AudiencePulseRoutineDescription,
  AudiencePulseRoutineEntrySteps,
  AudiencePulseRoutineEntryTally,
  AudiencePulseRoutineRunOutcomes,
  AudiencePulseRoutineRunTally,
} from "../domain/routines.js";

interface AudiencePulseRoutinePeriod {
  workspaceId: string;
  analysisStart: Date;
  analysisEnd: Date;
}

/**
 * A dropped or stuck run, as the drill-down lists it: the conversation it ran in and the step it
 * stopped at, null for a run that never moved when no version of its routine was read.
 */
export interface AudiencePulseRoutineStoppedRun {
  conversationId: string;
  stepId: string | null;
  outcome: "dropped" | "stuck";
  endedAt: Date;
}

/**
 * Routine run history (#2031) as Pulse reads it: runs started in a period on end-user channels, by
 * the question rule's test-traffic filter. Counts and step ids only, never a slot value. A run's
 * path holds the steps it moved to after its version's entry step, which it leaves implicit.
 */
export interface AudiencePulseRoutineRunSource {
  /** Each routine's runs, their outcomes and the steps their paths hold, consent checks folded into the step they guard. */
  readPeriod(input: AudiencePulseRoutinePeriod): Promise<AudiencePulseRoutineRunTally[]>;
  /** What the paths of the named routines' runs leave out: the entry step each run's version starts on. */
  readEntryStepCounts(input: AudiencePulseRoutinePeriod & {
    routines: ReadonlyArray<{ routineId: string } & AudiencePulseRoutineEntrySteps>;
  }): Promise<AudiencePulseRoutineEntryTally[]>;
  /** Each routine's runs by outcome, for the period a report compares with. */
  readPeriodOutcomes(
    input: AudiencePulseRoutinePeriod,
  ): Promise<Array<{ routineId: string; agentId: string | null; outcomes: AudiencePulseRoutineRunOutcomes }>>;
  /**
   * A routine's dropped and stuck runs, the latest to end first; `stepId` keeps those that stopped
   * at that step, a run that never moved at its version's entry. `asOf` is when the report's counts
   * were read: a run that changed after is left out, as the counts do not hold how it ended.
   */
  listStoppedRuns(input: AudiencePulseRoutinePeriod & {
    routineId: string;
    entrySteps: AudiencePulseRoutineEntrySteps | null;
    asOf: Date;
    stepId: string | null;
    offset: number;
    limit: number;
  }): Promise<{ runs: AudiencePulseRoutineStoppedRun[]; total: number }>;
}

/**
 * Names a routine and its steps from the versions its runs used, and says where each of those
 * versions starts: what Pulse needs of the routine author's world, and nothing about how a run is
 * counted. `stepIds` are the ids the runs walked; endings among them are left out.
 */
export interface AudiencePulseRoutineCatalog {
  describe(input: {
    workspaceId: string;
    routines: ReadonlyArray<{
      routineId: string;
      agentId: string | null;
      revisionIds: readonly string[];
      ranWithoutRevision: boolean;
      stepIds: readonly string[];
    }>;
  }): Promise<Map<string, AudiencePulseRoutineDescription>>;
}

export const audiencePulseRoutineParamsSchema = z.object({
  // Not a UUID check: a routine compiled before routines had UUID ids keeps its older id.
  routineId: z.string().min(1).max(200),
}).strict();

const AUDIENCE_PULSE_STOPPED_RUNS_DEFAULT_LIMIT = 25;
const AUDIENCE_PULSE_STOPPED_RUNS_MAX_LIMIT = 50;

export const audiencePulseRoutineStoppedRunsQuerySchema = z.object({
  // The `generatedAt` of the report the page shows: the runs are read from its period.
  reportGeneratedAt: z.iso.datetime({ offset: true }),
  stepId: z.string().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(AUDIENCE_PULSE_STOPPED_RUNS_MAX_LIMIT)
    .default(AUDIENCE_PULSE_STOPPED_RUNS_DEFAULT_LIMIT),
}).strict();

export interface AudiencePulseRoutineStoppedRunPage {
  runs: Array<{ conversationId: string; stepId: string | null; outcome: "dropped" | "stuck"; endedAt: string }>;
  total: number;
  nextOffset: number | null;
}

export type AudiencePulseRoutineStoppedRunsResult =
  /** The saved report is gone, or is not the one the page rendered. */
  | { kind: "report_changed" }
  /** The saved report is the one the page rendered, and does not list this routine. */
  | { kind: "routine_not_in_report" }
  | { kind: "completed"; page: AudiencePulseRoutineStoppedRunPage };
