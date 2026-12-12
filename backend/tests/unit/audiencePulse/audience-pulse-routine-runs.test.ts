import { describe, expect, it } from "vitest";

import type {
  AudiencePulseHistoryHorizon,
  AudiencePulseSnapshotRecord,
} from "../../../src/modules/audiencePulse/contracts.js";
import type {
  AudiencePulseRoutineCatalog,
  AudiencePulseRoutineRunSource,
} from "../../../src/modules/audiencePulse/contracts/routines.js";
import type { AudiencePulseRoutineRunOutcomes, AudiencePulseRoutinesSection } from "../../../src/modules/audiencePulse/domain/routines.js";
import {
  listAudiencePulseRoutineStoppedRuns,
  readAudiencePulseRoutines,
} from "../../../src/modules/audiencePulse/services/routineRuns.js";

const WORKSPACE_ID = "11111111-1111-1111-1111-111111111111";
const NOW = new Date("2026-12-31T00:00:00.000Z");
const PERIOD = { start: new Date("2026-12-01T00:00:00.000Z"), end: NOW };

const outcomes = (overrides: Partial<AudiencePulseRoutineRunOutcomes> = {}): AudiencePulseRoutineRunOutcomes => ({
  complete: 0, handoff: 0, action: 0, stuck: 0, consentDeclined: 0, abandoned: 0, open: 0, noAnswerStarts: 0, ...overrides,
});

const horizon = (overrides: Partial<AudiencePulseHistoryHorizon> = {}): AudiencePulseHistoryHorizon => ({
  workspaceCreatedAt: new Date("2025-01-01T00:00:00.000Z"),
  conversationRetentionDays: null,
  routineRunsRecordedFrom: new Date("2026-10-01T00:00:00.000Z"),
  ...overrides,
});

const runSource = (overrides: Partial<AudiencePulseRoutineRunSource> = {}, reads: string[] = []): AudiencePulseRoutineRunSource => ({
  async readPeriod(input) {
    reads.push(`current ${input.analysisStart.toISOString()}`);
    return [{
      routineId: "booking",
      agentId: "agent-1",
      outcomes: outcomes({ complete: 3, abandoned: 1 }),
      revisionIds: ["rev-1"],
      ranWithoutRevision: false,
      steps: [{ stepId: "ask_email", reachedCount: 4, stoppedCount: 1 }],
    }];
  },
  async readPeriodOutcomes(input) {
    reads.push(`previous ${input.analysisStart.toISOString()}`);
    return [{ routineId: "booking", agentId: "agent-1", outcomes: outcomes({ complete: 1 }) }];
  },
  async readEntryStepCounts(input) {
    reads.push(`entries ${input.routines.map((routine) => routine.routineId).join(",")}`);
    return input.routines.length === 0 ? [] : [{ routineId: "booking", stepId: "ask_guests", reachedCount: 4, stoppedCount: 0 }];
  },
  async listStoppedRuns() { return { runs: [], total: 0 }; },
  ...overrides,
});

const catalog = (requests: unknown[] = []): AudiencePulseRoutineCatalog => ({
  async describe(input) {
    requests.push(input);
    return new Map([["booking", {
      name: "Booking",
      inCurrentVersion: true,
      steps: [{ stepId: "ask_guests", label: "Ask for guests" }, { stepId: "ask_email", label: "Ask for email" }],
      formerSteps: [],
      entrySteps: { stepId: "ask_guests", versions: [{ revisionId: "rev-1", stepId: "ask_guests" }] },
    }]]);
  },
});

const logs = () => {
  const entries: Array<{ level: string; message: string; context: Record<string, unknown> }> = [];
  return {
    entries,
    logger: {
      info(context: Record<string, unknown>, message: string) { entries.push({ level: "info", message, context }); },
      warn(context: Record<string, unknown>, message: string) { entries.push({ level: "warn", message, context }); },
    },
  };
};

describe("readAudiencePulseRoutines", () => {
  it("reads the period's runs, names the listed routines, and compares with the 30 days before", async () => {
    const reads: string[] = [];
    const requests: unknown[] = [];
    const { entries, logger } = logs();

    const read = await readAudiencePulseRoutines({
      routineRuns: runSource({}, reads),
      routineCatalog: catalog(requests),
      historyHorizon: { async read() { return horizon(); } },
      logger,
      now: () => NOW,
    }, { workspaceId: WORKSPACE_ID, period: PERIOD });

    expect(reads.sort()).toEqual(["current 2026-12-01T00:00:00.000Z", "entries booking", "previous 2026-11-01T00:00:00.000Z"]);
    expect(requests).toEqual([{
      workspaceId: WORKSPACE_ID,
      routines: [{ routineId: "booking", agentId: "agent-1", revisionIds: ["rev-1"], ranWithoutRevision: false, stepIds: ["ask_email"] }],
    }]);
    const section = read?.section;
    expect(section?.routines[0]).toMatchObject({
      name: "Booking",
      counts: { started: 4, completed: 3, dropped: 1 },
      previous: { started: 1, completed: 1 },
      mostStoppedStepId: "ask_email",
      // Every run reached the entry step, which their paths leave out.
      steps: [
        { stepId: "ask_guests", reachedCount: 4, stoppedCount: 0 },
        { stepId: "ask_email", reachedCount: 4, stoppedCount: 1 },
      ],
    });
    expect(section?.previousPeriod?.period).toEqual({ start: "2026-11-01T00:00:00.000Z", end: "2026-12-01T00:00:00.000Z" });
    // Kept with the report, so its drill-down lists the runs the counts counted, where they counted them.
    expect(read?.drillDown).toEqual({
      asOf: NOW.toISOString(),
      entrySteps: [{ routineId: "booking", stepId: "ask_guests", versions: [{ revisionId: "rev-1", stepId: "ask_guests" }] }],
    });
    expect(entries).toEqual([{
      level: "info",
      message: "audience_pulse_routines_read",
      context: { workspaceId: WORKSPACE_ID, routineCount: 1, runCount: 4, previousPeriodCompared: true, durationMs: 0 },
    }]);
  });

  it.each<[string, AudiencePulseHistoryHorizon | null]>([
    ["run history began within it", horizon({ routineRunsRecordedFrom: new Date("2026-11-15T00:00:00.000Z") })],
    ["it is not known when run history began", horizon({ routineRunsRecordedFrom: null })],
    ["the workspace keeps conversations 45 days", horizon({ conversationRetentionDays: 45 })],
    ["the workspace is gone", null],
  ])("makes no comparison when %s", async (_, read) => {
    const reads: string[] = [];

    const section = (await readAudiencePulseRoutines({
      routineRuns: runSource({}, reads),
      routineCatalog: catalog(),
      historyHorizon: { async read() { return read; } },
      now: () => NOW,
    }, { workspaceId: WORKSPACE_ID, period: PERIOD }))?.section;

    expect(reads).toEqual(["current 2026-12-01T00:00:00.000Z", "entries booking"]);
    expect(section?.previousPeriod).toBeNull();
    expect(section?.routines[0]?.previous).toBeNull();
  });

  it("names only the routines the report lists", async () => {
    const requests: Array<{ routines: ReadonlyArray<{ routineId: string }> }> = [];
    const many = Array.from({ length: 25 }, (_, index) => ({
      routineId: `routine-${String(index).padStart(2, "0")}`,
      agentId: "agent-1",
      outcomes: outcomes({ complete: index + 1 }),
      revisionIds: [],
      ranWithoutRevision: false,
      steps: [],
    }));

    const section = (await readAudiencePulseRoutines({
      routineRuns: runSource({ async readPeriod() { return many; }, async readPeriodOutcomes() { return []; } }),
      routineCatalog: { async describe(input) { requests.push(input); return new Map(); } },
      historyHorizon: { async read() { return horizon(); } },
      now: () => NOW,
    }, { workspaceId: WORKSPACE_ID, period: PERIOD }))?.section;

    expect(requests[0]?.routines).toHaveLength(20);
    expect(requests[0]?.routines[0]?.routineId).toBe("routine-24");
    expect(section?.unlistedRoutineCount).toBe(5);
  });

  it("saves the report without routines when they cannot be read, and says so", async () => {
    const { entries, logger } = logs();

    const read = await readAudiencePulseRoutines({
      routineRuns: runSource({ async readPeriod() { throw new TypeError("connection reset"); } }),
      routineCatalog: catalog(),
      historyHorizon: { async read() { return horizon(); } },
      logger,
      now: () => NOW,
    }, { workspaceId: WORKSPACE_ID, period: PERIOD });

    expect(read).toBeNull();
    expect(entries).toEqual([{
      level: "warn",
      message: "audience_pulse_routines_read_failed",
      context: { workspaceId: WORKSPACE_ID, durationMs: 0, errorName: "TypeError" },
    }]);
  });
});

describe("listAudiencePulseRoutineStoppedRuns", () => {
  const section: AudiencePulseRoutinesSection = {
    totals: { started: 1, completed: 0, handedOff: 0, stuck: 0, declined: 0, dropped: 1, inProgress: 0, startedAfterNoAnswer: 0 },
    previousPeriod: null,
    routines: [{
      routineId: "booking",
      name: "Booking",
      inCurrentVersion: true,
      counts: { started: 1, completed: 0, handedOff: 0, stuck: 0, declined: 0, dropped: 1, inProgress: 0, startedAfterNoAnswer: 0 },
      previous: null,
      mostStoppedStepId: "ask_email",
      steps: [],
    }],
    unlistedRoutineCount: 0,
  };
  const entrySteps = { stepId: "ask_guests", versions: [{ revisionId: "rev-1", stepId: "welcome" }] };
  const COUNTS_READ_AT = "2026-12-30T23:59:00.000Z";
  const snapshot = (
    routines: AudiencePulseRoutinesSection | undefined,
    routineDrillDown: AudiencePulseSnapshotRecord["report"]["routineDrillDown"] | null = {
      asOf: COUNTS_READ_AT,
      entrySteps: [{ routineId: "booking", ...entrySteps }],
    },
  ): AudiencePulseSnapshotRecord => ({
    workspaceId: WORKSPACE_ID,
    revision: "revision-1",
    period: PERIOD,
    generatedAt: NOW,
    report: { generatedAt: NOW.toISOString(), routines, ...(routineDrillDown ? { routineDrillDown } : {}) } as AudiencePulseSnapshotRecord["report"],
    promptEvidenceRefs: [],
  });
  const input = { workspaceId: WORKSPACE_ID, routineId: "booking", reportGeneratedAt: NOW.toISOString(), offset: 0, limit: 2 };

  it("lists the stopped runs of a routine the saved report lists, from the report's period", async () => {
    const reads: unknown[] = [];
    const result = await listAudiencePulseRoutineStoppedRuns({
      snapshotStore: { async find() { return snapshot(section); } },
      routineRuns: {
        async listStoppedRuns(read) {
          reads.push(read);
          return {
            runs: [
              { conversationId: "c-1", stepId: "ask_email", outcome: "dropped", endedAt: new Date("2026-12-20T00:00:00.000Z") },
              { conversationId: "c-2", stepId: "ask_email", outcome: "stuck", endedAt: new Date("2026-12-10T00:00:00.000Z") },
            ],
            total: 3,
          };
        },
      },
    }, { ...input, stepId: "ask_email" });

    expect(reads).toEqual([{
      workspaceId: WORKSPACE_ID,
      routineId: "booking",
      // Where the report put the runs that never moved, and when it counted them.
      entrySteps,
      asOf: new Date(COUNTS_READ_AT),
      stepId: "ask_email",
      analysisStart: PERIOD.start,
      analysisEnd: PERIOD.end,
      offset: 0,
      limit: 2,
    }]);
    expect(result).toEqual({
      kind: "completed",
      page: {
        runs: [
          { conversationId: "c-1", stepId: "ask_email", outcome: "dropped", endedAt: "2026-12-20T00:00:00.000Z" },
          { conversationId: "c-2", stepId: "ask_email", outcome: "stuck", endedAt: "2026-12-10T00:00:00.000Z" },
        ],
        total: 3,
        nextOffset: 2,
      },
    });
  });

  it("refuses a report that changed and a routine the report does not list", async () => {
    const neverRead = { async listStoppedRuns(): Promise<never> { throw new Error("not read"); } };

    await expect(listAudiencePulseRoutineStoppedRuns({ snapshotStore: { async find() { return null; } }, routineRuns: neverRead }, input))
      .resolves.toEqual({ kind: "report_changed" });
    await expect(listAudiencePulseRoutineStoppedRuns(
      { snapshotStore: { async find() { return snapshot(section); } }, routineRuns: neverRead },
      { ...input, reportGeneratedAt: "2026-12-30T00:00:00.000Z" },
    )).resolves.toEqual({ kind: "report_changed" });
    await expect(listAudiencePulseRoutineStoppedRuns(
      { snapshotStore: { async find() { return snapshot(section); } }, routineRuns: neverRead },
      { ...input, routineId: "lead" },
    )).resolves.toEqual({ kind: "routine_not_in_report" });
    await expect(listAudiencePulseRoutineStoppedRuns(
      { snapshotStore: { async find() { return snapshot(undefined); } }, routineRuns: neverRead },
      input,
    )).resolves.toEqual({ kind: "routine_not_in_report" });
  });

  it("reads a report that kept no drill-down basis with no entry steps, as of when it was saved", async () => {
    const reads: Array<{ entrySteps: unknown; asOf: Date }> = [];

    await listAudiencePulseRoutineStoppedRuns({
      snapshotStore: { async find() { return snapshot(section, null); } },
      routineRuns: { async listStoppedRuns(read) { reads.push(read); return { runs: [], total: 0 }; } },
    }, input);

    expect(reads[0]).toMatchObject({ entrySteps: null, asOf: NOW });
  });

  it("ends the pages after the last run", async () => {
    const result = await listAudiencePulseRoutineStoppedRuns({
      snapshotStore: { async find() { return snapshot(section); } },
      routineRuns: {
        async listStoppedRuns() {
          return { runs: [{ conversationId: "c-3", stepId: "ask_email", outcome: "dropped", endedAt: new Date("2026-12-05T00:00:00.000Z") }], total: 3 };
        },
      },
    }, { ...input, offset: 2 });

    expect(result).toMatchObject({ kind: "completed", page: { total: 3, nextOffset: null } });
  });
});
