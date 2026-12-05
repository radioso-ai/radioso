import { describe, expect, it, vi } from "vitest";

import type {
  ConversationModelGateway,
  ClarificationPolicy,
  RankedRoutineMatch,
  Routine,
  RoutineReentryMode,
  TurnContext,
} from "@radioso/conversation-contract";
import { DEFAULT_ROUTINE_RANKING_ASKS_PROMPT } from "../src/generated/defaultPrompts.js";
import { RoutineRegistry, type RoutineRegistration } from "../src/index.js";

const policy: ClarificationPolicy = {
  floor: 0.4,
  margin: 0.15,
  maxOptions: 4,
};

const turn: TurnContext = {
  agent: { id: "agent_1", name: "Assistant" },
  sessionId: "session_1",
  inputEvent: { id: "input_1", kind: "message", content: "I need to book a call" },
  history: [],
  stagedContext: [],
  steering: [],
};

const routine = (id: string, name?: string): Routine => ({
  id,
  rootStepId: "start",
  steps: [],
  transitions: [],
  ...(name ? { metadata: { name } } : {}),
});

const registration = (
  id: string,
  trigger: Partial<RoutineRegistration["trigger"]> & { reentryMode?: RoutineReentryMode } = {},
  name?: string,
): RoutineRegistration => {
  // Reentry policy is authored on the routine, not on the registration; the builder
  // still accepts it inline so each test reads as one routine's declared behavior.
  const { reentryMode, ...triggerOverrides } = trigger;
  return {
    routine: {
      ...routine(id, name),
      ...(reentryMode
        ? { activation: { reentryMode, triggerDescription: `User wants ${id}`, priority: 0 } }
        : {}),
    },
    trigger: {
      description: `User wants ${id}`,
      priority: 0,
      ...triggerOverrides,
    },
  };
};

const gateway = (text: string): ConversationModelGateway => ({
  complete: vi.fn(async () => ({ text })),
});

const rankedJson = (matches: unknown): string => JSON.stringify({ matches });

describe("RoutineRegistry ranked activation", () => {
  it("sends every eligible trigger in one gateway call regardless of registration count", async () => {
    const registrations = Array.from({ length: 10 }, (_, index) => registration(`routine_${index}`));
    const gw = gateway(rankedJson([
      { routineId: "routine_7", confidence: 0.9, variables: { requestedSlot: "morning" } },
      { routineId: "routine_2", confidence: 0.2 },
    ]));

    const result = await new RoutineRegistry(registrations, { policy }).activator(gw).activate({ turn });

    expect(gw.complete).toHaveBeenCalledTimes(1);
    expect(vi.mocked(gw.complete).mock.calls[0][0].systemPrompt).toContain("routine_0");
    expect(vi.mocked(gw.complete).mock.calls[0][0].systemPrompt).toContain("routine_9");
    expect(result).toMatchObject({
      kind: "activate",
      routineId: "routine_7",
      variables: { requestedSlot: "morning" },
    });
    expect(result?.kind === "activate" ? result.decisionMetadata : null).toMatchObject({
      decision: { kind: "auto_pick", reason: "clear_margin" },
      consideredCandidates: [
        { id: "routine_7", confidence: 0.9 },
        { id: "routine_2", confidence: 0.2 },
      ],
    });
  });

  it("prefilters routine triggers before asking the model to rank plausible candidates", async () => {
    const registrations = Array.from({ length: 6 }, (_, index) => registration(`routine_${index}`));
    const prefilter = {
      rank: vi.fn(async () => [
        { routineId: "routine_4", score: 0.92 },
        { routineId: "routine_2", score: 0.81 },
        { routineId: "routine_1", score: 0.2 },
      ]),
      minScore: 0.4,
      topK: 2,
    };
    const gw = gateway(rankedJson([
      { routineId: "routine_4", confidence: 0.88 },
    ]));

    const result = await new RoutineRegistry(registrations, {
      policy,
      activationPrefilter: prefilter,
    }).activator(gw).activate({ turn });

    expect(prefilter.rank).toHaveBeenCalledWith({
      query: "I need to book a call",
      triggers: registrations.map((item) => ({
        routineId: item.routine.id,
        description: item.trigger.description,
      })),
      turn,
    });
    expect(gw.complete).toHaveBeenCalledTimes(1);
    const prompt = vi.mocked(gw.complete).mock.calls[0][0].systemPrompt;
    expect(prompt).toContain("routine_4");
    expect(prompt).toContain("routine_2");
    expect(prompt).not.toContain("routine_0");
    expect(prompt).not.toContain("routine_1");
    expect(prompt).not.toContain("routine_5");
    expect(result).toMatchObject({ kind: "activate", routineId: "routine_4" });
  });

  it("skips ranked activation when the prefilter finds no plausible routine", async () => {
    const registrations = [
      registration("demo"),
      registration("support"),
    ];
    const prefilter = {
      rank: vi.fn(async () => [
        { routineId: "demo", score: 0.19 },
        { routineId: "support", score: 0.17 },
      ]),
      minScore: 0.4,
      topK: 2,
    };
    const gw = gateway(rankedJson([]));

    const result = await new RoutineRegistry(registrations, {
      policy,
      activationPrefilter: prefilter,
    }).activator(gw).activate({ turn });

    expect(result).toBeNull();
    expect(gw.complete).not.toHaveBeenCalled();
  });

  it("parses structured ranked output into clarification candidates with activation variables as opaque payload", async () => {
    const gw = gateway(rankedJson([
      { routineId: "demo", confidence: 0.82, variables: { company: "Acme" } },
      { routineId: "support", confidence: 0.79, variables: { topic: "billing" } },
    ]));

    const result = await new RoutineRegistry([
      registration("demo", { description: "User wants to book a product demo" }, "Book a product demo"),
      registration("support", { description: "User wants to book a support call" }, "Book a support call"),
    ], { policy }).activator(gw).activate({ turn });

    expect(result).toEqual({
      kind: "clarify",
      candidates: [
        expect.objectContaining({
          id: "demo",
          label: "Book a product demo",
          description: "User wants to book a product demo",
          confidence: 0.82,
          payload: { routineId: "demo", variables: { company: "Acme" } },
        }),
        expect.objectContaining({
          id: "support",
          label: "Book a support call",
          description: "User wants to book a support call",
          confidence: 0.79,
          payload: { routineId: "support", variables: { topic: "billing" } },
        }),
      ],
    });
  });

  const slotted = (): RoutineRegistration => {
    const withSlots = registration("match");
    withSlots.routine.slots = [
      { id: "s1", key: "region", type: "text", required: false, description: "where the visitor looks" },
      { id: "s2", key: "budget", type: "number", required: false },
      { id: "s3", key: "phone", type: "text", required: false, sensitivity: "sensitive" },
    ];
    withSlots.routine.consents = [{ key: "contact", slotKeys: ["phone"], onDecline: "continue" }];
    return withSlots;
  };

  it("offers activation each fillable slot with its type and description, never a consent-covered one", async () => {
    const gw = gateway(rankedJson([{ routineId: "match", confidence: 0.9 }]));
    const registry = new RoutineRegistry([slotted()], { policy });

    expect(await registry.prepareCandidates(turn)).toMatchObject({
      kind: "rank",
      candidates: [{ routineId: "match", slotLines: ["- region (text): where the visitor looks", "- budget (number)"] }],
    });
    await registry.activator(gw).activate({ turn });
    const prompt = vi.mocked(gw.complete).mock.calls[0][0].systemPrompt ?? "";
    expect(prompt).toContain("- region (text): where the visitor looks");
    expect(prompt).not.toContain("phone");
  });

  it("keeps only fillable slots from a ranking's variables and counts the rest on the decision", async () => {
    const gw = gateway(rankedJson([
      { routineId: "match", confidence: 0.9, variables: { region: "north", budget: "100", look: "modern", phone: "555" } },
    ]));
    const result = await new RoutineRegistry([slotted()], { policy }).activator(gw).activate({ turn });

    expect(result).toMatchObject({
      kind: "activate",
      routineId: "match",
      variables: { region: "north", budget: "100" },
      decisionMetadata: { undeclaredKeyCount: 2 },
    });
    expect(Object.keys((result as { variables: Record<string, unknown> }).variables)).toEqual(["region", "budget"]);
  });

  it("reports no undeclared count when the ranking invented nothing", async () => {
    const gw = gateway(rankedJson([{ routineId: "match", confidence: 0.9, variables: { region: "north" } }]));
    const result = await new RoutineRegistry([slotted()], { policy }).activator(gw).activate({ turn });
    expect((result as { decisionMetadata: object }).decisionMetadata).not.toHaveProperty("undeclaredKeyCount");
  });

  it("delegates floor, margin, and priority decision order to clarification policy semantics", async () => {
    const gw = gateway(rankedJson([
      { routineId: "lower-confidence-priority", confidence: 0.78 },
      { routineId: "higher-confidence", confidence: 0.81 },
      { routineId: "weak", confidence: 0.39 },
    ]));

    const result = await new RoutineRegistry([
      registration("higher-confidence", { priority: 1 }),
      registration("lower-confidence-priority", { priority: 10 }),
      registration("weak", { priority: 100 }),
    ], { policy }).activator(gw).activate({ turn });

    expect(result).toMatchObject({
      kind: "activate",
      routineId: "lower-confidence-priority",
      variables: undefined,
    });
  });

  it("uses deterministic confidence, priority, then id ordering for ask candidates", async () => {
    const gw = gateway(rankedJson([
      { routineId: "zeta", confidence: 0.8 },
      { routineId: "alpha", confidence: 0.8 },
      { routineId: "beta", confidence: 0.8 },
    ]));

    const result = await new RoutineRegistry([
      registration("zeta", { priority: 1 }),
      registration("alpha", { priority: 2 }),
      registration("beta", { priority: 2 }),
    ], { policy }).activator(gw).activate({ turn });

    expect(result).toMatchObject({
      kind: "clarify",
      candidates: [
        { id: "alpha" },
        { id: "beta" },
        { id: "zeta" },
      ],
    });
  });

  it("returns null without throwing when the model output is malformed", async () => {
    const gw = gateway("not json");

    await expect(new RoutineRegistry([
      registration("demo"),
      registration("support"),
    ], { policy }).activator(gw).activate({ turn })).resolves.toBeNull();
  });

  it("filters ineligible routines before prompting and candidate construction", async () => {
    const gw = gateway(rankedJson([
      { routineId: "enabled", confidence: 0.82 },
    ]));

    const result = await new RoutineRegistry([
      registration("disabled", {
        description: "Disabled routine must not be ranked",
        eligible: () => false,
      }),
      registration("enabled", {
        description: "Enabled routine can be ranked",
        eligible: () => true,
      }),
    ], { policy }).activator(gw).activate({ turn });

    expect(gw.complete).toHaveBeenCalledTimes(1);
    const prompt = vi.mocked(gw.complete).mock.calls[0][0].systemPrompt;
    expect(prompt).toContain("enabled");
    expect(prompt).not.toContain("disabled");
    expect(prompt).not.toContain("Disabled routine must not be ranked");
    expect(result).toMatchObject({ kind: "activate", routineId: "enabled", variables: undefined });
  });

  it("filters suppressed routines before explicit claims and ranking", async () => {
    const gw = gateway(rankedJson([
      { routineId: "available", confidence: 0.82 },
    ]));

    const result = await new RoutineRegistry([
      registration("completed", {
        description: "Completed routine must not be ranked",
        explicitClaim: () => ({ variables: { source: "completed" } }),
      }),
      registration("available", {
        description: "Available routine can be ranked",
      }),
    ], { policy }).activator(gw).activate({
      turn,
      suppressedRoutineIds: ["completed"],
    });

    expect(gw.complete).toHaveBeenCalledTimes(1);
    const prompt = vi.mocked(gw.complete).mock.calls[0][0].systemPrompt;
    expect(prompt).toContain("available");
    expect(prompt).not.toContain("completed");
    expect(prompt).not.toContain("Completed routine must not be ranked");
    expect(result).toMatchObject({ kind: "activate", routineId: "available", variables: undefined });
  });

  it("does not suppress a completed routine whose reentryMode is 'always'", async () => {
    const gw = gateway(rankedJson([
      { routineId: "repeatable", confidence: 0.82 },
    ]));

    const result = await new RoutineRegistry([
      registration("repeatable", {
        description: "Repeatable routine can run again after completion",
        reentryMode: "always",
      }),
    ], { policy }).activator(gw).activate({
      turn,
      suppressedRoutineIds: ["repeatable"],
    });

    expect(gw.complete).toHaveBeenCalledTimes(1);
    const prompt = vi.mocked(gw.complete).mock.calls[0][0].systemPrompt;
    expect(prompt).toContain("repeatable");
    expect(result).toMatchObject({ kind: "activate", routineId: "repeatable" });
  });

  it("suppresses a completed routine whose reentryMode is 'once_per_conversation' (default)", async () => {
    const gw = gateway(rankedJson([]));

    const result = await new RoutineRegistry([
      registration("lead-capture", {
        description: "Captures a lead once",
        reentryMode: "once_per_conversation",
      }),
    ], { policy }).activator(gw).activate({
      turn,
      suppressedRoutineIds: ["lead-capture"],
    });

    expect(gw.complete).not.toHaveBeenCalled();
    expect(result).toBeNull();
  });

  it("activates the first eligible explicit claim without a gateway call", async () => {
    const gw = gateway(rankedJson([]));

    const result = await new RoutineRegistry([
      registration("disabled", {
        eligible: () => false,
        explicitClaim: () => ({ variables: { source: "disabled" } }),
      }),
      registration("claimed", {
        explicitClaim: () => ({ variables: { source: "button" } }),
      }),
      registration("later", {
        explicitClaim: () => ({ variables: { source: "later" } }),
      }),
    ], { policy }).activator(gw).activate({ turn });

    expect(gw.complete).not.toHaveBeenCalled();
    expect(result).toEqual({
      kind: "activate",
      routineId: "claimed",
      variables: { source: "button" },
    });
  });
});

// A ranking says what the message asks of the routine (#1927): to have what it does done, or
// only to learn something about its subject. A price question about a course asks the second of
// a booking routine, so it is answered, however closely the course matches the trigger.
describe("RoutineRegistry — a message that asks for a fact a routine would not give", () => {
  const priceQuestion: TurnContext = {
    ...turn,
    inputEvent: { ...turn.inputEvent, content: "How much is the mountain yoga course?" },
  };

  const informationDecline = (candidates: { id: string; confidence: number }[]) => ({
    kind: "decline",
    decisionMetadata: {
      decision: { kind: "none" },
      reason: "information_ask",
      consideredCandidates: candidates.map((candidate) => expect.objectContaining(candidate)),
    },
  });

  it("starts no routine the message only asks about, however high it ranks, and says which it held back", async () => {
    const gw = gateway(rankedJson([{ routineId: "book-course", asks: "information", confidence: 0.87 }]));

    const result = await new RoutineRegistry([registration("book-course")], { policy })
      .activator(gw)
      .activate({ turn: priceQuestion });

    expect(result).toMatchObject(informationDecline([{ id: "book-course", confidence: 0.87 }]));
  });

  it("has nothing to report when the routine it only asks about ranks under the floor", async () => {
    const gw = gateway(rankedJson([{ routineId: "book-course", asks: "information", confidence: 0.3 }]));

    const result = await new RoutineRegistry([registration("book-course")], { policy })
      .activator(gw)
      .activate({ turn: priceQuestion });

    expect(result).toBeNull();
  });

  it("starts the routine the message asks for", async () => {
    const gw = gateway(rankedJson([{ routineId: "book-course", asks: "routine", confidence: 0.87 }]));

    const result = await new RoutineRegistry([registration("book-course")], { policy })
      .activator(gw)
      .activate({ turn });

    expect(result).toMatchObject({ kind: "activate", routineId: "book-course" });
  });

  it("starts a routine the message asks for when it clears the margin over one the message only asks about", async () => {
    const gw = gateway(rankedJson([
      { routineId: "book-course", asks: "information", confidence: 0.5 },
      { routineId: "contact-team", asks: "routine", confidence: 0.8 },
    ]));

    const result = await new RoutineRegistry([registration("book-course"), registration("contact-team")], { policy })
      .activator(gw)
      .activate({ turn });

    expect(result).toMatchObject({
      kind: "activate",
      routineId: "contact-team",
      decisionMetadata: { consideredCandidates: [expect.objectContaining({ id: "contact-team" })] },
    });
  });

  it("never promotes a weaker routine because the strongest match was only asked about", async () => {
    for (const contactTeam of [0.45, 0.8]) {
      const gw = gateway(rankedJson([
        { routineId: "book-course", asks: "information", confidence: 0.87 },
        { routineId: "contact-team", asks: "routine", confidence: contactTeam },
      ]));

      const result = await new RoutineRegistry([registration("book-course"), registration("contact-team")], { policy })
        .activator(gw)
        .activate({ turn: priceQuestion });

      expect(result).toMatchObject(informationDecline([
        { id: "book-course", confidence: 0.87 },
        { id: "contact-team", confidence: contactTeam },
      ]));
    }
  });

  it("holds no routine back for a subject match under the floor", async () => {
    const gw = gateway(rankedJson([
      { routineId: "book-course", asks: "information", confidence: 0.35 },
      { routineId: "contact-team", asks: "routine", confidence: 0.45 },
    ]));

    const result = await new RoutineRegistry([registration("book-course"), registration("contact-team")], { policy })
      .activator(gw)
      .activate({ turn });

    expect(result).toMatchObject({ kind: "activate", routineId: "contact-team" });
  });

  it("applies the same verdict to a planner's precomputed rankings", async () => {
    const registry = new RoutineRegistry([registration("book-course")], { policy });
    const prepared = await registry.prepareCandidates(priceQuestion);
    if (prepared.kind !== "rank") throw new Error("expected a rank preparation");

    await expect(registry.applyRankedDecision(
      prepared,
      [{ routineId: "book-course", asks: "information", confidence: 0.87 }],
      { turn: priceQuestion },
    )).resolves.toMatchObject(informationDecline([{ id: "book-course", confidence: 0.87 }]));
  });

  it("ranks by confidence alone when the ranking gives no verdict, or one it does not know", async () => {
    for (const asks of [undefined, "maybe"]) {
      const gw = gateway(rankedJson([{ routineId: "book-course", confidence: 0.87, ...(asks ? { asks } : {}) }]));

      const result = await new RoutineRegistry([registration("book-course")], { policy })
        .activator(gw)
        .activate({ turn });

      expect(result).toMatchObject({ kind: "activate", routineId: "book-course" });
    }
  });

  it("reports each decision's verdict counts and held-back routine ids, from the ranking call and a planner alike", async () => {
    const onRankings = vi.fn();
    const registry = new RoutineRegistry(
      [registration("book-course"), registration("contact-team"), registration("open-ticket")],
      { policy, onRankings },
    );
    const rankings = [
      { routineId: "book-course", asks: "information", confidence: 0.87 },
      { routineId: "contact-team", asks: "information", confidence: 0.2 },
      { routineId: "open-ticket", confidence: 0.3 },
    ];

    await registry.activator(gateway(rankedJson(rankings))).activate({ turn: priceQuestion });
    const prepared = await registry.prepareCandidates(priceQuestion);
    if (prepared.kind !== "rank") throw new Error("expected a rank preparation");
    await registry.applyRankedDecision(prepared, rankings as RankedRoutineMatch[], { turn: priceQuestion });

    const report = {
      rankingCount: 3,
      informationRankingCount: 2,
      unjudgedRankingCount: 1,
      heldBackRoutineIds: ["book-course"],
    };
    expect(onRankings.mock.calls).toEqual([[report], [report]]);
  });

  it("decides the turn even when the rankings observer throws", async () => {
    const registry = new RoutineRegistry([registration("book-course")], {
      policy,
      onRankings: () => { throw new Error("observer down"); },
    });

    const result = await registry
      .activator(gateway(rankedJson([{ routineId: "book-course", asks: "routine", confidence: 0.87 }])))
      .activate({ turn });

    expect(result).toMatchObject({ kind: "activate", routineId: "book-course" });
  });

  it("asks the ranking model for the verdict before the confidence, in the shared verdict wording", async () => {
    const gw = gateway(rankedJson([]));

    await new RoutineRegistry([registration("book-course")], { policy }).activator(gw).activate({ turn });

    const prompt = vi.mocked(gw.complete).mock.calls[0][0].systemPrompt ?? "";
    expect(prompt).toMatch(/"asks":"routine\|information","confidence"/);
    expect(prompt).toContain(DEFAULT_ROUTINE_RANKING_ASKS_PROMPT);
    expect(prompt).not.toContain("{{");
  });

  it("fills the shared verdict wording into a host's own ranking prompt", async () => {
    const gw = gateway(rankedJson([]));

    await new RoutineRegistry([registration("book-course")], {
      policy,
      promptTemplate: "Host ranking prompt.\nasks: {{routine_ranking_asks}}\n{{routines}}",
    }).activator(gw).activate({ turn });

    const prompt = vi.mocked(gw.complete).mock.calls[0][0].systemPrompt ?? "";
    expect(prompt).toContain(`asks: ${DEFAULT_ROUTINE_RANKING_ASKS_PROMPT}`);
  });
});
