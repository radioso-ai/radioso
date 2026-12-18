import { describe, expect, it, vi } from "vitest";

import type { BriefRecord, OnboardingMessages } from "../../../src/modules/onboarding/contracts/briefs.js";
import type { FirstConversationFacts } from "../../../src/modules/onboarding/contracts/firstConversation.js";
import { createFirstConversationJobHandler } from "../../../src/modules/onboarding/firstConversationJob.js";
import { InMemoryBriefStore } from "../../support/inMemoryOnboarding.js";
import { FakeFirstConversations } from "../../support/inMemoryFirstConversation.js";

const WORKSPACE = "6f1c2a8e-0b7d-4c55-9a3e-1d2f3a4b5c6d";
const AGENT = "0c9b8a7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
const OPERATOR = "3a2b1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d";
const THREAD = "8e7d6c5b-4a3f-4e2d-9c1b-0a9f8e7d6c5b";
const CONVERSATION = "5c4d3e2f-1a0b-4c9d-8e7f-6a5b4c3d2e1f";
const context = (attempt = 1) => ({ jobId: "job", attempt, signal: new AbortController().signal });

const facts = (overrides: Partial<FirstConversationFacts> = {}): FirstConversationFacts => ({
  conversationId: CONVERSATION, startedAt: new Date("2026-12-02T09:30:00Z"), channel: "anonymous",
  routine: { routineId: "change-a-booking", outcome: "handoff" }, routineHandedOff: true, latestDelivery: "not_dispatched", ...overrides,
});

const world = async (patch: Partial<BriefRecord> = {}) => {
  const briefs = new InMemoryBriefStore();
  const { brief } = await briefs.findOrCreate({ workspaceId: WORKSPACE, agentId: AGENT, operatorUserId: OPERATOR, operatorLanguage: "de" });
  briefs.briefs.set(brief.id, { ...brief, copilotConversationId: THREAD, firstConversationId: CONVERSATION, ...patch });
  const conversations = new FakeFirstConversations();
  conversations.byId.set(CONVERSATION, facts());
  const messages = {
    openThread: vi.fn(),
    post: vi.fn<OnboardingMessages["post"]>(async () => undefined),
    offerJobDescription: vi.fn<OnboardingMessages["offerJobDescription"]>(async () => undefined),
  };
  const observability = { metrics: { incrementCounter: vi.fn(), observeHistogram: vi.fn() }, telemetry: { emit: vi.fn(async () => null) }, logger: { warn: vi.fn() } };
  const handler = createFirstConversationJobHandler({ ...observability, briefs, conversations, messages });
  const run = (conversationId = CONVERSATION) => handler.run({ workspaceId: WORKSPACE, briefId: brief.id, conversationId }, context());
  return { briefs, brief, conversations, messages, observability, run };
};

describe("onboarding.first_conversation", () => {
  it("posts 'someone just used your link' with the card and typed facts only, keyed by the conversation", async () => {
    const w = await world();

    await expect(w.run()).resolves.toBeUndefined();

    expect(w.messages.post).toHaveBeenCalledTimes(1);
    expect(w.messages.post).toHaveBeenCalledWith({
      workspaceId: WORKSPACE,
      conversationId: THREAD,
      operatorUserId: OPERATOR,
      language: "de",
      eventId: `onboarding.first_conversation:${CONVERSATION}`,
      event: { kind: "onboarding.first_conversation", facts: { channel: "anonymous", handOff: "mail_not_sent", routineRan: true } },
      card: { cardType: "first_conversation", cardRef: { briefId: w.brief.id, conversationId: CONVERSATION } },
    });
  });

  it.each([
    ["sent", { handOff: "handoff_sent" }],
    ["skipped_cap", { handOff: "notice_refused" }],
    [null, { handOff: "notice_queued" }],
  ])("reports a %s delivery as the notice's result", async (delivery, expected) => {
    const w = await world();
    w.conversations.byId.set(CONVERSATION, facts({ latestDelivery: delivery }));
    await w.run();
    expect(w.messages.post.mock.calls[0]?.[0].event.facts).toMatchObject(expected);
  });

  it("says a conversation with no routine and no hand-off was answered", async () => {
    const w = await world();
    w.conversations.byId.set(CONVERSATION, facts({ routine: null, routineHandedOff: false, latestDelivery: null }));
    await w.run();
    expect(w.messages.post.mock.calls[0]?.[0].event.facts).toEqual({ channel: "anonymous", handOff: "answered", routineRan: false });
  });

  it("says so far that a routine is still running when its run is open, never that nobody was handed off", async () => {
    const w = await world();
    w.conversations.byId.set(CONVERSATION, facts({ routine: { routineId: "change-a-booking", outcome: null }, routineHandedOff: false, latestDelivery: null }));
    await w.run();
    expect(w.messages.post.mock.calls[0]?.[0].event.facts).toEqual({ channel: "anonymous", handOff: "routine_running", routineRan: true });
  });

  it("posts nothing for a brief that is gone, a conversation the brief no longer holds, or one that is erased", async () => {
    const w = await world();
    await expect(w.run("9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d")).resolves.toEqual({ skipped: "stale_conversation" });
    w.conversations.byId.clear();
    await expect(w.run()).resolves.toEqual({ skipped: "source_gone" });
    w.briefs.briefs.clear();
    await expect(w.run()).resolves.toEqual({ skipped: "brief_gone" });
    expect(w.messages.post).not.toHaveBeenCalled();
  });

  it("posts nothing once the operator has answered, and waits for a brief with no thread yet", async () => {
    const answered = await world({ firstConversationBy: "visitor" });
    await expect(answered.run()).resolves.toEqual({ skipped: "already_done" });
    const unthreaded = await world({ copilotConversationId: null });
    await expect(unthreaded.run()).resolves.toEqual({ skipped: "not_ready" });
    expect(answered.messages.post).not.toHaveBeenCalled();
    expect(unthreaded.messages.post).not.toHaveBeenCalled();
  });

  it("fails the job when the post fails, so the retry posts it, and the post is keyed so a repeat adds nothing", async () => {
    const w = await world();
    w.messages.post.mockRejectedValueOnce(new Error("thread busy"));
    await expect(w.run()).rejects.toThrow("thread busy");
    await expect(w.run()).resolves.toBeUndefined();
    expect(w.messages.post.mock.calls.map(([call]) => call.eventId)).toEqual([`onboarding.first_conversation:${CONVERSATION}`, `onboarding.first_conversation:${CONVERSATION}`]);
  });

  it("counts itself and carries no visitor content in what it logs or emits", async () => {
    const w = await world();
    await w.run();
    expect(w.observability.metrics.incrementCounter).toHaveBeenCalledWith("onboarding_jobs_total", expect.objectContaining({ labels: { job: "onboarding.first_conversation", outcome: "completed" } }));
    expect(JSON.stringify(w.observability.telemetry.emit.mock.calls)).not.toMatch(/latestDelivery|change-a-booking/u);
  });
});
