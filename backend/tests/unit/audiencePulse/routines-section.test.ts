import { describe, expect, it } from "vitest";

import {
  AUDIENCE_PULSE_ROUTINE_LABEL_MAX_CHARACTERS,
  AUDIENCE_PULSE_ROUTINE_LIMIT,
  AUDIENCE_PULSE_ROUTINE_STEP_BUDGET,
  AUDIENCE_PULSE_ROUTINE_STEP_LIMIT,
  AUDIENCE_PULSE_SUMMARY_MAX_ROUTINES,
  audiencePulseRoutinesSectionSchema,
  buildAudiencePulseRoutinesSection,
  routineRunCounts,
  summaryRoutines,
  type AudiencePulseRoutineDescription,
  type AudiencePulseRoutineRunOutcomes,
  type AudiencePulseRoutineRunTally,
} from "../../../src/modules/audiencePulse/domain/routines.js";

const outcomes = (overrides: Partial<AudiencePulseRoutineRunOutcomes> = {}): AudiencePulseRoutineRunOutcomes => ({
  complete: 0, handoff: 0, action: 0, stuck: 0, consentDeclined: 0, abandoned: 0, open: 0, noAnswerStarts: 0, ...overrides,
});

const tally = (routineId: string, overrides: Partial<AudiencePulseRoutineRunTally> = {}): AudiencePulseRoutineRunTally => ({
  routineId,
  agentId: "agent-1",
  outcomes: outcomes({ complete: 1 }),
  revisionIds: [],
  ranWithoutRevision: false,
  steps: [],
  ...overrides,
});

const booking: AudiencePulseRoutineDescription = {
  name: "Booking",
  inCurrentVersion: true,
  steps: [
    { stepId: "ask_guests", label: "Ask for guests" },
    { stepId: "ask_email", label: "Ask for email" },
    { stepId: "confirm", label: "Confirm" },
  ],
  formerSteps: [{ stepId: "ask_phone", label: "Ask for phone" }],
  entrySteps: { stepId: "ask_guests", versions: [] },
};

const previousPeriod = { start: new Date("2026-06-01T00:00:00.000Z"), end: new Date("2026-07-01T00:00:00.000Z") };

describe("routine run buckets", () => {
  it("puts every run started in exactly one bucket, so they add up to started", () => {
    const counts = routineRunCounts(outcomes({
      complete: 20, handoff: 6, action: 1, stuck: 2, consentDeclined: 3, abandoned: 9, open: 3, noAnswerStarts: 4,
    }));

    expect(counts).toEqual({
      started: 44,
      completed: 27,
      handedOff: 6,
      stuck: 2,
      declined: 3,
      dropped: 9,
      inProgress: 3,
      startedAfterNoAnswer: 4,
    });
    expect(counts.completed + counts.stuck + counts.declined + counts.dropped + counts.inProgress).toBe(counts.started);
  });
});

describe("buildAudiencePulseRoutinesSection", () => {
  it("lists a routine's current steps in authored order with how many runs reached and stopped at each", () => {
    const section = buildAudiencePulseRoutinesSection({
      current: [tally("booking", {
        outcomes: outcomes({ complete: 5, abandoned: 3, stuck: 1 }),
        steps: [
          { stepId: "ask_email", reachedCount: 7, stoppedCount: 3 },
          { stepId: "ask_guests", reachedCount: 9, stoppedCount: 1 },
          { stepId: "done", reachedCount: 5, stoppedCount: 0 },
        ],
      })],
      previous: null,
      descriptions: new Map([["booking", booking]]),
      entryCounts: [],
    });

    const routine = section.routines[0];
    expect(routine.steps).toEqual([
      { stepId: "ask_guests", label: "Ask for guests", inCurrentVersion: true, reachedCount: 9, stoppedCount: 1 },
      { stepId: "ask_email", label: "Ask for email", inCurrentVersion: true, reachedCount: 7, stoppedCount: 3 },
      { stepId: "confirm", label: "Confirm", inCurrentVersion: true, reachedCount: 0, stoppedCount: 0 },
    ]);
    expect(routine.mostStoppedStepId).toBe("ask_email");
    expect(routine.previous).toBeNull();
    expect(section.previousPeriod).toBeNull();
  });

  it("counts every run on the entry step its version starts on, and a run that never moved as stopped there", () => {
    const section = buildAudiencePulseRoutinesSection({
      current: [tally("booking", {
        outcomes: outcomes({ complete: 2, abandoned: 4, stuck: 1 }),
        steps: [
          { stepId: "ask_email", reachedCount: 3, stoppedCount: 1 },
          // A run that came back to the entry step: its path holds it.
          { stepId: "ask_guests", reachedCount: 1, stoppedCount: 0 },
          { stepId: "done", reachedCount: 2, stoppedCount: 0 },
        ],
      })],
      previous: null,
      descriptions: new Map([["booking", { ...booking, formerSteps: [{ stepId: "welcome", label: "Say hello" }] }]]),
      entryCounts: [
        { routineId: "booking", stepId: "ask_guests", reachedCount: 6, stoppedCount: 3 },
        // The entry of an older release, which the current version no longer has.
        { routineId: "booking", stepId: "welcome", reachedCount: 1, stoppedCount: 1 },
      ],
    });

    const routine = section.routines[0];
    expect(routine.steps).toEqual([
      { stepId: "ask_guests", label: "Ask for guests", inCurrentVersion: true, reachedCount: 7, stoppedCount: 3 },
      { stepId: "ask_email", label: "Ask for email", inCurrentVersion: true, reachedCount: 3, stoppedCount: 1 },
      { stepId: "confirm", label: "Confirm", inCurrentVersion: true, reachedCount: 0, stoppedCount: 0 },
      { stepId: "welcome", label: "Say hello", inCurrentVersion: false, reachedCount: 1, stoppedCount: 1 },
    ]);
    expect(routine.mostStoppedStepId).toBe("ask_guests");
  });

  it("lists a step the current version no longer has after the current ones, by how many runs reached it", () => {
    const formerSteps = Array.from({ length: 4 }, (_, index) => ({ stepId: `old_${index}`, label: `Old ${index}` }));
    const section = buildAudiencePulseRoutinesSection({
      current: [tally("booking", {
        steps: formerSteps.map((step, index) => ({ stepId: step.stepId, reachedCount: index + 1, stoppedCount: 0 })),
      })],
      previous: null,
      descriptions: new Map([["booking", { ...booking, formerSteps: [...formerSteps, { stepId: "never_run", label: "Never run" }] }]]),
      entryCounts: [],
    });

    const steps = section.routines[0].steps;
    expect(steps.map((step) => step.stepId)).toEqual(["ask_guests", "ask_email", "confirm", "old_3", "old_2", "old_1", "old_0"]);
    expect(steps[3]).toEqual({ stepId: "old_3", label: "Old 3", inCurrentVersion: false, reachedCount: 4, stoppedCount: 0 });
  });

  it("lists at most a routine's first steps, but always the ones runs stopped at, in its order", () => {
    const many: AudiencePulseRoutineDescription = {
      ...booking,
      steps: Array.from({ length: AUDIENCE_PULSE_ROUTINE_STEP_LIMIT + 10 }, (_, index) => ({ stepId: `step_${index}`, label: `Step ${index}` })),
      formerSteps: [{ stepId: "old_reached", label: "Old reached" }, { stepId: "old_stopped", label: "Old stopped" }],
    };
    const late = `step_${AUDIENCE_PULSE_ROUTINE_STEP_LIMIT + 5}`;

    const section = buildAudiencePulseRoutinesSection({
      current: [tally("booking", {
        outcomes: outcomes({ abandoned: 5 }),
        steps: [
          { stepId: late, reachedCount: 5, stoppedCount: 3 },
          { stepId: "old_stopped", reachedCount: 2, stoppedCount: 2 },
          { stepId: "old_reached", reachedCount: 9, stoppedCount: 0 },
        ],
      })],
      previous: null,
      descriptions: new Map([["booking", many]]),
      entryCounts: [],
    });

    const listed = section.routines[0].steps.map((step) => step.stepId);
    expect(listed).toHaveLength(AUDIENCE_PULSE_ROUTINE_STEP_LIMIT);
    expect(listed.slice(0, 3)).toEqual(["step_0", "step_1", "step_2"]);
    // The steps runs stopped at displace the last of the first ones, and keep their place in the order.
    expect(listed.slice(-3)).toEqual([`step_${AUDIENCE_PULSE_ROUTINE_STEP_LIMIT - 3}`, late, "old_stopped"]);
    expect(listed).not.toContain("old_reached");
    expect(section.routines[0].mostStoppedStepId).toBe(late);
  });

  it("keeps the section's steps within one budget: where most runs stopped, then other stops, then the busiest routines' steps", () => {
    const routineIds = Array.from({ length: AUDIENCE_PULSE_ROUTINE_LIMIT }, (_, index) => `routine-${String(index).padStart(2, "0")}`);
    const current = routineIds.map((routineId, index) => tally(routineId, {
      // routine-00 is the busiest.
      outcomes: outcomes({ complete: 100 - index, abandoned: 6 }),
      steps: [
        { stepId: "step_30", reachedCount: 10, stoppedCount: 3 },
        { stepId: "step_20", reachedCount: 10, stoppedCount: 2 },
        { stepId: "step_10", reachedCount: 10, stoppedCount: 1 },
      ],
    }));
    const description: AudiencePulseRoutineDescription = {
      ...booking,
      steps: Array.from({ length: AUDIENCE_PULSE_ROUTINE_STEP_LIMIT }, (_, index) => ({ stepId: `step_${index}`, label: `Step ${index}` })),
      formerSteps: [],
    };

    const section = buildAudiencePulseRoutinesSection({
      current,
      previous: null,
      descriptions: new Map(routineIds.map((routineId) => [routineId, description])),
      entryCounts: [],
    });

    const listed = section.routines.map((routine) => routine.steps.map((step) => step.stepId));
    expect(listed.flat()).toHaveLength(AUDIENCE_PULSE_ROUTINE_STEP_BUDGET);
    // Every routine keeps the steps its runs stopped at, in authored order.
    for (const steps of listed) expect(steps.filter((stepId) => ["step_10", "step_20", "step_30"].includes(stepId))).toEqual(["step_10", "step_20", "step_30"]);
    // What is left goes to the busiest routines' steps in authored order.
    const spare = AUDIENCE_PULSE_ROUTINE_STEP_BUDGET - 3 * AUDIENCE_PULSE_ROUTINE_LIMIT;
    expect(listed[0]).toEqual(description.steps.slice(0, AUDIENCE_PULSE_ROUTINE_STEP_LIMIT).map((step) => step.stepId));
    expect(listed.at(-1)).toEqual(["step_10", "step_20", "step_30"]);
    expect(listed.flat()).toHaveLength(3 * AUDIENCE_PULSE_ROUTINE_LIMIT + spare);
    expect(section.routines.every((routine) => routine.mostStoppedStepId === "step_30")).toBe(true);
    expect(audiencePulseRoutinesSectionSchema.parse(section)).toEqual(section);
  });

  it("marks every step of a routine the current version no longer has", () => {
    const section = buildAudiencePulseRoutinesSection({
      current: [tally("booking")],
      previous: null,
      descriptions: new Map([["booking", { ...booking, inCurrentVersion: false }]]),
      entryCounts: [],
    });

    expect(section.routines[0].inCurrentVersion).toBe(false);
    expect(section.routines[0].steps.every((step) => !step.inCurrentVersion)).toBe(true);
  });

  it("names the step most runs stopped at, the earlier one on a tie, and none when no run stopped", () => {
    const tied = buildAudiencePulseRoutinesSection({
      current: [tally("booking", {
        steps: [
          { stepId: "ask_email", reachedCount: 4, stoppedCount: 2 },
          { stepId: "ask_guests", reachedCount: 4, stoppedCount: 2 },
        ],
      })],
      previous: null,
      descriptions: new Map([["booking", booking]]),
      entryCounts: [],
    });
    const none = buildAudiencePulseRoutinesSection({
      current: [tally("booking", { steps: [{ stepId: "ask_guests", reachedCount: 4, stoppedCount: 0 }] })],
      previous: null,
      descriptions: new Map([["booking", booking]]),
      entryCounts: [],
    });

    expect(tied.routines[0].mostStoppedStepId).toBe("ask_guests");
    expect(none.routines[0].mostStoppedStepId).toBeNull();
  });

  it("compares with the previous period, counting zero for a routine that did not run in it", () => {
    const section = buildAudiencePulseRoutinesSection({
      current: [
        tally("booking", { outcomes: outcomes({ complete: 4 }) }),
        tally("lead", { outcomes: outcomes({ abandoned: 2, noAnswerStarts: 1 }) }),
      ],
      previous: {
        period: previousPeriod,
        routines: [
          { routineId: "booking", outcomes: outcomes({ complete: 2, abandoned: 1 }) },
          { routineId: "retired", outcomes: outcomes({ complete: 3 }) },
        ],
      },
      descriptions: new Map(["booking", "lead", "retired"].map((routineId) => [routineId, booking])),
      entryCounts: [],
    });

    expect(section.routines.map((routine) => [routine.routineId, routine.counts.started, routine.previous?.started])).toEqual([
      ["booking", 4, 3],
      ["lead", 2, 0],
      ["retired", 0, 3],
    ]);
    expect(section.totals).toMatchObject({ started: 6, completed: 4, dropped: 2, startedAfterNoAnswer: 1 });
    expect(section.previousPeriod).toEqual({
      period: { start: "2026-06-01T00:00:00.000Z", end: "2026-07-01T00:00:00.000Z" },
      totals: expect.objectContaining({ started: 6, completed: 5, dropped: 1 }),
    });
  });

  it("lists the busiest routines only, with totals over every routine that ran", () => {
    const current = Array.from({ length: AUDIENCE_PULSE_ROUTINE_LIMIT + 3 }, (_, index) =>
      tally(`routine-${String(index).padStart(2, "0")}`, { outcomes: outcomes({ complete: index + 1 }) }));

    const section = buildAudiencePulseRoutinesSection({ current, previous: null, descriptions: new Map(), entryCounts: [] });

    expect(section.routines).toHaveLength(AUDIENCE_PULSE_ROUTINE_LIMIT);
    expect(section.routines[0].routineId).toBe(`routine-${AUDIENCE_PULSE_ROUTINE_LIMIT + 2}`);
    expect(section.unlistedRoutineCount).toBe(3);
    expect(section.totals.started).toBe(current.reduce((sum, _, index) => sum + index + 1, 0));
    expect(audiencePulseRoutinesSectionSchema.parse(section)).toEqual(section);
  });

  it("counts as unlisted only the routines that ran in the period, the ones its totals count", () => {
    const current = Array.from({ length: AUDIENCE_PULSE_ROUTINE_LIMIT + 2 }, (_, index) =>
      tally(`routine-${String(index).padStart(2, "0")}`, { outcomes: outcomes({ complete: index + 1 }) }));

    const section = buildAudiencePulseRoutinesSection({
      current,
      // Two more that ran only in the period before, and so sort after every one that ran in this one.
      previous: { period: previousPeriod, routines: [{ routineId: "retired-a", outcomes: outcomes({ complete: 3 }) }, { routineId: "retired-b", outcomes: outcomes({ complete: 1 }) }] },
      descriptions: new Map(),
      entryCounts: [],
    });

    expect(section.routines).toHaveLength(AUDIENCE_PULSE_ROUTINE_LIMIT);
    expect(section.unlistedRoutineCount).toBe(2);
  });

  it("keeps a routine's names and steps bounded however long its author made them", () => {
    const long: AudiencePulseRoutineDescription = {
      name: "R".repeat(500),
      inCurrentVersion: true,
      steps: Array.from({ length: AUDIENCE_PULSE_ROUTINE_STEP_LIMIT + 5 }, (_, index) => ({ stepId: `step_${index}`, label: "L".repeat(500) })),
      formerSteps: [],
      entrySteps: { stepId: "step_0", versions: [] },
    };

    const section = buildAudiencePulseRoutinesSection({ current: [tally("long")], previous: null, descriptions: new Map([["long", long]]), entryCounts: [] });
    const routine = section.routines[0];

    expect(routine.name).toHaveLength(AUDIENCE_PULSE_ROUTINE_LABEL_MAX_CHARACTERS);
    expect(routine.name?.endsWith("…")).toBe(true);
    expect(routine.steps).toHaveLength(AUDIENCE_PULSE_ROUTINE_STEP_LIMIT);
    expect(routine.steps.at(-1)?.stepId).toBe(`step_${AUDIENCE_PULSE_ROUTINE_STEP_LIMIT - 1}`);
    expect(routine.steps[0].label).toHaveLength(AUDIENCE_PULSE_ROUTINE_LABEL_MAX_CHARACTERS);
    expect(audiencePulseRoutinesSectionSchema.parse(section)).toEqual(section);
  });

  it("lists a routine no version of which could be read unnamed while it ran, and not at all once it stopped running", () => {
    const unnamed: AudiencePulseRoutineDescription = {
      name: null,
      inCurrentVersion: false,
      steps: [],
      formerSteps: [],
      entrySteps: { stepId: null, versions: [] },
    };
    const section = buildAudiencePulseRoutinesSection({
      current: [tally("ran-unnamed")],
      previous: {
        period: previousPeriod,
        routines: [
          { routineId: "gone-unnamed", outcomes: outcomes({ complete: 4 }) },
          { routineId: "gone-named", outcomes: outcomes({ complete: 2 }) },
        ],
      },
      descriptions: new Map([["ran-unnamed", unnamed], ["gone-unnamed", unnamed], ["gone-named", booking]]),
      entryCounts: [],
    });

    expect(section.routines.map((routine) => [routine.routineId, routine.name])).toEqual([
      ["ran-unnamed", null],
      ["gone-named", "Booking"],
    ]);
    expect(section.routines[0]).toMatchObject({ inCurrentVersion: false, steps: [] });
    // A routine with no description at all is one no version of which could be read.
    expect(buildAudiencePulseRoutinesSection({ current: [tally("booking")], previous: null, descriptions: new Map(), entryCounts: [] })
      .routines[0]).toMatchObject({ routineId: "booking", name: null });
  });
});

describe("summaryRoutines", () => {
  it("gives the summary call the busiest routines that ran, with the step most runs stopped at", () => {
    const current = Array.from({ length: AUDIENCE_PULSE_SUMMARY_MAX_ROUTINES + 1 }, (_, index) =>
      tally(`routine-${index}`, { outcomes: outcomes({ complete: 10 - index, abandoned: 1 }), steps: [{ stepId: "ask_email", reachedCount: 1, stoppedCount: 1 }] }));
    const section = buildAudiencePulseRoutinesSection({
      current,
      previous: null,
      descriptions: new Map(current.map((item) => [item.routineId, { ...booking, name: `Routine ${item.routineId}` }])),
      entryCounts: [],
    });

    const input = summaryRoutines(section);

    expect(input?.routines).toHaveLength(AUDIENCE_PULSE_SUMMARY_MAX_ROUTINES);
    expect(input?.routines[0]).toEqual({ name: "Routine routine-0", counts: section.routines[0].counts, mostStoppedStep: "Ask for email" });
    expect(input?.totals).toEqual(section.totals);
  });

  it("names to the summary call only the routines it can name", () => {
    const section = buildAudiencePulseRoutinesSection({
      current: [tally("unnamed", { outcomes: outcomes({ complete: 9 }) }), tally("booking")],
      previous: null,
      descriptions: new Map([["booking", booking]]),
      entryCounts: [],
    });

    expect(summaryRoutines(section)?.routines.map((routine) => routine.name)).toEqual(["Booking"]);
    expect(summaryRoutines(section)?.totals.started).toBe(10);
  });

  it("gives nothing when no routine started in the period", () => {
    const section = buildAudiencePulseRoutinesSection({
      current: [],
      previous: { period: previousPeriod, routines: [{ routineId: "booking", outcomes: outcomes({ complete: 3 }) }] },
      descriptions: new Map(),
      entryCounts: [],
    });

    expect(summaryRoutines(section)).toBeUndefined();
    expect(summaryRoutines(null)).toBeUndefined();
  });
});
