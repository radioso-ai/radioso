import { describe, expect, it, vi } from "vitest";

import type { BriefSlotRecord } from "../../../src/modules/onboarding/contracts/briefs.js";
import type {
  JobDescriptionAgentState,
  JobDescriptionMembers,
  JobDescriptionSigning,
  JobDescriptionUnitOfWork,
} from "../../../src/modules/onboarding/contracts/jobDescription.js";
import {
  composeInstruction,
  jobDescriptionStaleReason,
  jobDescriptionToken,
  planSigning,
  readJobDescription,
} from "../../../src/modules/onboarding/domain/jobDescription.js";
import { JobDescriptionService } from "../../../src/modules/onboarding/jobDescription.js";
import { PURPOSE_MAX_LENGTH, VOICE_ADJUSTMENT_MAX_LENGTH, VOICE_LINE_MAX_LENGTH, VOICE_STYLE_MAX_LENGTH, type SlotKey } from "../../../src/modules/onboarding/contracts/slots.js";
import { InMemoryBriefStore } from "../../support/inMemoryOnboarding.js";

const WORKSPACE = "6f1c2a8e-0b7d-4c55-9a3e-1d2f3a4b5c6d";
const AGENT = "0c9b8a7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
const OPERATOR = "3a2b1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d";
const ACCOUNT = "5c4b3a2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d";
const PROPOSAL = "8e7d6c5b-4a3f-4e2d-9c1b-0a9f8e7d6c5b";
const PAGE_DOC = "4e3d2c1b-0a9f-4e8d-8c7b-6a5f4e3d2c1b";

const voice = (label: string) => ({
  label,
  line: `${label}: plain words, short sentences.`,
  style: "Speaks like the front desk on a quiet morning: friendly, brief, and exact about times.",
  greeting: "Hello, I'm Mira from Stillwater Retreat. What can I help you with?",
  sample: "Yes, there is free parking behind the main house.",
  sourceRef: { kind: "page" as const, documentId: PAGE_DOC, url: "https://stillwater.example/arrival" },
});

const routineDraft = {
  name: "change-booking",
  enabled: true,
  activation: { triggerDescription: "A guest wants to change a booking", gateRef: null, priority: 0, reentryMode: "once_per_conversation" as const },
  slots: [],
  steps: [{ stableStepId: "ask", kind: "chat" as const, toolRef: null, instruction: "Ask for the booking reference.", ordinal: 0, metadata: {} }],
  transitions: [],
  terminals: [{ stableStepId: "end", kind: "complete" as const, instruction: null, ordinal: 0 }],
};

const signedSlots = (overrides: Partial<Record<SlotKey, Partial<BriefSlotRecord>>> = {}): BriefSlotRecord[] => {
  const at = new Date("2026-12-16T10:00:00Z");
  const slot = (key: SlotKey, value: unknown, origin: BriefSlotRecord["origin"], status: BriefSlotRecord["status"]): BriefSlotRecord =>
    ({ key, value, origin, status, sourceRef: null, updatedAt: at, ...overrides[key] });
  return [
    slot("business_name", { text: "Stillwater Retreat", confidence: "high" }, "source", "proposed"),
    slot("procedure", { text: "Ask for the booking reference and the new dates, then pass it to Maya." }, "operator", "settled"),
    slot("purpose", { text: "The assistant answers guests' questions about stays at Stillwater Retreat and takes booking changes for the team." }, "generated", "proposed"),
    slot("routine", { draft: routineDraft, origin: "drafted", validation: { ok: true, diagnostics: [] } }, "generated", "proposed"),
    slot("never_list", {
      items: [
        { itemKey: "directive-1", directive: { name: "No price promises", condition: { kind: "always" }, action: "Never confirm a price; point to the booking page." }, origin: "generated", kept: true },
        { itemKey: "directive-2", directive: { name: "No medical advice", condition: { kind: "always" }, action: "Never give medical advice." }, origin: "generated", kept: false },
        { itemKey: "directive-3", directive: { name: "No refunds", condition: { kind: "always" }, action: "Never agree to a refund." }, origin: "generated", kept: true },
      ],
    }, "generated", "proposed"),
    slot("voice_options", { voices: [voice("Warm"), voice("Brisk"), voice("Formal")], names: [{ text: "Mira", reason: "Short and easy to say." }], noVoiceInSource: false }, "generated", "proposed"),
    slot("notes", { items: [{ text: "Check-in is from 3 pm.", origin: "operator" }] }, "operator", "settled"),
  ];
};

const brief = { id: "1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e", version: 7, agentLanguage: "en", operatorLanguage: "en", signedAt: null };
const members = { draftGeneration: 3, name: "Assistant", updatedAt: new Date("2026-12-16T09:00:00Z"), directiveNames: [], routineNames: [] };
const agent = { name: "Assistant", assistantDefaultLocale: null, published: false, members };

const ready = (slots = signedSlots()) => {
  const draft = readJobDescription({ brief, slots, agent });
  if (draft.state !== "ready") throw new Error(`expected a ready job description, got ${draft.state}`);
  return draft;
};

describe("the job description's items", () => {
  it("lists every item with its lifecycle, and only greeting, rules, routine and notes can be unticked", () => {
    const { payload } = ready();

    expect(payload).toMatchObject({ name: "Stillwater Retreat", briefId: brief.id, briefVersion: 7, presentation: { agentPublished: false } });
    expect(payload.summary).toContain("Stillwater Retreat");
    expect(payload.items.map(({ itemKey, kind, lifecycle, excludable }) => ({ itemKey, kind, lifecycle, excludable }))).toEqual([
      { itemKey: "name", kind: "name", lifecycle: "live", excludable: false },
      { itemKey: "ai_disclosure", kind: "ai_disclosure", lifecycle: "fixed", excludable: false },
      { itemKey: "instruction", kind: "instruction", lifecycle: "draft", excludable: false },
      { itemKey: "greeting", kind: "greeting", lifecycle: "draft", excludable: true },
      { itemKey: "language", kind: "language", lifecycle: "live", excludable: false },
      { itemKey: "rule:directive-1", kind: "rule", lifecycle: "draft", excludable: true },
      { itemKey: "rule:directive-3", kind: "rule", lifecycle: "draft", excludable: true },
      { itemKey: "routine", kind: "routine", lifecycle: "draft", excludable: true },
      { itemKey: "notes", kind: "notes", lifecycle: "live", excludable: true },
      { itemKey: "hand_off", kind: "hand_off", lifecycle: "fixed", excludable: false },
    ]);
  });

  it("words the hand-off by where notices go and whether a test proved it, never by a URL", () => {
    const checkedAt = new Date("2026-12-21T10:00:00Z");
    const withHandOff = (handOff: { places: string[]; tested: boolean }) => {
      const draft = readJobDescription({ brief, slots: signedSlots(), agent, handOff: { ...handOff, checkedAt } });
      if (draft.state !== "ready") throw new Error(draft.state);
      return draft.payload.items.find((entry) => entry.kind === "hand_off");
    };
    expect(withHandOff({ places: ["maya@stillwater.example", "hooks.stillwater.example"], tested: true })).toMatchObject({
      line: "maya@stillwater.example, hooks.stillwater.example", handOffTested: true, handOffCheckedAt: "2026-12-21T10:00:00.000Z",
    });
    expect(withHandOff({ places: [], tested: false })).toMatchObject({ line: null, handOffTested: false });
    // A reading that is not for display carries no claim about the hand-off.
    expect(ready().payload.items.find((entry) => entry.kind === "hand_off")).not.toHaveProperty("handOffTested");
  });

  it("words a rule by what it says, never by the machine name of its directive", () => {
    const { payload } = ready();
    const rules = payload.items.filter((item) => item.kind === "rule");
    expect(rules.map((item) => item.line)).toEqual(["Never confirm a price; point to the booking page.", "Never agree to a refund."]);
  });

  it("takes the first voice and the business name as assumed when the operator chose neither", () => {
    const { payload } = ready();
    expect(payload.items.find((item) => item.itemKey === "name")).toMatchObject({ line: "Stillwater Retreat", origin: "assumed" });
    expect(payload.items.find((item) => item.itemKey === "greeting")).toMatchObject({ exactText: voice("Warm").greeting, origin: "assumed" });
  });

  it("uses the operator's chosen name and voice, with their adjustment in the instruction", () => {
    const chosen = [
      ...signedSlots(),
      { key: "name", value: { text: "Mira" }, origin: "operator_choice", status: "settled", sourceRef: null, updatedAt: new Date() },
      { key: "voice", value: { index: 1, ...voice("Brisk"), adjustment: "Always say good morning.", greetingKept: true }, origin: "operator_choice", status: "settled", sourceRef: null, updatedAt: new Date() },
    ] satisfies BriefSlotRecord[];
    const { payload } = ready(chosen);
    expect(payload.name).toBe("Mira");
    const instruction = payload.items.find((item) => item.itemKey === "instruction")?.exactText ?? "";
    expect(instruction).toContain("Brisk: plain words");
    expect(instruction.endsWith("Always say good morning.")).toBe(true);
  });

  it("waits for the procedure, then the drafting, then the voices", () => {
    expect(readJobDescription({ brief, slots: signedSlots().filter((slot) => slot.key === "business_name"), agent })).toEqual({ state: "not_ready", waitingFor: ["procedure", "identity_options"] });
    const drafting = signedSlots().filter((slot) => !["routine", "purpose"].includes(slot.key));
    expect(readJobDescription({ brief, slots: drafting, agent })).toEqual({ state: "not_ready", waitingFor: ["assemble"] });
    const gaveUp = signedSlots({ purpose: { value: {}, status: "skipped" } });
    expect(readJobDescription({ brief, slots: gaveUp, agent })).toEqual({ state: "not_ready", waitingFor: ["purpose_missing"] });
  });

  it("treats a skipped procedure as answered, and waits for the drafting that follows it", () => {
    const skippedProcedure = { procedure: { value: {}, origin: "operator", status: "skipped" } } satisfies Partial<Record<SlotKey, Partial<BriefSlotRecord>>>;
    const drafting = signedSlots(skippedProcedure).filter((slot) => !["routine", "never_list", "purpose"].includes(slot.key));
    expect(readJobDescription({ brief, slots: drafting, agent })).toEqual({ state: "not_ready", waitingFor: ["assemble"] });

    const drafted = ready(signedSlots(skippedProcedure));
    expect(drafted.payload.items.map((entry) => entry.itemKey)).toContain("routine");
  });

  it("says whether a routine for taking a message was drafted, so the card can say when none was", () => {
    expect(ready().payload.presentation.routineDrafted).toBe(true);
    const noRoutine = signedSlots({ routine: { value: {}, origin: "generated", status: "skipped" } });
    const { payload } = ready(noRoutine);
    expect(payload.presentation.routineDrafted).toBe(false);
    expect(payload.items.map((entry) => entry.itemKey)).not.toContain("routine");
  });

  it("goes on without voices once the options were skipped, with no greeting and the business's name", () => {
    const skipped = signedSlots({ voice_options: { value: { skipReason: "nothing_to_suggest_from" }, status: "skipped" } });
    const { payload } = ready(skipped);

    expect(payload.name).toBe("Stillwater Retreat");
    expect(payload.items.map((entry) => entry.itemKey)).not.toContain("greeting");
    expect(payload.items.find((entry) => entry.itemKey === "instruction")?.exactText).toBe("The assistant answers guests' questions about stays at Stillwater Retreat and takes booking changes for the team.");
  });

  it("offers no greeting the operator unticked, or one the exact-content rules would refuse", () => {
    const unticked = [
      ...signedSlots(),
      { key: "voice", value: { index: 0, ...voice("Warm"), adjustment: null, greetingKept: false }, origin: "operator_choice", status: "settled", sourceRef: null, updatedAt: new Date() },
    ] satisfies BriefSlotRecord[];
    expect(ready(unticked).payload.items.map((entry) => entry.itemKey)).not.toContain("greeting");

    const unknownReference = signedSlots({ voice_options: { value: { voices: [{ ...voice("Warm"), greeting: "Hello {{visitor.name}}, welcome." }], names: [{ text: "Mira", reason: "Short." }], noVoiceInSource: false } } });
    const { payload, content } = ready(unknownReference);
    expect(payload.items.map((entry) => entry.itemKey)).not.toContain("greeting");
    expect(content.greeting).toBeNull();
  });

  it("marks a rule or routine whose name the agent already has, and signing leaves it out", () => {
    const draft = readJobDescription({ brief, slots: signedSlots(), agent: { ...agent, members: { ...members, directiveNames: ["No refunds"], routineNames: ["change-booking"] } } });
    if (draft.state !== "ready") throw new Error(draft.state);

    expect(draft.payload.items.filter((entry) => entry.nameTaken).map((entry) => entry.itemKey)).toEqual(["rule:directive-3", "routine"]);
    const plan = planSigning(draft.content, []);
    if (plan.outcome !== "planned") throw new Error(plan.reason);
    expect(plan.writes.directives.map((entry) => entry.itemKey)).toEqual(["directive-1"]);
    expect(plan.writes.routine).toBeNull();
    expect(plan.writes.slotWrites.map((entry) => entry.key)).not.toContain("never_list");
  });

  it("reads a stored language's name as its tag, so English material signs as en with its greeting", () => {
    const named: BriefSlotRecord[] = [...signedSlots(), { key: "agent_language", value: { tag: "English" }, origin: "source", status: "proposed", sourceRef: null, updatedAt: new Date() }];
    const draft = readJobDescription({ brief: { ...brief, agentLanguage: "English", operatorLanguage: "de-at" }, slots: named, agent });
    if (draft.state !== "ready") throw new Error(draft.state);

    expect(draft.content.language).toBe("en");
    expect(draft.payload.items.map((entry) => entry.itemKey)).toContain("greeting");
    const plan = planSigning(draft.content, []);
    if (plan.outcome !== "planned") throw new Error(plan.reason);
    expect(plan.writes.assistantDefaultLocale).toBe("en");
  });

  it("reads a stored language that names no language past, to the operator's, so the greeting stays and signing writes a tag", () => {
    const garbled: BriefSlotRecord[] = [...signedSlots(), { key: "agent_language", value: { tag: "the material's" }, origin: "source", status: "proposed", sourceRef: null, updatedAt: new Date() }];
    const draft = readJobDescription({ brief: { ...brief, agentLanguage: "the material's", operatorLanguage: "de-at" }, slots: garbled, agent });
    if (draft.state !== "ready") throw new Error(draft.state);

    expect(draft.content.language).toBe("de-AT");
    expect(draft.payload.items.map((entry) => entry.itemKey)).toContain("greeting");
    // Nothing on the brief names a language, so the greeting still has one to be checked in.
    const unknown = readJobDescription({ brief: { ...brief, agentLanguage: null, operatorLanguage: null }, slots: signedSlots(), agent });
    if (unknown.state !== "ready") throw new Error(unknown.state);
    expect(unknown.payload.items.map((entry) => entry.itemKey)).toContain("greeting");
  });

  it("answers signed once the brief is signed", () => {
    expect(readJobDescription({ brief: { ...brief, signedAt: new Date() }, slots: signedSlots(), agent })).toEqual({ state: "signed" });
  });
});

describe("the instruction's budget", () => {
  it("joins purpose, voice and adjustment with blank lines and stays under the agent's 2,000 characters", () => {
    const longest = composeInstruction({
      purpose: "p".repeat(PURPOSE_MAX_LENGTH),
      voice: { line: "l".repeat(VOICE_LINE_MAX_LENGTH), style: "s".repeat(VOICE_STYLE_MAX_LENGTH) },
      adjustment: "a".repeat(VOICE_ADJUSTMENT_MAX_LENGTH),
    });
    expect(longest.split("\n\n").map((part) => part.length)).toEqual([600, 800, 300]);
    expect(longest.length).toBeLessThanOrEqual(2000);
    expect(composeInstruction({ purpose: "Answers guests.", voice: null, adjustment: null })).toBe("Answers guests.");
  });
});

describe("the version token", () => {
  const members = (overrides: { brief?: Partial<JobDescriptionMembers["brief"]>; agent?: Partial<JobDescriptionMembers["agent"]> } = {}): JobDescriptionMembers => ({
    brief: { id: brief.id, version: 7, agentLanguage: "en", ...overrides.brief },
    agent: { draftGeneration: 4, name: "Mira", updatedAt: new Date("2026-12-16T10:00:00.123Z"), directiveNames: ["A"], routineNames: ["R"], ...overrides.agent },
  });
  const signed = jobDescriptionToken(members());

  it("names the member that moved, never a value", () => {
    expect(jobDescriptionStaleReason(signed, jobDescriptionToken(members()))).toBeNull();
    expect(jobDescriptionStaleReason(signed, jobDescriptionToken(members({ brief: { version: 8 } })))).toBe("brief_changed");
    expect(jobDescriptionStaleReason(signed, jobDescriptionToken(members({ agent: { draftGeneration: 5 } })))).toBe("agent_draft_changed");
    expect(jobDescriptionStaleReason(signed, jobDescriptionToken(members({ agent: { directiveNames: ["A", "B"] } })))).toBe("agent_draft_changed");
    expect(jobDescriptionStaleReason(signed, jobDescriptionToken(members({ agent: { updatedAt: new Date("2026-12-16T10:00:01Z") } })))).toBe("agent_changed");
    expect(jobDescriptionStaleReason(signed, jobDescriptionToken(members({ agent: { name: "Ada" } })))).toBe("agent_changed");
    expect(jobDescriptionStaleReason("not-a-token", signed)).toBe("brief_changed");
  });

  it("does not depend on the order the agent's names are read in", () => {
    expect(jobDescriptionToken(members({ agent: { directiveNames: ["B", "A"] } }))).toBe(jobDescriptionToken(members({ agent: { directiveNames: ["A", "B"] } })));
  });
});

describe("signing with unticked items", () => {
  it("writes everything kept, settles the assumed choices, and leaves the unticked items declined", () => {
    const draft = ready();
    const plan = planSigning(draft.content, ["rule:directive-3", "routine", "greeting", "notes"]);
    if (plan.outcome !== "planned") throw new Error(plan.reason);

    expect(plan.writes).toMatchObject({ name: "Stillwater Retreat", assistantDefaultLocale: "en", greeting: null, routine: null, setupPurpose: expect.stringContaining("Stillwater") });
    expect(plan.writes.directives.map((entry) => entry.itemKey)).toEqual(["directive-1"]);
    expect(plan.notes).toBe(false);
    const write = (key: string) => plan.writes.slotWrites.find((entry) => entry.key === key);
    expect(write("routine")).toMatchObject({ status: "declined" });
    expect(write("notes")).toMatchObject({ status: "declined" });
    expect(write("never_list")).toMatchObject({ status: "settled", origin: "operator_kept" });
    expect((write("never_list")?.value as { items: { itemKey: string; kept: boolean }[] }).items.map((item) => [item.itemKey, item.kept])).toEqual([["directive-1", true], ["directive-2", false], ["directive-3", false]]);
    expect(write("voice")).toMatchObject({ origin: "assumed", status: "settled", value: { index: 0, greetingKept: false } });
    expect(write("name")).toMatchObject({ origin: "assumed", status: "settled", value: { text: "Stillwater Retreat" } });
  });

  it("declines the never list when no rule is kept", () => {
    const plan = planSigning(ready().content, ["rule:directive-1", "rule:directive-3"]);
    if (plan.outcome !== "planned") throw new Error(plan.reason);
    expect(plan.writes.slotWrites.find((entry) => entry.key === "never_list")).toMatchObject({ status: "declined" });
  });

  it("refuses an item it does not hold, and one that cannot be unticked", () => {
    expect(planSigning(ready().content, ["rule:directive-9"])).toEqual({ outcome: "refused", reason: "unknown_item" });
    expect(planSigning(ready().content, ["name"])).toEqual({ outcome: "refused", reason: "item_not_excludable" });
    expect(planSigning(ready().content, ["ai_disclosure"])).toEqual({ outcome: "refused", reason: "item_not_excludable" });
  });
});

describe("JobDescriptionService", () => {
  const agentState = (overrides: Partial<JobDescriptionAgentState["members"]> = {}): JobDescriptionAgentState => ({
    name: "Assistant",
    assistantDefaultLocale: null,
    published: false,
    members: { ...members, ...overrides },
  });

  const world = async () => {
    const briefs = new InMemoryBriefStore();
    const { brief: record } = await briefs.findOrCreate({ workspaceId: WORKSPACE, agentId: AGENT, operatorUserId: OPERATOR, operatorLanguage: "en" });
    await briefs.setAgentLanguage({ briefId: record.id, tag: "en" });
    for (const slot of signedSlots()) {
      await briefs.writeSlot({ briefId: record.id, key: slot.key as SlotKey, value: slot.value, origin: slot.origin, status: slot.status, sourceRef: null });
    }
    let state = agentState();
    const agents = { read: vi.fn(async () => state) };
    const signings: JobDescriptionSigning[] = [];
    const unitOfWork: JobDescriptionUnitOfWork = {
      sign: vi.fn(async (input: JobDescriptionSigning) => {
        signings.push(input);
        const current = briefs.briefs.get(input.briefId);
        const reason = input.staleReason({ brief: { id: input.briefId, version: current?.version ?? 0, agentLanguage: current?.agentLanguage ?? null }, agent: state.members });
        return reason ? { outcome: "stale" as const, reason } : { outcome: "signed" as const, directiveIds: ["d1", "d3"], routineId: "r1" };
      }),
    };
    const telemetry = { emit: vi.fn(async () => null) };
    const logger = { warn: vi.fn() };
    const handOff = { read: vi.fn(async () => ({ places: ["maya@stillwater.example"], tested: true, checkedAt: new Date("2026-12-21T10:00:00Z") })) };
    const service = new JobDescriptionService({ briefs, agents, unitOfWork, telemetry, handOff, logger });
    const setAgent = (overrides: Partial<JobDescriptionAgentState["members"]>) => { state = agentState(overrides); };
    return { briefs, brief: record, service, unitOfWork, signings, telemetry, setAgent, handOff, logger };
  };

  const apply = (w: Awaited<ReturnType<typeof world>>, versionToken: string, excludedItemKeys: string[] = []) =>
    w.service.apply({ workspaceId: WORKSPACE, briefId: w.brief.id, versionToken, excludedItemKeys, proposalId: PROPOSAL, accountId: ACCOUNT, operatorUserId: OPERATOR });

  it("drafts the payload with the token the brief and the agent stand at", async () => {
    const w = await world();
    const draft = await w.service.draft({ workspaceId: WORKSPACE, briefId: w.brief.id });
    if (draft.state !== "ready") throw new Error(draft.state);
    expect(draft.versionToken).toBe(await w.service.versionToken({ workspaceId: WORKSPACE, briefId: w.brief.id }));
  });

  it("shows where notices go on a draft only, and never lets it move the token or hold up a signing", async () => {
    const w = await world();
    const draft = await w.service.draft({ workspaceId: WORKSPACE, briefId: w.brief.id }, { forDisplay: true });
    if (draft.state !== "ready") throw new Error(draft.state);
    expect(draft.payload.items.find((entry) => entry.kind === "hand_off")).toMatchObject({ line: "maya@stillwater.example", handOffTested: true });
    expect(w.handOff.read).toHaveBeenCalledTimes(1);
    await w.service.versionToken({ workspaceId: WORKSPACE, briefId: w.brief.id });
    await apply(w, draft.versionToken);
    expect(w.handOff.read).toHaveBeenCalledTimes(1);
  });

  it("reads the hand-off only for a draft that is ready and shown, never for the context reads", async () => {
    const w = await world();
    await w.service.draft({ workspaceId: WORKSPACE, briefId: w.brief.id });
    expect(w.handOff.read).not.toHaveBeenCalled();
    await w.service.draft({ workspaceId: WORKSPACE, briefId: w.brief.id }, { forDisplay: true });
    expect(w.handOff.read).toHaveBeenCalledTimes(1);
    // A description that is not ready (here: already signed) is not shown, so nothing is read for it.
    w.briefs.briefs.set(w.brief.id, { ...w.briefs.briefs.get(w.brief.id)!, signedAt: new Date() });
    expect((await w.service.draft({ workspaceId: WORKSPACE, briefId: w.brief.id }, { forDisplay: true })).state).toBe("signed");
    expect(w.handOff.read).toHaveBeenCalledTimes(1);
  });

  it("leaves the hand-off line out and logs without text when the hand-off cannot be read", async () => {
    const w = await world();
    w.handOff.read.mockRejectedValueOnce(new TypeError("resolver down for maya@stillwater.example"));
    const draft = await w.service.draft({ workspaceId: WORKSPACE, briefId: w.brief.id }, { forDisplay: true });
    if (draft.state !== "ready") throw new Error(draft.state);
    expect(draft.payload.items.find((entry) => entry.kind === "hand_off")).toMatchObject({ line: null });
    expect(draft.payload.items.find((entry) => entry.kind === "hand_off")).not.toHaveProperty("handOffTested");
    expect(w.logger.warn).toHaveBeenCalledWith(expect.objectContaining({ errorClass: "TypeError" }), "onboarding_job_description_hand_off_unavailable");
    expect(JSON.stringify(w.logger.warn.mock.calls)).not.toContain("maya@");
  });

  it("goes stale when a slot is edited after the proposal", async () => {
    const w = await world();
    const draft = await w.service.draft({ workspaceId: WORKSPACE, briefId: w.brief.id });
    if (draft.state !== "ready") throw new Error(draft.state);
    await w.briefs.writeSlot({ briefId: w.brief.id, key: "procedure", value: { text: "Take the new dates and pass them on." }, origin: "operator", status: "settled", sourceRef: null });

    expect(await w.service.versionToken({ workspaceId: WORKSPACE, briefId: w.brief.id })).not.toBe(draft.versionToken);
    await expect(apply(w, draft.versionToken)).resolves.toEqual({ outcome: "stale", reason: "brief_changed" });
    expect(w.unitOfWork.sign).not.toHaveBeenCalled();
  });

  it("goes stale with the agent member that moved", async () => {
    const w = await world();
    const draft = await w.service.draft({ workspaceId: WORKSPACE, briefId: w.brief.id });
    if (draft.state !== "ready") throw new Error(draft.state);
    w.setAgent({ draftGeneration: 4 });
    await expect(apply(w, draft.versionToken)).resolves.toEqual({ outcome: "stale", reason: "agent_draft_changed" });
  });

  it("signs once, with the excluded keys on its ref, the notes job, and content-free telemetry", async () => {
    const w = await world();
    const draft = await w.service.draft({ workspaceId: WORKSPACE, briefId: w.brief.id });
    if (draft.state !== "ready") throw new Error(draft.state);

    await expect(apply(w, draft.versionToken, ["routine"])).resolves.toEqual({
      outcome: "applied",
      appliedRef: { briefId: w.brief.id, agentId: AGENT, directiveIds: ["d1", "d3"], routineId: "r1", excludedItemKeys: ["routine"], notesQueued: true },
    });
    const [signing] = w.signings;
    expect(signing).toMatchObject({ workspaceId: WORKSPACE, agentId: AGENT, expectedBriefVersion: w.briefs.briefs.get(w.brief.id)?.version, proposalId: PROPOSAL, signedByUserId: OPERATOR, accountId: ACCOUNT });
    expect(signing?.notesJob).toMatchObject({ kind: "onboarding.notes_ingest", payload: { workspaceId: WORKSPACE, briefId: w.brief.id } });
    expect(w.telemetry.emit).toHaveBeenCalledWith(expect.objectContaining({
      eventType: "onboarding.bundle_applied",
      metadata: { briefId: w.brief.id, agentId: AGENT, itemsApplied: 7, itemsExcluded: 1, itemsNameTaken: 0, followUp: null, routineOrigin: null },
    }));
    expect(JSON.stringify(vi.mocked(w.telemetry.emit).mock.calls)).not.toContain("Stillwater");
  });

  it("reports a retried apply as applied once its own proposal signed the brief, and stale for any other proposal", async () => {
    const w = await world();
    const draft = await w.service.draft({ workspaceId: WORKSPACE, briefId: w.brief.id });
    if (draft.state !== "ready") throw new Error(draft.state);
    // The signing committed and the apply that made it stopped before recording its outcome.
    const current = w.briefs.briefs.get(w.brief.id);
    if (!current) throw new Error("brief missing");
    w.briefs.briefs.set(w.brief.id, { ...current, version: current.version + 1, signedAt: new Date(), signedProposalId: PROPOSAL });

    await expect(apply(w, draft.versionToken)).resolves.toEqual({ outcome: "applied", appliedRef: { briefId: w.brief.id, agentId: AGENT, alreadySigned: true } });
    await expect(w.service.apply({ workspaceId: WORKSPACE, briefId: w.brief.id, versionToken: draft.versionToken, excludedItemKeys: [], proposalId: "another-proposal", accountId: ACCOUNT, operatorUserId: OPERATOR }))
      .resolves.toMatchObject({ outcome: "stale" });
    expect(w.unitOfWork.sign).not.toHaveBeenCalled();
  });

  it("passes a refusal for a name taken under the lock through, and a follow-up that failed after the commit", async () => {
    const w = await world();
    const draft = await w.service.draft({ workspaceId: WORKSPACE, briefId: w.brief.id });
    if (draft.state !== "ready") throw new Error(draft.state);

    vi.mocked(w.unitOfWork.sign).mockResolvedValueOnce({ outcome: "refused", reason: "name_taken" });
    await expect(apply(w, draft.versionToken)).resolves.toEqual({ outcome: "refused", reason: "name_taken" });

    vi.mocked(w.unitOfWork.sign).mockResolvedValueOnce({ outcome: "signed", directiveIds: [], routineId: null, followUp: "side_effects_incomplete" });
    await expect(apply(w, draft.versionToken)).resolves.toMatchObject({ outcome: "applied", followUp: "side_effects_incomplete" });
  });

  it("refuses an item that cannot be unticked without signing", async () => {
    const w = await world();
    const draft = await w.service.draft({ workspaceId: WORKSPACE, briefId: w.brief.id });
    if (draft.state !== "ready") throw new Error(draft.state);
    await expect(apply(w, draft.versionToken, ["instruction"])).resolves.toEqual({ outcome: "refused", reason: "item_not_excludable" });
    expect(w.unitOfWork.sign).not.toHaveBeenCalled();
  });
});
