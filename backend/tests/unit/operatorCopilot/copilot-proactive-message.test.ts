import { describe, expect, it, vi } from "vitest";

import {
  copilotProactiveMessageJob,
  createCopilotProactiveMessageHandler,
  createCopilotProactiveMessages,
  type CopilotProactiveMessage,
} from "../../../src/modules/operatorCopilot/proactiveMessages.js";
import { NonRetryableBackgroundJobError } from "../../../src/shared/background-jobs/index.js";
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

const setup = (runStreaming = replying("Your assistant's first answer is ready. Have a look at the card below.")) => {
  const repository = new InMemoryCopilotRepository();
  const incrementCounter = vi.fn();
  const warn = vi.fn();
  const handler = createCopilotProactiveMessageHandler({
    repository,
    threads: repository,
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
  const run = (payload: CopilotProactiveMessage) => handler.run(copilotProactiveMessageJob.payload.parse(payload), { jobId: "job-1", attempt: 1, signal: new AbortController().signal });
  return { repository, handler, run, message, runStreaming, incrementCounter, warn };
};

const firstAnswerCard = { card: { cardType: "first_answer", cardRef: { briefId: "brief-1" } } } as const;

describe("a proactive message", () => {
  it("is written by the model from the event's facts and posted with its card, under the conversation's turn lock", async () => {
    const harness = setup();
    const payload = await harness.message(firstAnswerCard);
    const acquire = vi.spyOn(harness.repository, "acquireTurn");

    await harness.run(payload);

    expect(acquire).toHaveBeenCalledWith({ id: payload.conversationId, workspaceId, operatorUserId });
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

  it("waits for a turn that is running: the attempt fails so the job retries, and nothing is written", async () => {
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

  it("is written once: a rerun of the same event finds the first post", async () => {
    const harness = setup();
    const payload = await harness.message(firstAnswerCard);
    await harness.run(payload);
    await harness.run(payload);
    expect(harness.repository.messages).toHaveLength(1);
    expect(harness.repository.cards).toHaveLength(1);
    expect(harness.incrementCounter).toHaveBeenLastCalledWith("copilot_proactive_messages_total", expect.objectContaining({ labels: { event: "onboarding.first_answer_ready", outcome: "duplicate" } }));
  });
});

describe("asking Ray to write", () => {
  it("enqueues one job per event and conversation", async () => {
    const enqueue = vi.fn(async () => ({ inserted: true as const, jobId: "job-1" }));
    const harness = setup();
    const payload = await harness.message(firstAnswerCard);

    await createCopilotProactiveMessages({ enqueue }).post(payload);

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
    await expect(createCopilotProactiveMessages({ enqueue: vi.fn() }).post(withText)).rejects.toThrow();
  });
});
