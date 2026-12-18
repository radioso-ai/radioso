import { describe, expect, it, vi } from "vitest";

import {
  SetupOutcomesService,
  deriveSetupGuidance,
  type HandOffDestinationPort,
  type SetupOutcomeFacts,
  type SetupOutcomeFactsStore,
  legacySkippedOutcomes,
  type SetupOutcomesSnapshot,
} from "../../../src/modules/onboarding/public.js";

const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";
const AGENT_ID = "22222222-2222-4222-8222-222222222222";
const BRIEF_ID = "33333333-3333-4333-8333-333333333333";

/** The Stillwater Retreat workspace before anything has happened. */
const freshFacts = (overrides: Partial<SetupOutcomeFacts> = {}): SetupOutcomeFacts => ({
  agentId: AGENT_ID,
  brief: null,
  material: { scope: "workspace", sourceCount: 0, hasReadyDocument: false, hasFailedDocument: false, unfinishedDocumentId: null, crawl: null, tellMyselfSettled: false, websiteAwaitingCrawl: false, limitedByPlan: false, crawlStartFailed: false },
  latestHandOffDelivery: null,
  live: { published: false, hasPublicDoor: true },
  workspaceHasPublishedAgent: false,
  hasFirstConversation: false,
  hasProductionConversation: false,
  ...overrides,
});

const briefFacts = (overrides: Partial<NonNullable<SetupOutcomeFacts["brief"]>> = {}): NonNullable<SetupOutcomeFacts["brief"]> => ({
  id: BRIEF_ID,
  signed: false,
  setupCompleted: false,
  settledSlotCount: 0,
  firstConversationBy: null,
  ...overrides,
});

const read = async (facts: SetupOutcomeFacts, options: { destination?: boolean; dismissed?: boolean } = {}): Promise<SetupOutcomesSnapshot> => {
  const store: SetupOutcomeFactsStore = { read: vi.fn(async () => facts) };
  const handOff: HandOffDestinationPort = { hasDestination: vi.fn(async () => options.destination ?? false) };
  return new SetupOutcomesService({ facts: store, handOff }).read({ workspaceId: WORKSPACE_ID, dismissed: options.dismissed ?? false });
};

const outcome = (snapshot: SetupOutcomesSnapshot, id: string) => snapshot.outcomes.find((entry) => entry.id === id);

describe("setup outcomes", () => {
  it("reports the five outcomes in flow order, all todo, on a fresh workspace", async () => {
    const snapshot = await read(freshFacts());
    expect(snapshot.outcomes.map((entry) => [entry.id, entry.state])).toEqual([
      ["job_description_signed", "todo"],
      ["material_read", "todo"],
      ["hand_off_tested", "todo"],
      ["live", "todo"],
      ["first_conversation", "todo"],
    ]);
    expect(snapshot.agentId).toBe(AGENT_ID);
  });

  it("answers every outcome todo when the workspace has no agent", async () => {
    const snapshot = await read(freshFacts({ agentId: null }), { destination: true });
    expect(snapshot.outcomes.every((entry) => entry.state === "todo")).toBe(true);
    expect(snapshot.agentId).toBeNull();
  });

  describe("job description signed", () => {
    it("is done once the brief is signed", async () => {
      const snapshot = await read(freshFacts({ brief: briefFacts({ signed: true }) }));
      expect(outcome(snapshot, "job_description_signed")).toEqual({ id: "job_description_signed", state: "done", detail: null });
    });

    it("is drafting once a slot is settled and todo before", async () => {
      expect(outcome(await read(freshFacts({ brief: briefFacts({ settledSlotCount: 2 }) })), "job_description_signed")).toMatchObject({ state: "in_progress", detail: { kind: "drafting" } });
      expect(outcome(await read(freshFacts({ brief: briefFacts() })), "job_description_signed")).toMatchObject({ state: "todo" });
    });
  });

  describe("reading finished", () => {
    const material = (overrides: Partial<SetupOutcomeFacts["material"]>): SetupOutcomeFacts => freshFacts({ material: { ...freshFacts().material, ...overrides } });

    it("is done when every source is read and one produced a ready document", async () => {
      expect(outcome(await read(material({ hasReadyDocument: true })), "material_read")).toMatchObject({ state: "done" });
    });

    it("reports the pages read so far while a crawl runs", async () => {
      const snapshot = await read(material({ hasReadyDocument: true, crawl: { pagesReady: 2, pagesKnown: 41 } }));
      expect(outcome(snapshot, "material_read")).toEqual({ id: "material_read", state: "in_progress", detail: { kind: "reading", pagesReady: 2, pagesKnown: 41 } });
    });

    it("names the file still being processed", async () => {
      const snapshot = await read(material({ unfinishedDocumentId: "doc-1", hasReadyDocument: true }));
      expect(outcome(snapshot, "material_read")).toMatchObject({ state: "in_progress", detail: { kind: "processing_file", documentId: "doc-1" } });
    });

    it("says nothing was readable when every source ended without a ready document", async () => {
      expect(outcome(await read(material({ hasFailedDocument: true })), "material_read")).toMatchObject({ state: "in_progress", detail: { kind: "nothing_readable" } });
      expect(outcome(await read(material({ scope: "brief", sourceCount: 1 })), "material_read")).toMatchObject({ detail: { kind: "nothing_readable" } });
    });

    it("keeps reading while a site waits for its crawl, even with a file already read", async () => {
      expect(outcome(await read(material({ scope: "brief", sourceCount: 2, hasReadyDocument: true, websiteAwaitingCrawl: true })), "material_read"))
        .toEqual({ id: "material_read", state: "in_progress", detail: { kind: "reading", pagesReady: 0, pagesKnown: 0 } });
    });

    it("says the plan stopped the reading when nothing became readable", async () => {
      expect(outcome(await read(material({ scope: "brief", sourceCount: 1, limitedByPlan: true })), "material_read"))
        .toEqual({ id: "material_read", state: "in_progress", detail: { kind: "limited_by_plan" } });
      expect(outcome(await read(material({ scope: "brief", sourceCount: 2, hasReadyDocument: true, limitedByPlan: true })), "material_read"))
        .toMatchObject({ state: "done" });
    });

    it("says a site's crawl could not start when nothing else became readable", async () => {
      expect(outcome(await read(material({ scope: "brief", sourceCount: 1, crawlStartFailed: true })), "material_read"))
        .toEqual({ id: "material_read", state: "in_progress", detail: { kind: "crawl_failed" } });
      expect(outcome(await read(material({ scope: "brief", sourceCount: 2, hasReadyDocument: true, crawlStartFailed: true })), "material_read"))
        .toMatchObject({ state: "done" });
    });

    it("counts 'I'll tell you myself' once the notes are settled", async () => {
      expect(outcome(await read(material({ scope: "brief", sourceCount: 1, tellMyselfSettled: true })), "material_read")).toMatchObject({ state: "done" });
    });
  });

  describe("hand-off tested", () => {
    it("is todo without a destination", async () => {
      expect(outcome(await read(freshFacts()), "hand_off_tested")).toEqual({ id: "hand_off_tested", state: "todo", detail: { kind: "no_hand_off" } });
    });

    it("counts the owner fallback as a destination, still untested", async () => {
      // The resolver answers true when notices fall back to the workspace owner; no delivery has happened.
      expect(outcome(await read(freshFacts(), { destination: true }), "hand_off_tested")).toEqual({
        id: "hand_off_tested", state: "in_progress", detail: { kind: "destination_only" },
      });
    });

    it.each([
      ["sent", "notice_sent"],
      ["not_dispatched", "mail_not_sent"],
      ["refused", "notice_refused"],
      ["skipped_cap", "notice_refused"],
      ["failed", "notice_refused"],
    ] as const)("maps a latest %s delivery to %s", async (delivery, kind) => {
      const snapshot = await read(freshFacts({ latestHandOffDelivery: delivery }), { destination: true });
      expect(outcome(snapshot, "hand_off_tested")).toEqual({ id: "hand_off_tested", state: "in_progress", detail: { kind } });
    });

    it("never reaches done in this release, whatever was delivered", async () => {
      const snapshot = await read(freshFacts({ latestHandOffDelivery: "sent", hasFirstConversation: true }), { destination: true });
      expect(outcome(snapshot, "hand_off_tested")?.state).not.toBe("done");
    });
  });

  describe("live", () => {
    it("is done when the agent is published", async () => {
      expect(outcome(await read(freshFacts({ live: { published: true, hasPublicDoor: true } })), "live")).toEqual({ id: "live", state: "done", detail: null });
    });

    it("is done with no_public_door when published with neither the link nor the embed on", async () => {
      expect(outcome(await read(freshFacts({ live: { published: true, hasPublicDoor: false } })), "live")).toEqual({ id: "live", state: "done", detail: { kind: "no_public_door" } });
    });

    it("is todo while the agent is a draft", async () => {
      expect(outcome(await read(freshFacts()), "live")?.state).toBe("todo");
    });
  });

  describe("first conversation", () => {
    it("is done when a visitor conversation got an agent reply, unconfirmed without a brief", async () => {
      expect(outcome(await read(freshFacts({ hasFirstConversation: true })), "first_conversation")).toEqual({
        id: "first_conversation", state: "done", detail: { kind: "unconfirmed" },
      });
    });

    it("carries who the operator said it was", async () => {
      const byOperator = await read(freshFacts({ hasFirstConversation: true, brief: briefFacts({ firstConversationBy: "operator" }) }));
      const byVisitor = await read(freshFacts({ hasFirstConversation: true, brief: briefFacts({ firstConversationBy: "visitor" }) }));
      expect(outcome(byOperator, "first_conversation")?.detail).toEqual({ kind: "by_operator" });
      expect(outcome(byVisitor, "first_conversation")?.detail).toEqual({ kind: "by_visitor" });
    });

    it("is todo before any such conversation", async () => {
      expect(outcome(await read(freshFacts()), "first_conversation")?.state).toBe("todo");
    });
  });

  describe("onboarding state", () => {
    it("is eligible for an untouched, undismissed workspace", async () => {
      expect((await read(freshFacts())).onboardingState).toBe("eligible");
    });

    it.each([
      ["dismissed", freshFacts(), true],
      ["a published agent", freshFacts({ workspaceHasPublishedAgent: true }), false],
      ["a counted conversation", freshFacts({ hasFirstConversation: true }), false],
    ])("is ineligible with %s and no brief", async (_name, facts, dismissed) => {
      expect((await read(facts, { dismissed })).onboardingState).toBe("ineligible");
    });

    it("is open with a brief in progress and done once its setup is completed", async () => {
      const open = await read(freshFacts({ brief: briefFacts() }));
      const done = await read(freshFacts({ brief: briefFacts({ setupCompleted: true }) }));
      expect(open).toMatchObject({ onboardingState: "open", briefId: BRIEF_ID });
      expect(done).toMatchObject({ onboardingState: "done", briefId: BRIEF_ID });
    });

    it("holds a dismissal even with a brief in progress, and leaves a finished setup done", async () => {
      const skipped = await read(freshFacts({ brief: briefFacts() }), { dismissed: true });
      const done = await read(freshFacts({ brief: briefFacts({ setupCompleted: true }) }), { dismissed: true });
      expect(skipped).toMatchObject({ onboardingState: "ineligible", briefId: BRIEF_ID });
      expect(done.onboardingState).toBe("done");
    });
  });
});

describe("setup guidance", () => {
  const snapshotOf = async (facts: SetupOutcomeFacts, options: { destination?: boolean } = {}) => read(facts, options);
  const guide = (snapshot: SetupOutcomesSnapshot, overrides: Partial<Parameters<typeof deriveSetupGuidance>[1]> = {}) =>
    deriveSetupGuidance(snapshot, { dismissed: false, skippedOutcomes: [], actionable: ["material_read", "live", "first_conversation"], conversationsExist: snapshot.hasProductionConversation, ...overrides });

  it("offers the actionable outcomes still open, in flow order, at most three", async () => {
    const guidance = guide(await snapshotOf(freshFacts()));
    expect(guidance.phase).toBe("setup");
    expect(guidance.nextOutcomes).toEqual(["material_read", "live", "first_conversation"]);
    expect(guidance.firstConversationHappened).toBe(false);
  });

  it("never offers an outcome that is done or skipped", async () => {
    const snapshot = await snapshotOf(freshFacts({ material: { ...freshFacts().material, hasReadyDocument: true } }));
    const guidance = guide(snapshot, { skippedOutcomes: ["hand_off_tested"] });
    expect(guidance.outcomes.find((entry) => entry.outcome === "material_read")?.status).toBe("done");
    expect(guidance.outcomes.find((entry) => entry.outcome === "hand_off_tested")?.status).toBe("skipped");
    expect(guidance.nextOutcomes).toEqual(["live", "first_conversation"]);
  });

  it("counts an outcome as done even when the operator also skipped it", async () => {
    const snapshot = await snapshotOf(freshFacts({ live: { published: true, hasPublicDoor: true } }));
    expect(guide(snapshot, { skippedOutcomes: ["live"] }).outcomes.find((entry) => entry.outcome === "live")?.status).toBe("done");
  });

  it("does not hold setup open for an outcome no dashboard surface completes", async () => {
    const snapshot = await snapshotOf(freshFacts({
      live: { published: true, hasPublicDoor: true },
      hasFirstConversation: true,
      material: { ...freshFacts().material, hasReadyDocument: true },
    }), { destination: true });
    const guidance = guide(snapshot, { skippedOutcomes: ["hand_off_tested"] });
    expect(guidance.outcomes.find((entry) => entry.outcome === "job_description_signed")?.status).toBe("todo");
    expect(guidance.phase).toBe("open");
    expect(guidance.nextOutcomes).toEqual([]);
  });

  it("is open without offers once the operator dismissed setup, and still reports the first conversation honestly", async () => {
    const guidance = guide(await snapshotOf(freshFacts()), { dismissed: true });
    expect(guidance).toMatchObject({ phase: "open", nextOutcomes: [], firstConversationHappened: false });
  });

  it("ends setup for a new workspace once the actionable outcomes are done, though the hand-off is still in progress", async () => {
    const snapshot = await snapshotOf(freshFacts({
      live: { published: true, hasPublicDoor: true },
      hasFirstConversation: true,
      material: { ...freshFacts().material, hasReadyDocument: true },
    }), { destination: true });
    expect(snapshot.outcomes.find((entry) => entry.id === "hand_off_tested")?.state).toBe("in_progress");
    expect(guide(snapshot).phase).toBe("open");
  });

  it("keeps an existing workspace open when its old step skips are carried over to outcomes", async () => {
    const snapshot = await snapshotOf(freshFacts({ live: { published: true, hasPublicDoor: true } }));
    const skippedOutcomes = legacySkippedOutcomes(["documents", "conversation", "notify_destination", "purpose", "credential"]);
    expect(skippedOutcomes).toEqual(["job_description_signed", "material_read", "hand_off_tested", "first_conversation"]);
    expect(guide(snapshot, { skippedOutcomes }).phase).toBe("open");
    expect(guide(snapshot, { skippedOutcomes: [] }).phase).toBe("setup");
  });

  describe("whether Ray may talk about conversations", () => {
    it("is true when the workspace has production conversations on any channel, though no visitor used the link or embed", async () => {
      const snapshot = await snapshotOf(freshFacts({ hasProductionConversation: true }));
      expect(snapshot.outcomes.find((entry) => entry.id === "first_conversation")?.state).toBe("todo");
      expect(guide(snapshot).firstConversationHappened).toBe(true);
    });

    it("is false for a workspace with no production conversation", async () => {
      expect(guide(await snapshotOf(freshFacts())).firstConversationHappened).toBe(false);
    });
  });
});
