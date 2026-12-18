import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  copilotProactiveMessageJob,
  createCopilotProactiveMessageHandler,
  createCopilotProactiveMessages,
  type CopilotProactiveMessage,
} from "../../../src/modules/operatorCopilot/proactiveMessages.js";
import { createCopilotCardRegistry, type CopilotCardType } from "../../../src/modules/operatorCopilot/messageCards.js";
import { NonRetryableBackgroundJobError, type BackgroundJobHandlerRegistration } from "../../../src/shared/background-jobs/index.js";
import { InMemoryCopilotRepository } from "../../support/inMemoryCopilotRepository.js";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const operatorUserId = "22222222-2222-4222-8222-222222222222";

type RunStreaming = (request: { systemPrompt: string; userMessage: string; temperature?: number }, tools: readonly unknown[]) => { events: AsyncIterable<never>; result: Promise<{ terminatedReason: "completed"; finalMessage: string | null; stepsTaken: number; toolResultTokensUsed: number; wallTimeMs: number }> };

const replying = (...replies: Array<string | Error>): ReturnType<typeof vi.fn<RunStreaming>> => {
  let call = 0;
  return vi.fn<RunStreaming>(() => {
    const reply = replies[Math.min(call, replies.length - 1)];
    call += 1;
    return {
      events: (async function* () {})(),
      result: reply instanceof Error ? Promise.reject(reply) : Promise.resolve({ terminatedReason: "completed" as const, finalMessage: reply, stepsTaken: 1, toolResultTokensUsed: 0, wallTimeMs: 1 }),
    };
  });
};

const firstAnswerType: CopilotCardType = {
  cardType: "first_answer",
  permissions: [],
  answerSchema: z.object({}),
  present: async () => ({}),
  answer: async () => "recorded",
};
const cards = createCopilotCardRegistry([firstAnswerType]);

const setup = (runStreaming = replying("Your assistant's first answer is ready. Have a look at the card below.")) => {
  const repository = new InMemoryCopilotRepository();
  const incrementCounter = vi.fn();
  const warn = vi.fn();
  const handler = createCopilotProactiveMessageHandler({
    threads: repository,
    cards,
    capabilityRunner: { runStreaming },
    prompt: "You are Ray.",
    workspaceRouteKeyResolver: { resolveWorkspaceKey: async () => "acme" },
    metrics: { incrementCounter },
    logger: { warn },
  });
  const message = async (attach?: CopilotProactiveMessage["attach"]): Promise<CopilotProactiveMessage> => ({
    workspaceId,
    conversationId: (await repository.createConversation({ workspaceId, operatorUserId, title: null })).id,
    operatorUserId,
    eventId: "onboarding.first_answer_ready:brief-1:question-1",
    event: { kind: "onboarding.first_answer_ready", facts: { briefId: "brief-1", assistantName: null, pagesRead: 41 } },
    language: "de",
    ...(attach ? { attach } : {}),
  });
  const run = (payload: CopilotProactiveMessage, attempt = 1) => handler.run(copilotProactiveMessageJob.payload.parse(payload), { jobId: "job-1", attempt, signal: new AbortController().signal });
  const deadLetter = (payload: CopilotProactiveMessage) => handler.onDeadLetter?.(payload, { jobId: "job-1", attempt: copilotProactiveMessageJob.policy.maxAttempts, idempotencyKey: null, error: "Error", cause: undefined, transaction: {} as Parameters<NonNullable<BackgroundJobHandlerRegistration["onDeadLetter"]>>[1]["transaction"] });
  return { repository, handler, run, deadLetter, message, runStreaming, incrementCounter, warn };
};

const firstAnswerCard = { card: { cardType: "first_answer", cardRef: { briefId: "brief-1" } } } as const;

describe("a proactive message", () => {
  it("is written by the model from the event's facts and posted with its card, without ever holding the thread", async () => {
    const harness = setup();
    const payload = await harness.message(firstAnswerCard);
    const acquire = vi.spyOn(harness.repository, "acquireTurn");

    await harness.run(payload);

    expect(acquire).not.toHaveBeenCalled();
    const posted = harness.repository.messages.filter((message) => message.conversationId === payload.conversationId);
    expect(posted).toEqual([expect.objectContaining({ role: "copilot", content: "Your assistant's first answer is ready. Have a look at the card below.", outcome: "completed" })]);
    expect(harness.repository.cards).toEqual([expect.objectContaining({ conversationId: payload.conversationId, messageId: posted[0].id, cardType: "first_answer", cardRef: { briefId: "brief-1" } })]);
    expect(harness.repository.conversations[0].status).toBe("idle");
    const [request, tools] = harness.runStreaming.mock.calls[0];
    expect(tools).toEqual([]);
    expect(request.userMessage).toContain('"pagesRead":41');
    expect(request.userMessage).toContain("onboarding.first_answer_ready");
    expect(request.userMessage).toContain("de");
    expect(request).not.toHaveProperty("temperature");
    expect(harness.incrementCounter).toHaveBeenCalledWith("copilot_proactive_messages_total", expect.objectContaining({ labels: { event: "onboarding.first_answer_ready", outcome: "posted" } }));
  });

  it("waits for a turn that is running: the attempt fails before any model call so the job retries, and nothing is written", async () => {
    const harness = setup();
    const payload = await harness.message(firstAnswerCard);
    await harness.repository.acquireTurn({ id: payload.conversationId, workspaceId, operatorUserId });

    const attempt = harness.run(payload);

    await expect(attempt).rejects.toThrow();
    await expect(attempt).rejects.not.toBeInstanceOf(NonRetryableBackgroundJobError);
    expect(harness.runStreaming).not.toHaveBeenCalled();
    expect(harness.repository.messages).toEqual([]);
    expect(harness.repository.conversations[0].status).toBe("running");
    expect(harness.incrementCounter).toHaveBeenCalledWith("copilot_proactive_messages_total", expect.objectContaining({ labels: { event: "onboarding.first_answer_ready", outcome: "lock_busy" } }));
  });

  it("retries a busy thread at 2, 4, 8, 15 and then every 30 seconds, long enough to outlast a turn", () => {
    expect(copilotProactiveMessageJob.onDuplicateKey).toBe("ignore");
    expect(copilotProactiveMessageJob.policy.retryDelaysSeconds).toEqual([2, 4, 8, 15, 30]);
    const delays = copilotProactiveMessageJob.policy.retryDelaysSeconds ?? [];
    const waited = Array.from({ length: copilotProactiveMessageJob.policy.maxAttempts - 1 }, (_, index) => delays[Math.min(index, delays.length - 1)]).reduce((total, seconds) => total + seconds, 0);
    expect(waited).toBeGreaterThan(90);
  });

  it("is skipped when its conversation is gone", async () => {
    const harness = setup();
    const payload = { ...(await harness.message()), conversationId: "33333333-3333-4333-8333-333333333333" };
    await expect(harness.run(payload)).resolves.toEqual({ skipped: "conversation_gone" });
    expect(harness.runStreaming).not.toHaveBeenCalled();
  });

  it("posts its card with no words when the model fails three times", async () => {
    const runStreaming = replying(new Error("provider unavailable"), new Error("provider unavailable"), new Error("provider unavailable"), "too late");
    const harness = setup(runStreaming);
    const payload = await harness.message(firstAnswerCard);

    await harness.run(payload);

    expect(runStreaming).toHaveBeenCalledTimes(3);
    expect(harness.repository.messages).toEqual([expect.objectContaining({ role: "copilot", content: "" })]);
    expect(harness.repository.cards).toHaveLength(1);
    expect(harness.warn).toHaveBeenCalledWith(expect.objectContaining({ failure: "model_failed" }), expect.any(String));
    expect(JSON.stringify(harness.warn.mock.calls)).not.toContain("pagesRead");
  });

  it("asks again after an empty reply, and keeps the first usable one", async () => {
    const runStreaming = replying("  ", "Ready when you are.");
    const harness = setup(runStreaming);
    await harness.run(await harness.message());
    expect(runStreaming).toHaveBeenCalledTimes(2);
    expect(harness.repository.messages[0].content).toBe("Ready when you are.");
  });

  it("is written once: a rerun of the same event finds the first post before asking the model again", async () => {
    const harness = setup();
    const payload = await harness.message(firstAnswerCard);
    await harness.run(payload);
    await harness.run(payload);
    expect(harness.runStreaming).toHaveBeenCalledTimes(1);
    expect(harness.repository.messages).toHaveLength(1);
    expect(harness.repository.cards).toHaveLength(1);
    expect(harness.incrementCounter).toHaveBeenLastCalledWith("copilot_proactive_messages_total", expect.objectContaining({ labels: { event: "onboarding.first_answer_ready", outcome: "duplicate" } }));
  });
});

describe("a proactive message and a running turn", () => {
  it("waits when a turn starts while the line is being written, and leaves the thread to the turn", async () => {
    let harness: ReturnType<typeof setup> | null = null;
    let payload: CopilotProactiveMessage | null = null;
    const runStreaming = vi.fn<RunStreaming>(() => ({
      events: (async function* () {})(),
      result: (async () => {
        if (harness && payload) await harness.repository.acquireTurn({ id: payload.conversationId, workspaceId, operatorUserId });
        return { terminatedReason: "completed" as const, finalMessage: "Ready.", stepsTaken: 1, toolResultTokensUsed: 0, wallTimeMs: 1 };
      })(),
    }));
    harness = setup(runStreaming);
    payload = await harness.message(firstAnswerCard);

    await expect(harness.run(payload)).rejects.not.toBeInstanceOf(NonRetryableBackgroundJobError);

    expect(harness.repository.messages).toEqual([]);
    expect(harness.repository.conversations[0].status).toBe("running");
  });

  it("posts on its last attempt even while a turn runs, so its card is never lost", async () => {
    const harness = setup();
    const payload = await harness.message(firstAnswerCard);
    await harness.repository.acquireTurn({ id: payload.conversationId, workspaceId, operatorUserId });

    await harness.run(payload, copilotProactiveMessageJob.policy.maxAttempts);

    expect(harness.repository.messages).toEqual([expect.objectContaining({ role: "copilot", content: "Your assistant's first answer is ready. Have a look at the card below." })]);
    expect(harness.repository.cards).toEqual([expect.objectContaining({ cardType: "first_answer" })]);
    expect(harness.repository.conversations[0].status).toBe("running");
  });

  it("posts its card with no words when the job is dead-lettered, and only once", async () => {
    const harness = setup();
    const payload = await harness.message(firstAnswerCard);
    await harness.repository.acquireTurn({ id: payload.conversationId, workspaceId, operatorUserId });

    await harness.deadLetter(payload);
    await harness.deadLetter(payload);

    expect(harness.runStreaming).not.toHaveBeenCalled();
    expect(harness.repository.messages).toEqual([expect.objectContaining({ role: "copilot", content: "" })]);
    expect(harness.repository.cards).toHaveLength(1);
  });
});

describe("a proactive message's usage", () => {
  it("records each model try under its own key, per job attempt", async () => {
    const runStreaming = replying(new Error("provider unavailable"), "Ready.");
    const harness = setup(runStreaming);
    const payload = await harness.message();

    await harness.run(payload, 3);

    const requestIds = runStreaming.mock.calls.map(([request]) => (request as { usageContext?: { requestId?: string } }).usageContext?.requestId);
    expect(requestIds).toEqual(["job-1:3:1", "job-1:3:2"]);
  });
});

describe("a proactive message's card", () => {
  it("is refused before any model call when its type is not registered", async () => {
    const harness = setup();
    const payload = await harness.message({ card: { cardType: "unknown_card", cardRef: {} } });

    await expect(harness.run(payload)).rejects.toBeInstanceOf(NonRetryableBackgroundJobError);
    expect(harness.runStreaming).not.toHaveBeenCalled();
    expect(harness.repository.messages).toEqual([]);
  });

  it("has a type the card table accepts: no dots", () => {
    const withDot = { workspaceId, conversationId: workspaceId, operatorUserId, eventId: "e", event: { kind: "onboarding.opened", facts: {} }, language: null, attach: { card: { cardType: "onboarding.sources", cardRef: {} } } };
    expect(copilotProactiveMessageJob.payload.safeParse(withDot).success).toBe(false);
  });
});

describe("asking Ray to write", () => {
  it("enqueues one job per event and conversation", async () => {
    const enqueue = vi.fn(async () => ({ inserted: true as const, jobId: "job-1" }));
    const harness = setup();
    const payload = await harness.message(firstAnswerCard);

    await createCopilotProactiveMessages({ enqueue }, cards).post(payload);

    expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({
      kind: "copilot.proactive_message",
      onDuplicateKey: "ignore",
      idempotencyKey: `${payload.conversationId}:${payload.eventId}`,
      payload: expect.objectContaining({ event: payload.event, attach: firstAnswerCard }),
    }));
  });

  it("refuses facts that are not ids, counts, enums or short names", async () => {
    const harness = setup();
    const payload = await harness.message();
    const withText = { ...payload, event: { ...payload.event, facts: { page: { text: "Parking is free on Sundays." } } } } as unknown as CopilotProactiveMessage;
    await expect(createCopilotProactiveMessages({ enqueue: vi.fn() }, cards).post(withText)).rejects.toThrow();
  });

  it("refuses a card type this deployment does not register, before anything is queued", async () => {
    const enqueue = vi.fn();
    const harness = setup();
    const payload = await harness.message({ card: { cardType: "unknown_card", cardRef: {} } });
    await expect(createCopilotProactiveMessages({ enqueue }, cards).post(payload)).rejects.toThrow();
    expect(enqueue).not.toHaveBeenCalled();
  });
});
