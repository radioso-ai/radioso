import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  OperatorCopilotService,
  createCopilotCardRegistry,
  type CopilotCardType,
  type CopilotSseEvent,
} from "../../../src/modules/operatorCopilot/public.js";
import { noContributedCopilotProposals } from "../../../src/modules/operatorCopilot/proposalContribution.js";
import type { AgentTraceEvent } from "../../../src/shared/agent-runtime/index.js";
import { InMemoryCopilotRepository } from "../../support/inMemoryCopilotRepository.js";

const workspaceId = "workspace-1";
const operatorUserId = "operator-1";

const questionCard = (overrides: Partial<CopilotCardType<{ chip: number }>> = {}): CopilotCardType<{ chip: number }> => ({
  cardType: "question",
  permissions: ["workspace.agents.manage"],
  answerSchema: z.object({ chip: z.number().int().min(0).max(2) }).strict(),
  present: async ({ cardRef }) => ({ slot: cardRef.slot, guesses: ["Parking", "Shuttle", "Breakfast"] }),
  answer: vi.fn(async () => "recorded" as const),
  ...overrides,
});

const setup = (options: { cardTypes?: ReadonlyArray<CopilotCardType<{ chip: number }>>; trace?: (cardId: string | null) => AgentTraceEvent[]; permitted?: boolean; reserveRelease?: () => Promise<void>; registry?: false } = {}) => {
  const repository = new InMemoryCopilotRepository();
  const order: string[] = [];
  let showCardId: string | null = null;
  const runStreaming = vi.fn((_request: { systemPrompt: string; userMessage: string }) => {
    order.push("model");
    const events = options.trace?.(showCardId) ?? [];
    return {
      events: (async function* () { for (const event of events) yield event; })(),
      result: Promise.resolve({ terminatedReason: "completed" as const, finalMessage: "Got it.", stepsTaken: 1, toolResultTokensUsed: 0, wallTimeMs: 1 }),
    };
  });
  const release = vi.fn(options.reserveRelease ?? (async () => {}));
  const service = new OperatorCopilotService({
    contributedProposals: noContributedCopilotProposals,
    repository,
    threads: repository,
    ...(options.registry === false ? {} : { mode: { cards: createCopilotCardRegistry(options.cardTypes ?? [questionCard()]), modes: { modeFor: async () => ({ mode: "default" as const }), onboardingTurnsUsed: async () => 0 }, context: { id: "none", contribute: async () => null } } }),
    capabilityRunner: { runStreaming },
    usageLimitPolicy: { reserveAnswer: vi.fn(async () => ({ commit: vi.fn(async () => {}), release })), reserveDocument: vi.fn(), reserveIndexedStorage: vi.fn(), reserveMonthlyIndexedContent: vi.fn(), recordVoiceTime: vi.fn() },
    auditService: { record: vi.fn(async () => {}) },
    prompt: "system",
    workspaceRouteKeyResolver: { resolveWorkspaceKey: async () => "acme" },
    currentAuthorization: { hasAllPermissions: async () => options.permitted ?? true },
    tools: [],
  });
  const turn = async (conversationId: string, cardAnswer?: { cardId: string; answer: unknown }) => {
    const events: CopilotSseEvent[] = [];
    for await (const event of service.runTurn({
      surface: "dashboard",
      workspaceId,
      accountId: "account-1",
      operatorUserId,
      conversationId,
      message: "Parking",
      ...(cardAnswer ? { cardAnswer } : {}),
      pageContext: { view: "other", agentId: null, conversationId: null, selection: null, entities: [] },
      permissions: new Set(["workspace.agents.manage"]),
    })) events.push(event);
    return events;
  };
  const thread = async () => (await repository.createConversation({ workspaceId, operatorUserId, title: null })).id;
  const showCard = async (conversationId: string) => {
    const card = await repository.createCard({ workspaceId, conversationId, cardType: "question", cardRef: { briefId: "brief-1", slot: "first_question" } });
    showCardId = card.id;
    return card;
  };
  /** A card on a Ray message already in the thread: the one an operator can answer. */
  const postedCard = async (conversationId: string) => {
    const card = await showCard(conversationId);
    const message = await repository.createMessage({ conversationId, role: "copilot", content: "Which of these comes up most?", outcome: "completed" });
    await repository.attachCardsToMessage({ workspaceId, conversationId, cardIds: [card.id], messageId: message.id });
    return card;
  };
  return { service, repository, runStreaming, release, order, turn, thread, showCard, postedCard };
};

const shown = (cardId: string | null): AgentTraceEvent[] => [
  { kind: "tool_call_completed", stepIndex: 0, toolName: "show_onboarding_card", callId: "call-1", output: { cardId, cardType: "question" }, resultTokens: 10, latencyMs: 5, at: 1 },
];

describe("cards on Ray's messages", () => {
  it("streams a card a tool showed and shows the same card on the message after a reload", async () => {
    const harness = setup({ trace: shown });
    const conversationId = await harness.thread();
    await harness.showCard(conversationId);

    const events = await harness.turn(conversationId);
    const live = events.find((event) => event.event === "card");
    const reloaded = await harness.service.get(workspaceId, operatorUserId, conversationId);
    const reply = reloaded?.messages.find((message) => message.role === "copilot");

    expect(live?.data).toEqual({ cardId: expect.any(String), cardType: "question", data: { slot: "first_question", guesses: ["Parking", "Shuttle", "Breakfast"] }, answeredAt: null, answerMessageId: null });
    expect(reply?.cards).toEqual([live?.data]);
  });

  it("streams no card for an id this conversation does not hold", async () => {
    const harness = setup({ trace: () => shown("00000000-0000-4000-8000-000000000000") });
    const events = await harness.turn(await harness.thread());
    expect(events.some((event) => event.event === "card")).toBe(false);
  });

  it("streams no card already on an earlier message, so the live thread shows it where a reload does", async () => {
    const harness = setup({ trace: shown });
    const conversationId = await harness.thread();
    const card = await harness.postedCard(conversationId);

    const events = await harness.turn(conversationId);
    const reloaded = await harness.service.get(workspaceId, operatorUserId, conversationId);

    expect(events.some((event) => event.event === "card")).toBe(false);
    expect(reloaded?.messages.filter((message) => (message.cards ?? []).length > 0).map((message) => message.cards?.map((view) => view.cardId))).toEqual([[card.id]]);
  });

  it("leaves a card whose subject is gone out of the reload", async () => {
    const harness = setup({ trace: shown, cardTypes: [questionCard({ present: async () => null })] });
    const conversationId = await harness.thread();
    await harness.showCard(conversationId);
    await harness.turn(conversationId);
    const reloaded = await harness.service.get(workspaceId, operatorUserId, conversationId);
    expect(reloaded?.messages.find((message) => message.role === "copilot")?.cards ?? []).toEqual([]);
  });
});

describe("a card answer", () => {
  it("is settled with the card's owner before the model runs, and the turn's operator message becomes its receipt", async () => {
    const answer = vi.fn(async () => { harness.order.push("answer"); return "recorded" as const; });
    const harness = setup({ cardTypes: [questionCard({ answer })] });
    const conversationId = await harness.thread();
    const card = await harness.postedCard(conversationId);

    await harness.turn(conversationId, { cardId: card.id, answer: { chip: 1 } });

    expect(harness.order).toEqual(["answer", "model"]);
    expect(answer).toHaveBeenCalledWith({ workspaceId, operatorUserId, cardId: card.id, cardRef: { briefId: "brief-1", slot: "first_question" }, answer: { chip: 1 } });
    const operatorMessage = harness.repository.messages.find((message) => message.role === "operator");
    expect(harness.repository.cards[0]).toMatchObject({ answeredAt: expect.any(Date), answerMessageId: operatorMessage?.id });
    expect(harness.runStreaming.mock.calls[0][0].userMessage).toContain('"question"');
  });

  it("is refused when it does not fit the card, naming where without echoing it", async () => {
    const answer = vi.fn(async () => "recorded" as const);
    const harness = setup({ cardTypes: [questionCard({ answer })] });
    const conversationId = await harness.thread();
    const card = await harness.postedCard(conversationId);

    await expect(harness.turn(conversationId, { cardId: card.id, answer: { chip: 7 } })).rejects.toMatchObject({ statusCode: 400, code: "invalid_card_answer", details: { issues: [{ path: "chip", code: "too_big" }] } });
    expect(answer).not.toHaveBeenCalled();
    expect(harness.runStreaming).not.toHaveBeenCalled();
    expect(harness.release).toHaveBeenCalledOnce();
    expect(harness.repository.conversations[0].status).toBe("idle");
  });

  it("is taken once: a second answer to the same card is a conflict", async () => {
    const harness = setup();
    const conversationId = await harness.thread();
    const card = await harness.postedCard(conversationId);
    await harness.turn(conversationId, { cardId: card.id, answer: { chip: 0 } });

    await expect(harness.turn(conversationId, { cardId: card.id, answer: { chip: 2 } })).rejects.toMatchObject({ statusCode: 409, code: "card_already_answered" });
    expect(harness.repository.conversations[0].status).toBe("idle");
  });

  it("leaves the card open when its owner refuses the answer, so the operator can answer again", async () => {
    const harness = setup({ cardTypes: [questionCard({ answer: async () => { throw new Error("brief is signed"); } })] });
    const conversationId = await harness.thread();
    const card = await harness.postedCard(conversationId);

    await expect(harness.turn(conversationId, { cardId: card.id, answer: { chip: 0 } })).rejects.toThrow("brief is signed");
    expect(harness.repository.cards[0].answeredAt).toBeNull();
    expect(harness.repository.conversations[0].status).toBe("idle");
  });

  it("finds only the conversation's own cards", async () => {
    const harness = setup();
    const other = await harness.thread();
    const card = await harness.postedCard(other);
    const conversationId = await harness.thread();

    await expect(harness.turn(conversationId, { cardId: card.id, answer: { chip: 0 } })).rejects.toMatchObject({ statusCode: 404, code: "card_not_found" });
  });

  it("is refused for an operator who does not hold the card's permissions", async () => {
    const harness = setup({ permitted: false });
    const conversationId = await harness.thread();
    const card = await harness.postedCard(conversationId);

    await expect(harness.turn(conversationId, { cardId: card.id, answer: { chip: 0 } })).rejects.toMatchObject({ statusCode: 403 });
    expect(harness.repository.cards[0].answeredAt).toBeNull();
  });

  it("is refused for a card no message carries yet, before its owner hears of it", async () => {
    const answer = vi.fn(async () => "recorded" as const);
    const harness = setup({ cardTypes: [questionCard({ answer })] });
    const conversationId = await harness.thread();
    const card = await harness.showCard(conversationId);

    await expect(harness.turn(conversationId, { cardId: card.id, answer: { chip: 0 } })).rejects.toMatchObject({ statusCode: 404, code: "card_not_found" });
    expect(answer).not.toHaveBeenCalled();
  });

  it("is a card that is not found when the deployment registers no card types", async () => {
    const harness = setup({ registry: false });
    const conversationId = await harness.thread();
    const card = await harness.postedCard(conversationId);

    await expect(harness.turn(conversationId, { cardId: card.id, answer: { chip: 0 } })).rejects.toMatchObject({ statusCode: 404, code: "card_not_found" });
    expect(harness.repository.conversations[0].status).toBe("idle");
  });

  it("reaches the owner before the card is marked, so an answer cut off between the two settles when the operator answers again", async () => {
    const kept = new Map<string, number>();
    const answer = vi.fn(async ({ cardId, answer: given }: { cardId: string; answer: { chip: number } }) => {
      const first = kept.get(cardId);
      if (first === undefined) kept.set(cardId, given.chip);
      return first === undefined || first === given.chip ? "recorded" as const : "already_answered" as const;
    });
    const harness = setup({ cardTypes: [questionCard({ answer })] });
    const conversationId = await harness.thread();
    const card = await harness.postedCard(conversationId);
    vi.spyOn(harness.repository, "markCardAnswered").mockRejectedValueOnce(new Error("connection reset"));

    await expect(harness.turn(conversationId, { cardId: card.id, answer: { chip: 1 } })).rejects.toThrow("connection reset");
    expect(kept.get(card.id)).toBe(1);
    expect(harness.repository.cards[0].answeredAt).toBeNull();

    await harness.turn(conversationId, { cardId: card.id, answer: { chip: 1 } });
    expect(harness.repository.cards[0].answeredAt).toEqual(expect.any(Date));
  });

  it("is a conflict when the owner already holds another answer, and the card then shows as answered", async () => {
    const harness = setup({ cardTypes: [questionCard({ answer: vi.fn(async () => "already_answered" as const) })] });
    const conversationId = await harness.thread();
    const card = await harness.postedCard(conversationId);

    await expect(harness.turn(conversationId, { cardId: card.id, answer: { chip: 2 } })).rejects.toMatchObject({ statusCode: 409, code: "card_already_answered" });
    expect(harness.repository.cards[0].answeredAt).toEqual(expect.any(Date));
    expect(harness.runStreaming).not.toHaveBeenCalled();
  });
});

describe("a thread's head", () => {
  it("names the newest message and whether a turn runs, for the operator's own conversation only", async () => {
    const harness = setup();
    const conversationId = await harness.thread();
    expect(await harness.service.head(workspaceId, operatorUserId, conversationId)).toEqual({ latestMessageId: null, status: "idle" });
    await harness.turn(conversationId);
    const latest = harness.repository.messages.at(-1);
    expect(await harness.service.head(workspaceId, operatorUserId, conversationId)).toEqual({ latestMessageId: latest?.id, status: "idle" });
    expect(await harness.service.head(workspaceId, "someone-else", conversationId)).toBeNull();
  });
});
