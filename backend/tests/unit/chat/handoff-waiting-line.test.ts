import { describe, expect, it, vi } from "vitest";

import { ConversationHandoffFollowUpReader } from "../../../src/modules/chat/services/actions/conversationHandoffFollowUp.js";
import { ConfiguredContactDeliveryResolver } from "../../../src/modules/chat/services/actions/contactSendActionHandler.js";
import { HandoffWaitingLine } from "../../../src/modules/chat/services/handoffWaitingLine.js";
import {
  LlmHandoffWaitingMessageGenerator,
  type HandoffFollowUp,
  type HandoffWaitingMessageInput,
} from "../../../src/shared/services/handoffWaitingMessageGenerator.js";
import type { ModelInferencePipeline } from "../../../src/shared/infra/llm/modelInferencePipeline.js";
import type { PreparedSession } from "../../../src/modules/chat/services/chatSessionPreparer.js";
import {
  humanOwnedRecord,
  REVIEW_AGENT_ID,
  REVIEW_WORKSPACE_ID,
  reviewServiceHarness,
} from "../../support/reviewTurnFixtures.js";

const WORKSPACE_ID = "ws_1";
const CONVERSATION_ID = "conv_1";

const sessionWith = (history: Array<{ role: string; content: string; source?: string }> = []): PreparedSession => ({
  history,
  conversation: { id: CONVERSATION_ID },
  userMessage: { id: "msg_1" },
}) as unknown as PreparedSession;

const waitingHandoff = { ...humanOwnedRecord(CONVERSATION_ID, 1), reason: "routine_handoff", takenOverAt: null };
const claimedHandoff = { ...waitingHandoff, ownerUserId: "user_1", takenOverAt: new Date("2026-10-01T09:00:00.000Z") };

const recordingGenerator = () => {
  const inputs: HandoffWaitingMessageInput[] = [];
  return {
    inputs,
    generator: { generate: async (input: HandoffWaitingMessageInput) => { inputs.push(input); return "line"; } },
  };
};

const turn = (overrides: Partial<Parameters<HandoffWaitingLine["forTurn"]>[0]> = {}) => ({
  workspaceId: WORKSPACE_ID,
  query: "Anyone there?",
  session: sessionWith(),
  ownership: waitingHandoff,
  signal: undefined,
  ...overrides,
});

describe("HandoffWaitingLine", () => {
  it.each<HandoffFollowUp>(["joining", "team_reply", "team_reply_by_email"])(
    "words an unclaimed hand-off from its route: %s",
    async (followUp) => {
      const { generator, inputs } = recordingGenerator();
      const line = new HandoffWaitingLine(generator, { read: async () => followUp });

      await expect(line.forTurn(turn())).resolves.toBe("line");
      expect(inputs.map((input) => input.followUp)).toEqual([followUp]);
    },
  );

  it("says a teammate is joining once one has claimed the conversation, whatever the route", async () => {
    const { generator, inputs } = recordingGenerator();
    const read = vi.fn(async (): Promise<HandoffFollowUp> => "team_reply_by_email");
    const line = new HandoffWaitingLine(generator, { read });

    await line.forTurn(turn({ ownership: claimedHandoff }));

    expect(inputs.map((input) => input.followUp)).toEqual(["joining"]);
    expect(read).not.toHaveBeenCalled();
  });

  it("stays silent once a teammate has replied", async () => {
    const { generator, inputs } = recordingGenerator();
    const line = new HandoffWaitingLine(generator, { read: async () => "team_reply" });

    const session = sessionWith([{ role: "assistant", content: "Hi, I can help.", source: "human_agent" }]);

    await expect(line.forTurn(turn({ session }))).resolves.toBe("");
    expect(inputs).toEqual([]);
  });

  it("renders nothing rather than failing the turn when the route cannot be read", async () => {
    const { generator, inputs } = recordingGenerator();
    const line = new HandoffWaitingLine(generator, { read: async () => { throw new Error("database unavailable"); } });

    await expect(line.forTurn(turn())).resolves.toBe("");
    expect(inputs).toEqual([]);
  });
});

describe("ChatService on a conversation waiting for a person", () => {
  const waitingService = () => reviewServiceHarness({
    ownership: { ...waitingHandoff, workspaceId: REVIEW_WORKSPACE_ID },
    handoffFollowUpReader: { read: async () => "team_reply" },
  });
  const message = { workspaceId: REVIEW_WORKSPACE_ID, agentId: REVIEW_AGENT_ID, query: "Anyone there?" };

  it("words the line from the hand-off's route when answering in one piece", async () => {
    const harness = await waitingService();
    const response = await harness.service.answer({ ...message, conversationId: harness.conversation.id, stream: false });

    expect(response.ownership).toEqual({ state: "human_owned", suppressed: true });
    expect(harness.handoffWaitingMessageGenerator.generate).toHaveBeenCalledWith(expect.objectContaining({ followUp: "team_reply" }));
  });

  it("words the line from the hand-off's route when streaming", async () => {
    const harness = await waitingService();
    const events = [];
    for await (const event of harness.service.streamAnswer({ ...message, conversationId: harness.conversation.id, stream: true })) {
      events.push(event.type);
    }

    expect(events.at(-1)).toBe("done");
    expect(harness.handoffWaitingMessageGenerator.generate).toHaveBeenCalledWith(expect.objectContaining({ followUp: "team_reply" }));
  });
});

describe("ConversationHandoffFollowUpReader", () => {
  const target = (overrides: { emails?: string[]; webhook?: { url: string } | null; via?: string } = {}) => ({
    emails: overrides.emails ?? [],
    webhook: overrides.webhook ?? null,
    via: overrides.via ?? "contact_human",
    recipientsFromWorkspaceOwner: false,
  }) as Awaited<ReturnType<ConfiguredContactDeliveryResolver["resolve"]>>;
  const emailRoute = target({ emails: ["team@shop.example"] });

  const request = (overrides: { skillName?: string | null; collected?: Record<string, unknown>; replyToSlot?: string } = {}) => ({
    skillName: overrides.skillName ?? null,
    payload: {
      reason: "routine_handoff",
      ...(overrides.collected ? { collected: overrides.collected } : {}),
      ...(overrides.replyToSlot ? { notice: { replyToSlot: overrides.replyToSlot } } : {}),
    },
  });

  const readWith = async (input: {
    route: ReturnType<typeof target>;
    noticeRequest?: ReturnType<typeof request> | null;
    liveTakeover?: boolean;
  }) => {
    const resolve = vi.fn(async () => input.route);
    const reader = new ConversationHandoffFollowUpReader(
      { findLatestForConversation: async () => input.noticeRequest ?? null },
      { resolve },
      { isConfigured: async () => input.liveTakeover ?? false },
    );
    return { followUp: await reader.read({ workspaceId: WORKSPACE_ID, conversationId: CONVERSATION_ID }), resolve };
  };

  it("keeps the live line for a hand-off only the Inbox shows", async () => {
    const { followUp } = await readWith({ route: target({ via: "contact_human_off" }), noticeRequest: request() });
    expect(followUp).toBe("joining");
  });

  it("keeps the live line when a teammate can take over from the escalation channel, even with email set up", async () => {
    const { followUp } = await readWith({ route: emailRoute, noticeRequest: request(), liveTakeover: true });
    expect(followUp).toBe("joining");
  });

  it("promises a reply, not a join, when the hand-off goes out by email", async () => {
    const { followUp } = await readWith({ route: emailRoute, noticeRequest: request() });
    expect(followUp).toBe("team_reply");
  });

  it("promises a reply, not a join, when the hand-off goes to a webhook", async () => {
    const { followUp } = await readWith({ route: target({ webhook: { url: "https://hooks.shop.example/in" } }), noticeRequest: request() });
    expect(followUp).toBe("team_reply");
  });

  it("reads the route of the notify skill the hand-off named", async () => {
    const { resolve } = await readWith({ route: emailRoute, noticeRequest: request({ skillName: "notify_bookings" }) });
    expect(resolve).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      conversationId: CONVERSATION_ID,
      skillName: "notify_bookings",
    });
  });

  it("falls back to the agent's default route when the hand-off queued no notice", async () => {
    const { followUp, resolve } = await readWith({ route: emailRoute });
    expect(followUp).toBe("team_reply");
    expect(resolve).toHaveBeenCalledWith({ workspaceId: WORKSPACE_ID, conversationId: CONVERSATION_ID, skillName: null });
  });

  it("names email as the place when the ending replies to an address the visitor gave", async () => {
    const { followUp } = await readWith({
      route: emailRoute,
      noticeRequest: request({ collected: { contact_email: "visitor@mail.example" }, replyToSlot: "contact_email" }),
    });
    expect(followUp).toBe("team_reply_by_email");
  });

  it("does not guess the place from an address the ending does not reply to", async () => {
    const { followUp } = await readWith({
      route: emailRoute,
      noticeRequest: request({ collected: { colleague_email: "someone@mail.example" } }),
    });
    expect(followUp).toBe("team_reply");
  });

  it("does not name email when the reply-to field holds no usable address", async () => {
    const { followUp } = await readWith({
      route: emailRoute,
      noticeRequest: request({ collected: { contact_email: "•••" }, replyToSlot: "contact_email" }),
    });
    expect(followUp).toBe("team_reply");
  });
});

describe("LlmHandoffWaitingMessageGenerator", () => {
  const promptFor = async (followUp: HandoffFollowUp): Promise<string> => {
    const prompts: string[] = [];
    const inference = {
      complete: async (input: { prompt: string }) => { prompts.push(input.prompt); return { text: " line " }; },
    } as unknown as ModelInferencePipeline;
    await new LlmHandoffWaitingMessageGenerator(inference).generate({ query: "Hallo?", history: [], followUp });
    return prompts.join();
  };

  it("gives the model only the follow-up this hand-off has", async () => {
    const joining = await promptFor("joining");
    const reply = await promptFor("team_reply");
    const byEmail = await promptFor("team_reply_by_email");

    expect(joining).toContain("telling them a teammate is joining");
    expect(reply).not.toContain("telling them a teammate is joining");
    expect(byEmail).not.toContain("telling them a teammate is joining");
    expect(reply).not.toContain("email");
    expect(byEmail).toContain("by email");
    // The route says how the team is told, not whether somebody happens to be at the Inbox.
    expect(`${reply}${byEmail}`).not.toContain("Nobody");
    for (const prompt of [joining, reply, byEmail]) {
      expect(prompt).toContain("Hallo?");
      expect(prompt).not.toContain("{{");
    }
  });
});
