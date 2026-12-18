import { describe, expect, it, vi } from "vitest";

import type { AgentLiveSurface } from "../../../src/modules/onboarding/contracts/setupOutcomes.js";
import { planInterview } from "../../../src/modules/onboarding/domain/interviewCards.js";
import { launchCardAnswerSchemas, launchCardRefSchemas } from "../../../src/modules/onboarding/domain/launchCards.js";
import { LaunchCards } from "../../../src/modules/onboarding/launchCards.js";
import { InMemoryBriefStore } from "../../support/inMemoryOnboarding.js";
import { FakeFirstConversations } from "../../support/inMemoryFirstConversation.js";

const WORKSPACE = "6f1c2a8e-0b7d-4c55-9a3e-1d2f3a4b5c6d";
const AGENT = "0c9b8a7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
const OPERATOR = "3a2b1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d";
const CONVERSATION = "5c4d3e2f-1a0b-4c9d-8e7f-6a5b4c3d2e1f";

describe("what the interview asks once the job description is signed", () => {
  const facts = (overrides: Partial<Parameters<typeof planInterview>[0]> = {}) => ({
    signed: true, sourceCount: 1, slotStatus: () => "settled" as const, firstAnswerReady: true, firstAnswerJudged: true, identityOptionsReady: true,
    published: false, firstConversationPending: false, ...overrides,
  });

  it("asks for the go-live card while the signed assistant is not published, and allows only it", () => {
    expect(planInterview(facts())).toEqual({ openCard: { card: "go_live" }, allowedCards: [{ card: "go_live" }] });
  });

  it("asks nothing once the assistant is published and nobody has used the link", () => {
    expect(planInterview(facts({ published: true }))).toEqual({ openCard: null, allowedCards: [] });
  });

  it("waits on the first-conversation card once a visitor has used the link, and shows no other", () => {
    expect(planInterview(facts({ published: true, firstConversationPending: true }))).toEqual({ openCard: { card: "first_conversation" }, allowedCards: [] });
    expect(planInterview(facts({ published: false, firstConversationPending: true })).allowedCards).toEqual([]);
  });

  it("asks nothing launch-shaped before signing", () => {
    const plan = planInterview(facts({ signed: false, slotStatus: () => null, firstAnswerReady: false, firstAnswerJudged: false, identityOptionsReady: false, sourceCount: 0 }));
    expect(plan.openCard).toEqual({ card: "sources" });
    expect(plan.allowedCards).not.toContainEqual({ card: "go_live" });
  });
});

describe("the launch cards' references and answers", () => {
  it("takes the brief for the go-live card and the brief and conversation for the first-conversation card", () => {
    expect(launchCardRefSchemas.go_live.safeParse({ briefId: WORKSPACE }).success).toBe(true);
    expect(launchCardRefSchemas.first_conversation.safeParse({ briefId: WORKSPACE }).success).toBe(false);
    expect(launchCardRefSchemas.first_conversation.safeParse({ briefId: WORKSPACE, conversationId: CONVERSATION }).success).toBe(true);
  });

  it("answers go-live with a published assistant and the link's switch, and the first conversation with whose it was", () => {
    expect(launchCardAnswerSchemas.go_live.safeParse({ published: true, linkEnabled: false }).success).toBe(true);
    expect(launchCardAnswerSchemas.go_live.safeParse({ published: false, linkEnabled: true }).success).toBe(false);
    expect(launchCardAnswerSchemas.go_live.safeParse({ published: true }).success).toBe(false);
    expect(launchCardAnswerSchemas.first_conversation.safeParse({ by: "operator" }).success).toBe(true);
    expect(launchCardAnswerSchemas.first_conversation.safeParse({ by: "visitor" }).success).toBe(true);
    expect(launchCardAnswerSchemas.first_conversation.safeParse({ by: "nobody" }).success).toBe(false);
    expect(launchCardAnswerSchemas.first_conversation.safeParse({ by: "operator", extra: 1 }).success).toBe(false);
  });
});

const world = (live: Awaited<ReturnType<AgentLiveSurface["read"]>> = { published: true, hasPublicDoor: true }) => {
  const briefs = new InMemoryBriefStore();
  briefs.agentsByWorkspace.set(WORKSPACE, { defaultAgentId: AGENT, agentIds: [AGENT] });
  const conversations = new FakeFirstConversations();
  const audit = { record: vi.fn(async () => undefined) };
  const telemetry = { emit: vi.fn(async () => null) };
  const surface = { current: live };
  const launch = new LaunchCards({ briefs, live: { read: async () => surface.current }, conversations, audit, telemetry });
  const open = async (patch: { signed?: boolean; firstConversation?: boolean } = {}) => {
    const { brief } = await briefs.findOrCreate({ workspaceId: WORKSPACE, agentId: AGENT, operatorUserId: OPERATOR, operatorLanguage: "en" });
    briefs.briefs.set(brief.id, {
      ...brief,
      signedAt: patch.signed === false ? null : new Date("2026-12-01T10:00:00Z"),
      firstConversationId: patch.firstConversation ? CONVERSATION : null,
    });
    return brief.id;
  };
  const write = (briefId: string, key: string, value: unknown, status: "settled" | "proposed" | "declined" | "skipped" = "settled") =>
    briefs.writeSlot({ briefId, key: key as never, value, origin: "operator", status, sourceRef: null });
  return { briefs, conversations, audit, telemetry, surface, launch, open, write };
};

const routineDraft = {
  name: "change-booking",
  enabled: true,
  activation: { triggerDescription: "A guest wants to change a booking", gateRef: null, priority: 0, reentryMode: "once_per_conversation" as const },
  slots: [],
  steps: [{ stableStepId: "ask", kind: "chat" as const, toolRef: null, instruction: "Ask for the booking reference.", ordinal: 0, metadata: {} }],
  transitions: [],
  terminals: [{ stableStepId: "end", kind: "complete" as const, instruction: null, ordinal: 0 }],
};
const rule = (itemKey: string, name: string, kept: boolean) => ({
  itemKey, directive: { name, condition: { kind: "always" as const }, action: `Never ${name}.` }, origin: "generated" as const, kept,
});
const validation = { ok: true, diagnostics: [] };

describe("the go-live card", () => {
  it("shows the real state and what guests get once the assistant is live: kept rules, the routine and the greeting", async () => {
    const w = world({ published: false, hasPublicDoor: false });
    const briefId = await w.open();
    await w.write(briefId, "name", { text: "Mira" });
    await w.write(briefId, "never_list", { items: [
      rule("a", "promise prices", true),
      rule("b", "promise refunds", false),
    ] });
    await w.write(briefId, "routine", { draft: routineDraft, origin: "drafted", validation });
    await w.write(briefId, "voice", { index: 0, label: "Warm", line: "Plain words.", style: "Friendly and brief.", greeting: "Hello, I'm Mira.", sample: null, sourceRef: null, adjustment: null, greetingKept: true });

    expect(await w.launch.presentGoLive({ workspaceId: WORKSPACE, cardRef: { briefId } })).toEqual({
      agentId: AGENT,
      assistantName: "Mira",
      published: false,
      publicDoor: false,
      linkSwitchDefault: true,
      guestsGet: { rules: 1, routineName: "change-booking", greeting: true },
    });
  });

  it("counts the rules and the routine signing left as the jobs drafted them, and skips the unticked rule", async () => {
    const w = world();
    const briefId = await w.open();
    await w.write(briefId, "never_list", { items: [rule("a", "promise prices", true), rule("b", "promise refunds", false), rule("c", "give advice", true)] }, "proposed");
    await w.write(briefId, "routine", { draft: routineDraft, origin: "drafted", validation }, "proposed");
    expect(await w.launch.presentGoLive({ workspaceId: WORKSPACE, cardRef: { briefId } })).toMatchObject({ guestsGet: { rules: 2, routineName: "change-booking" } });
  });

  it("counts no rule when every one was unticked, and no routine that was skipped", async () => {
    const w = world();
    const briefId = await w.open();
    await w.write(briefId, "never_list", { items: [rule("a", "promise prices", false)] }, "declined");
    await w.write(briefId, "routine", {}, "skipped");
    expect(await w.launch.presentGoLive({ workspaceId: WORKSPACE, cardRef: { briefId } })).toMatchObject({ guestsGet: { rules: 0, routineName: null } });
  });

  it("leaves out what the operator unticked or the brief declined", async () => {
    const w = world();
    const briefId = await w.open();
    await w.write(briefId, "routine", { draft: routineDraft, origin: "drafted", validation }, "declined");
    expect(await w.launch.presentGoLive({ workspaceId: WORKSPACE, cardRef: { briefId } })).toMatchObject({ guestsGet: { rules: 0, routineName: null, greeting: false } });
  });

  it("shows nothing for a brief that is gone", async () => {
    expect(await world().launch.presentGoLive({ workspaceId: WORKSPACE, cardRef: { briefId: CONVERSATION } })).toBeNull();
  });

  it("accepts the answer only against the real state: published, and a public door when the link is on", async () => {
    const w = world({ published: false, hasPublicDoor: false });
    const briefId = await w.open();
    const answer = (linkEnabled: boolean) => w.launch.answerGoLive({ workspaceId: WORKSPACE, cardRef: { briefId }, answer: { published: true, linkEnabled } });

    await expect(answer(true)).rejects.toMatchObject({ statusCode: 409, code: "go_live_not_published" });
    w.surface.current = { published: true, hasPublicDoor: false };
    await expect(answer(true)).rejects.toMatchObject({ statusCode: 409, code: "go_live_link_off" });
    expect(await answer(false)).toBe("recorded");
    w.surface.current = { published: true, hasPublicDoor: true };
    expect(await answer(true)).toBe("recorded");
  });

  it("refuses the answer for a brief that is not signed or already completed", async () => {
    const w = world();
    const unsigned = await w.open({ signed: false });
    await expect(w.launch.answerGoLive({ workspaceId: WORKSPACE, cardRef: { briefId: unsigned }, answer: { published: true, linkEnabled: true } })).rejects.toMatchObject({ code: "card_stale" });
    const completedId = await w.open();
    w.briefs.briefs.set(completedId, { ...w.briefs.briefs.get(completedId)!, setupCompletedAt: new Date() });
    await expect(w.launch.answerGoLive({ workspaceId: WORKSPACE, cardRef: { briefId: completedId }, answer: { published: true, linkEnabled: true } })).rejects.toMatchObject({ code: "card_stale" });
  });
});

describe("the first-conversation card", () => {
  const facts = (overrides = {}) => ({
    conversationId: CONVERSATION, startedAt: new Date("2026-12-02T09:30:00Z"), channel: "anonymous" as const,
    routine: { routineId: "change-a-booking", outcome: "handoff" as const }, routineHandedOff: true, latestDelivery: "not_dispatched", ...overrides,
  });

  it("reports the time, channel, routine, the notice recorded but not sent, and the conversation to open", async () => {
    const w = world();
    const briefId = await w.open({ firstConversation: true });
    w.conversations.byId.set(CONVERSATION, facts());
    expect(await w.launch.presentFirstConversation({ workspaceId: WORKSPACE, cardRef: { briefId, conversationId: CONVERSATION } })).toEqual({
      conversationId: CONVERSATION,
      startedAt: "2026-12-02T09:30:00.000Z",
      channel: "anonymous",
      routine: { routineId: "change-a-booking", outcome: "handoff" },
      recipient: null,
      result: { kind: "mail_not_sent" },
      answeredBy: null,
    });
  });

  it("follows the delivery row on every presentation, so a queued notice reads as sent once dispatch records it", async () => {
    const w = world();
    const briefId = await w.open({ firstConversation: true });
    const ref = { briefId, conversationId: CONVERSATION };
    w.conversations.byId.set(CONVERSATION, facts({ latestDelivery: null }));
    expect(await w.launch.presentFirstConversation({ workspaceId: WORKSPACE, cardRef: ref })).toMatchObject({ result: { kind: "notice_queued" } });
    w.conversations.byId.set(CONVERSATION, facts({ latestDelivery: "sent", latestDeliveryRecipient: "maya@stillwater.example" }));
    expect(await w.launch.presentFirstConversation({ workspaceId: WORKSPACE, cardRef: ref })).toMatchObject({ result: { kind: "handoff_sent" }, recipient: "maya@stillwater.example" });
    // The address is shown only for a notice that went out; a refused or recorded one names no one.
    w.conversations.byId.set(CONVERSATION, facts({ latestDelivery: "skipped_cap", latestDeliveryRecipient: "maya@stillwater.example" }));
    const refused = await w.launch.presentFirstConversation({ workspaceId: WORKSPACE, cardRef: ref });
    expect(refused).toMatchObject({ result: { kind: "notice_refused", reason: "skipped_cap" }, recipient: null });
    w.conversations.byId.set(CONVERSATION, facts({ latestDelivery: "not_dispatched", latestDeliveryRecipient: "maya@stillwater.example" }));
    expect(await w.launch.presentFirstConversation({ workspaceId: WORKSPACE, cardRef: ref })).toMatchObject({ recipient: null });
  });

  it("says answered when nothing was handed off, with no routine", async () => {
    const w = world();
    const briefId = await w.open({ firstConversation: true });
    w.conversations.byId.set(CONVERSATION, facts({ routine: null, routineHandedOff: false, latestDelivery: null }));
    expect(await w.launch.presentFirstConversation({ workspaceId: WORKSPACE, cardRef: { briefId, conversationId: CONVERSATION } })).toMatchObject({ routine: null, result: { kind: "answered" } });
  });

  it("carries the operator's answer once given, and leaves the card out when the conversation is gone", async () => {
    const w = world();
    const briefId = await w.open({ firstConversation: true });
    const ref = { briefId, conversationId: CONVERSATION };
    w.conversations.byId.set(CONVERSATION, facts());
    await w.launch.answerFirstConversation({ workspaceId: WORKSPACE, operatorUserId: OPERATOR, cardRef: ref, answer: { by: "visitor" } });
    expect(await w.launch.presentFirstConversation({ workspaceId: WORKSPACE, cardRef: ref })).toMatchObject({ answeredBy: "visitor" });
    w.conversations.byId.delete(CONVERSATION);
    expect(await w.launch.presentFirstConversation({ workspaceId: WORKSPACE, cardRef: ref })).toBeNull();
  });

  it("records whose it was, completes setup, audits the answer and counts it; no id leaves the operator's own ids", async () => {
    const w = world();
    const briefId = await w.open({ firstConversation: true });
    const ref = { briefId, conversationId: CONVERSATION };

    expect(await w.launch.answerFirstConversation({ workspaceId: WORKSPACE, operatorUserId: OPERATOR, cardRef: ref, answer: { by: "operator" } })).toBe("recorded");

    const stored = w.briefs.briefs.get(briefId)!;
    expect(stored).toMatchObject({ firstConversationBy: "operator" });
    expect(stored.setupCompletedAt).toBeInstanceOf(Date);
    expect(w.audit.record).toHaveBeenCalledWith({ workspaceId: WORKSPACE, briefId, conversationId: CONVERSATION, operatorUserId: OPERATOR, by: "operator" });
    expect(w.telemetry.emit).toHaveBeenCalledWith(expect.objectContaining({
      eventType: "onboarding.first_conversation_marked",
      metadata: { briefId, agentId: AGENT, conversationId: CONVERSATION, by: "operator" },
    }));
  });

  it("settles a repeat of the same answer as recorded without a second audit, and another answer as already answered", async () => {
    const w = world();
    const briefId = await w.open({ firstConversation: true });
    const ref = { briefId, conversationId: CONVERSATION };
    const give = (by: "operator" | "visitor") => w.launch.answerFirstConversation({ workspaceId: WORKSPACE, operatorUserId: OPERATOR, cardRef: ref, answer: { by } });

    expect(await give("visitor")).toBe("recorded");
    expect(await give("visitor")).toBe("recorded");
    expect(await give("operator")).toBe("already_answered");
    expect(w.audit.record).toHaveBeenCalledTimes(1);
    expect(w.briefs.briefs.get(briefId)?.firstConversationBy).toBe("visitor");
  });

  it("refuses the answer on a brief whose job description is not signed, and completes nothing", async () => {
    const w = world();
    const briefId = await w.open({ signed: false, firstConversation: true });
    await expect(w.launch.answerFirstConversation({ workspaceId: WORKSPACE, operatorUserId: OPERATOR, cardRef: { briefId, conversationId: CONVERSATION }, answer: { by: "operator" } }))
      .rejects.toMatchObject({ statusCode: 409, code: "card_stale" });
    expect(w.briefs.briefs.get(briefId)?.setupCompletedAt).toBeNull();
    expect(w.audit.record).not.toHaveBeenCalled();
  });

  it("reads a run still open as a routine that is running", async () => {
    const w = world();
    const briefId = await w.open({ firstConversation: true });
    w.conversations.byId.set(CONVERSATION, facts({ routine: { routineId: "change-a-booking", outcome: null }, routineHandedOff: false, latestDelivery: null }));
    expect(await w.launch.presentFirstConversation({ workspaceId: WORKSPACE, cardRef: { briefId, conversationId: CONVERSATION } })).toMatchObject({ result: { kind: "routine_running" } });
  });

  it("refuses an answer about a conversation the brief does not hold as its first", async () => {
    const w = world();
    const briefId = await w.open({ firstConversation: true });
    await expect(w.launch.answerFirstConversation({
      workspaceId: WORKSPACE, operatorUserId: OPERATOR, cardRef: { briefId, conversationId: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d" }, answer: { by: "operator" },
    })).rejects.toMatchObject({ statusCode: 409, code: "card_stale" });
    expect(w.audit.record).not.toHaveBeenCalled();
  });

  it("keeps the answer when the audit or the count fails, since the answer is already made", async () => {
    const w = world();
    const briefId = await w.open({ firstConversation: true });
    w.audit.record.mockRejectedValueOnce(new Error("audit store down"));
    w.telemetry.emit.mockRejectedValueOnce(new Error("telemetry down"));
    expect(await w.launch.answerFirstConversation({ workspaceId: WORKSPACE, operatorUserId: OPERATOR, cardRef: { briefId, conversationId: CONVERSATION }, answer: { by: "operator" } })).toBe("recorded");
    expect(w.briefs.briefs.get(briefId)?.firstConversationBy).toBe("operator");
  });
});
