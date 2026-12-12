import { z } from "zod";

import type {
  AudiencePulseRoutineDescription,
  AudiencePulseRoutineRunOutcomes,
  AudiencePulseRoutineRunTally,
} from "../domain/routines.js";

export type {
  AudiencePulseRoutineDescription,
  AudiencePulseRoutineRunOutcomes,
  AudiencePulseRoutineRunTally,
} from "../domain/routines.js";

interface AudiencePulseRoutinePeriod {
  workspaceId: string;
  analysisStart: Date;
  analysisEnd: Date;
}

/** A dropped or stuck run, as the drill-down lists it: the conversation it ran in and the step it stopped at. */
export interface AudiencePulseRoutineStoppedRun {
  conversationId: string;
  stepId: string;
  outcome: "dropped" | "stuck";
  endedAt: Date;
}

/**
 * Routine run history (#2031) as Pulse reads it: runs started in a period on end-user channels, by
 * the question rule's test-traffic filter. Counts and step ids only, never a slot value.
 */
export interface AudiencePulseRoutineRunSource {
  /** Each routine's runs, their outcomes and the steps they walked, consent checks folded into the step they guard. */
  readPeriod(input: AudiencePulseRoutinePeriod): Promise<AudiencePulseRoutineRunTally[]>;
  /** Each routine's runs by outcome, for the period a report compares with. */
  readPeriodOutcomes(
    input: AudiencePulseRoutinePeriod,
  ): Promise<Array<{ routineId: string; agentId: string | null; outcomes: AudiencePulseRoutineRunOutcomes }>>;
  /** A routine's dropped and stuck runs, the latest to end first; `stepId` keeps those that stopped at that step. */
  listStoppedRuns(input: AudiencePulseRoutinePeriod & {
    routineId: string;
    stepId: string | null;
    offset: number;
    limit: number;
  }): Promise<{ runs: AudiencePulseRoutineStoppedRun[]; total: number }>;
}

/**
 * Names a routine and its steps from the versions its runs used: what Pulse needs of the routine
 * author's world, and nothing about how a run is counted. `stepIds` are the ids the runs walked;
 * endings among them are left out.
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
  runs: Array<{ conversationId: string; stepId: string; outcome: "dropped" | "stuck"; endedAt: string }>;
  total: number;
  nextOffset: number | null;
}

export type AudiencePulseRoutineStoppedRunsResult =
  /** The saved report is gone, or is not the one the page rendered. */
  | { kind: "report_changed" }
  /** The saved report is the one the page rendered, and does not list this routine. */
  | { kind: "routine_not_in_report" }
  | { kind: "completed"; page: AudiencePulseRoutineStoppedRunPage };
