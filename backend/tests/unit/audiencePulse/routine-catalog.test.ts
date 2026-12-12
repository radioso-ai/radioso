import { describe, expect, it } from "vitest";

import {
  createAudiencePulseRoutineCatalog,
  type DescribedRoutine,
  type RoutineReleaseReader,
} from "../../../src/modules/audiencePulse/infra/routineCatalog.js";

const WORKSPACE_ID = "11111111-1111-1111-1111-111111111111";

const routine = (input: {
  name: string;
  steps: Array<{ id: string; label?: string; ordinal?: number }>;
  terminals?: string[];
  id?: string;
}): DescribedRoutine => ({
  id: input.id ?? "booking",
  name: input.name,
  steps: input.steps.map((step, index) => ({
    stableStepId: step.id,
    kind: "chat",
    instruction: `Do ${step.id}`,
    ordinal: step.ordinal ?? index,
    metadata: step.label ? { outlineLabel: step.label } : {},
  })) as DescribedRoutine["steps"],
  terminals: (input.terminals ?? ["done"]).map((id, ordinal) => ({ stableStepId: id, kind: "complete", ordinal })) as DescribedRoutine["terminals"],
});

const releasesOf = (
  currentRevisionId: string | null,
  routinesByRevision: Record<string, DescribedRoutine[]>,
  calls: unknown[] = [],
): RoutineReleaseReader => ({
  async readRoutineReleases(input) {
    calls.push(input);
    return { currentRevisionId, routinesByRevision: new Map(Object.entries(routinesByRevision)) };
  },
});

const request = (overrides: Partial<Parameters<ReturnType<typeof createAudiencePulseRoutineCatalog>["describe"]>[0]["routines"][number]> = {}) => ({
  routineId: "booking",
  agentId: "agent-1",
  revisionIds: ["rev-old"],
  ranWithoutRevision: false,
  stepIds: [],
  ...overrides,
});

const noLiveRoutines = { async findById() { throw new Error("not read"); } };

describe("Audience Pulse routine catalog", () => {
  const current = routine({
    name: "Table booking",
    steps: [
      { id: "confirm", ordinal: 2 },
      { id: "ask_guests", ordinal: 0 },
      { id: "ask_email", label: "Ask for email", ordinal: 1 },
    ],
  });
  const old = routine({ name: "Booking", steps: [{ id: "ask_guests" }, { id: "ask_phone", label: "Ask for phone" }] });

  it("names the routine and its steps from the published release, in authored order, the way the editor titles them", async () => {
    const catalog = createAudiencePulseRoutineCatalog({
      releases: releasesOf("rev-now", { "rev-now": [current], "rev-old": [old] }),
      liveRoutines: noLiveRoutines,
    });

    const described = await catalog.describe({ workspaceId: WORKSPACE_ID, routines: [request({ stepIds: ["ask_guests", "done"] })] });

    expect(described.get("booking")).toEqual({
      name: "Table booking",
      inCurrentVersion: true,
      steps: [
        { stepId: "ask_guests", label: "Ask Guests" },
        { stepId: "ask_email", label: "Ask for email" },
        { stepId: "confirm", label: "Confirm" },
      ],
      formerSteps: [],
      entrySteps: { stepId: "ask_guests", versions: [{ revisionId: "rev-old", stepId: "ask_guests" }] },
    });
  });

  it("says where each version its runs used starts, and names an entry the published release no longer has", async () => {
    const before = routine({ name: "Booking", steps: [{ id: "ask_guests", ordinal: 1 }, { id: "welcome", label: "Say hello", ordinal: 0 }] });
    const live = routine({ name: "Booking (draft)", steps: [{ id: "ask_dates", ordinal: 0 }, { id: "ask_guests", ordinal: 1 }] });
    const catalog = createAudiencePulseRoutineCatalog({
      releases: releasesOf("rev-now", { "rev-now": [current], "rev-before": [before], "rev-gone": [] }),
      liveRoutines: { async findById() { return live; } },
    });

    const described = await catalog.describe({
      workspaceId: WORKSPACE_ID,
      routines: [request({ revisionIds: ["rev-now", "rev-before", "rev-gone"], ranWithoutRevision: true, stepIds: ["ask_email"] })],
    });

    expect(described.get("booking")?.entrySteps).toEqual({
      // The published release's entry: a run on a release that no longer holds the routine started there too.
      stepId: "ask_guests",
      versions: [
        { revisionId: "rev-now", stepId: "ask_guests" },
        { revisionId: "rev-before", stepId: "welcome" },
        { revisionId: null, stepId: "ask_dates" },
      ],
    });
    // Every run reached its version's entry, so one the published release lacks is a former step without a walk.
    expect(described.get("booking")?.formerSteps).toEqual([
      { stepId: "welcome", label: "Say hello" },
      { stepId: "ask_dates", label: "Ask Dates" },
    ]);
  });

  it("names a step the published release no longer has from the release its runs used, and leaves endings out", async () => {
    const catalog = createAudiencePulseRoutineCatalog({
      releases: releasesOf("rev-now", { "rev-now": [current], "rev-old": [old] }),
      liveRoutines: noLiveRoutines,
    });

    const described = await catalog.describe({
      workspaceId: WORKSPACE_ID,
      routines: [request({ stepIds: ["ask_guests", "ask_phone", "done", "ask_fax_number"] })],
    });

    expect(described.get("booking")?.formerSteps).toEqual([
      { stepId: "ask_phone", label: "Ask for phone" },
      // Held by no release it read: a title made from its id.
      { stepId: "ask_fax_number", label: "Ask Fax Number" },
    ]);
  });

  it("takes a routine the published release no longer has from the latest release its runs used", async () => {
    const catalog = createAudiencePulseRoutineCatalog({
      releases: releasesOf("rev-now", { "rev-now": [], "rev-old": [old] }),
      liveRoutines: noLiveRoutines,
    });

    const described = await catalog.describe({ workspaceId: WORKSPACE_ID, routines: [request()] });

    expect(described.get("booking")).toMatchObject({
      name: "Booking",
      inCurrentVersion: false,
      steps: [{ stepId: "ask_guests", label: "Ask Guests" }, { stepId: "ask_phone", label: "Ask for phone" }],
    });
  });

  it("reads the live routine for runs pinned to no release", async () => {
    const live = routine({ name: "Booking (live)", steps: [{ id: "ask_guests" }, { id: "ask_dates", label: "Ask for dates" }] });
    const reads: Array<[string, string]> = [];
    const catalog = createAudiencePulseRoutineCatalog({
      releases: releasesOf(null, {}),
      liveRoutines: { async findById(agentId, id) { reads.push([agentId, id]); return live; } },
    });

    const described = await catalog.describe({
      workspaceId: WORKSPACE_ID,
      routines: [request({ revisionIds: [], ranWithoutRevision: true, stepIds: ["ask_dates"] })],
    });

    expect(reads).toEqual([["agent-1", "booking"]]);
    expect(described.get("booking")).toMatchObject({
      name: "Booking (live)",
      inCurrentVersion: false,
      steps: [{ stepId: "ask_guests", label: "Ask Guests" }, { stepId: "ask_dates", label: "Ask for dates" }],
      formerSteps: [],
    });
  });

  it("reads each agent's releases once for all of its routines", async () => {
    const calls: unknown[] = [];
    const lead = routine({ id: "lead", name: "Lead capture", steps: [{ id: "ask_name" }] });
    const catalog = createAudiencePulseRoutineCatalog({
      releases: releasesOf("rev-now", { "rev-now": [current, lead] }, calls),
      liveRoutines: noLiveRoutines,
    });

    const described = await catalog.describe({
      workspaceId: WORKSPACE_ID,
      routines: [request({ revisionIds: ["rev-a"] }), request({ routineId: "lead", revisionIds: ["rev-a", "rev-b"] })],
    });

    expect(calls).toEqual([{ workspaceId: WORKSPACE_ID, agentId: "agent-1", revisionIds: ["rev-a", "rev-b"], routineIds: ["booking", "lead"] }]);
    expect(described.get("lead")?.name).toBe("Lead capture");
  });

  it("names a routine no agent ran by its id, with its steps titled from their ids", async () => {
    const catalog = createAudiencePulseRoutineCatalog({ releases: releasesOf(null, {}), liveRoutines: noLiveRoutines });

    const described = await catalog.describe({
      workspaceId: WORKSPACE_ID,
      routines: [request({ agentId: null, revisionIds: [], stepIds: ["ask_guests"] })],
    });

    expect(described.get("booking")).toEqual({
      name: "booking",
      inCurrentVersion: false,
      steps: [],
      formerSteps: [{ stepId: "ask_guests", label: "Ask Guests" }],
      entrySteps: { stepId: null, versions: [] },
    });
  });
});
