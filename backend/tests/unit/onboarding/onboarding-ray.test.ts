import { describe, expect, it, vi } from "vitest";

import { OnboardingService } from "../../../src/modules/onboarding/briefService.js";
import type { OnboardingMessages } from "../../../src/modules/onboarding/contracts/briefs.js";
import type { SetupOutcome, SetupOutcomesReader } from "../../../src/modules/onboarding/contracts/setupOutcomes.js";
import { planInterview } from "../../../src/modules/onboarding/domain/interviewCards.js";
import { OnboardingInterview } from "../../../src/modules/onboarding/interview.js";
import { questionDigest } from "../../../src/modules/onboarding/jobs.js";
import { FakeSourceProgress, InMemoryBriefStore, RecordingJobQueue } from "../../support/inMemoryOnboarding.js";

const WORKSPACE = "6f1c2a8e-0b7d-4c55-9a3e-1d2f3a4b5c6d";
const AGENT = "0c9b8a7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
const SECOND_AGENT = "1d0c9b8a-7e6f-4b5a-8d3c-2f1e0a9b8c7d";
const OPERATOR = "3a2b1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d";
const TEAMMATE = "4b3c2d1e-0f9a-4b8c-9d7e-6f5a4b3c2d1e";
const THREAD = "8e7d6c5b-4a3f-4e2d-9c1b-0a9f8e7d6c5b";
const SECOND_THREAD = "9f8e7d6c-5b4a-4f3e-8d2c-1b0a9f8e7d6c";
const SITE_SOURCE = "9d8c7b6a-5f4e-4d3c-8b2a-190f8e7d6c5b";
const SESSION = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const TURN = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e";
const ATTEMPT = "3c4d5e6f-7a8b-4c9d-8e1f-2a3b4c5d6e7f";
const QUESTION = "Is there parking, and a shuttle from the station?";

const outcomes: SetupOutcome[] = [
  { id: "job_description_signed", state: "todo", detail: null },
  { id: "material_read", state: "in_progress", detail: { kind: "reading", pagesReady: 2, pagesKnown: 41 } },
];

const world = () => {
  const briefs = new InMemoryBriefStore();
  briefs.agentsByWorkspace.set(WORKSPACE, { defaultAgentId: AGENT, agentIds: [AGENT, SECOND_AGENT] });
  const progress = new FakeSourceProgress();
  const jobs = new RecordingJobQueue();
  const threads = [THREAD, SECOND_THREAD];
  const messages = {
    openThread: vi.fn(async () => ({ conversationId: threads.shift() ?? "no-more-threads" })),
    post: vi.fn<OnboardingMessages["post"]>(async () => undefined),
  };
  const snapshot: { briefId: string | null } = { briefId: null };
  const setupOutcomes: SetupOutcomesReader = {
    read: async () => ({ agentId: AGENT, briefId: snapshot.briefId, onboardingState: "open", hasProductionConversation: false, outcomes }),
  };
  const websites = { crawlingEnabled: true, register: vi.fn(async ({ url }: { url: string }) => ({ documentSourceId: SITE_SOURCE, url })) };
  const telemetry = { emit: vi.fn(async () => null) };
  const service = new OnboardingService({ briefs, progress, websites, documents: { createText: vi.fn(async () => ({ documentId: SESSION })) }, jobs, outcomes: setupOutcomes, telemetry, messages });
  const answers = { read: vi.fn(async () => ({ text: "Yes: twelve spaces behind the barn, and a shuttle meets the 10:40 train." })) };
  const interview = new OnboardingInterview({ briefs, progress, outcomes: setupOutcomes, service, answers, websites, telemetry });
  const start = async (operatorUserId = OPERATOR, agentId: string | null = null) => {
    const { brief } = await service.startBrief({ workspaceId: WORKSPACE, operatorUserId, agentId, operatorLanguage: "de" });
    snapshot.briefId ??= brief.id;
    return brief;
  };
  const scope = (conversationId = THREAD, operatorUserId = OPERATOR) => ({ workspaceId: WORKSPACE, operatorUserId, conversationId });
  const slot = (briefId: string, key: string, value: unknown, origin: "source" | "operator" | "generated" = "source", status: "proposed" | "settled" = "proposed") =>
    briefs.writeSlot({ briefId, key: key as never, value, origin, status, sourceRef: null });
  const answer = async (briefId: string) => {
    await slot(briefId, "first_question", { text: QUESTION, language: null }, "operator", "settled");
    await slot(briefId, "first_answer", { question: QUESTION, testSessionId: SESSION, turnId: TURN, attemptId: ATTEMPT, readSoFar: { pages: 2, files: 0 }, cited: [] }, "generated", "settled");
  };
  return { briefs, progress, jobs, messages, service, interview, answers, telemetry, start, scope, slot, answer };
};

describe("the brief's Ray thread", () => {
  it("opens a thread for a new brief's operator, binds it, and posts the sources card there once", async () => {
    const w = world();
    const brief = await w.start();
    await w.start();

    expect(brief.copilotConversationId).toBe(THREAD);
    expect(w.messages.openThread).toHaveBeenCalledTimes(1);
    expect(w.messages.openThread).toHaveBeenCalledWith({ workspaceId: WORKSPACE, operatorUserId: OPERATOR });
    expect(w.messages.post).toHaveBeenCalledTimes(1);
    expect(w.messages.post).toHaveBeenCalledWith({
      workspaceId: WORKSPACE,
      conversationId: THREAD,
      operatorUserId: OPERATOR,
      eventId: `onboarding.opened:${THREAD}`,
      event: { kind: "onboarding.opened", facts: { sourcesGiven: 0 } },
      language: "de",
      card: { cardType: "sources", cardRef: { briefId: brief.id } },
    });
  });

  it("opens a new thread for a brief whose thread is gone, and none for a teammate it is not bound to", async () => {
    const w = world();
    const brief = await w.start();
    w.briefs.briefs.set(brief.id, { ...w.briefs.briefs.get(brief.id)!, copilotConversationId: null });

    expect((await w.start(TEAMMATE)).copilotConversationId).toBeNull();
    expect((await w.start()).copilotConversationId).toBe(SECOND_THREAD);
    expect(w.messages.post).toHaveBeenLastCalledWith(expect.objectContaining({ conversationId: SECOND_THREAD, eventId: `onboarding.opened:${SECOND_THREAD}` }));
  });
});

describe("the onboarding mode", () => {
  it("answers onboarding for the brief's own thread and operator, with every onboarding thread the workspace has", async () => {
    const w = world();
    const brief = await w.start();
    await w.start(OPERATOR, SECOND_AGENT);

    expect(await w.interview.modeFor(w.scope())).toEqual({ briefId: brief.id, threadIds: [THREAD, SECOND_THREAD] });
  });

  it("answers default for a teammate, an unbound thread, and a brief whose setup is complete", async () => {
    const w = world();
    const brief = await w.start();
    expect(await w.interview.modeFor(w.scope(THREAD, TEAMMATE))).toBeNull();
    expect(await w.interview.modeFor(w.scope("7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d"))).toBeNull();
    w.briefs.briefs.set(brief.id, { ...w.briefs.briefs.get(brief.id)!, setupCompletedAt: new Date() });
    expect(await w.interview.modeFor(w.scope())).toBeNull();
  });
});

describe("the interview's cards", () => {
  const status = (entries: Record<string, "settled" | "skipped" | "proposed">) => (key: string) => entries[key] ?? null;

  it("asks for material, then the operator's question, then a verdict on the first answer, then the procedure", () => {
    expect(planInterview({ signed: false, sourceCount: 0, slotStatus: status({}), firstAnswerReady: false }))
      .toEqual({ openCard: { card: "sources" }, allowedCards: [{ card: "question", slot: "first_question" }] });
    expect(planInterview({ signed: false, sourceCount: 1, slotStatus: status({}), firstAnswerReady: false }).openCard)
      .toEqual({ card: "question", slot: "first_question" });
    expect(planInterview({ signed: false, sourceCount: 1, slotStatus: status({ first_question: "settled" }), firstAnswerReady: true }))
      .toEqual({ openCard: { card: "first_answer" }, allowedCards: [{ card: "question", slot: "procedure" }] });
    expect(planInterview({ signed: false, sourceCount: 1, slotStatus: status({ first_question: "skipped", first_answer_verdict: "settled" }), firstAnswerReady: false }).openCard)
      .toEqual({ card: "question", slot: "procedure" });
    expect(planInterview({ signed: true, sourceCount: 1, slotStatus: status({}), firstAnswerReady: false })).toEqual({ openCard: null, allowedCards: [] });
  });

  it("creates a question card only for a slot the plan allows, on the operator's own thread", async () => {
    const w = world();
    const brief = await w.start();

    await expect(w.interview.cardFor(w.scope(), { card: "question", slot: "first_question" })).resolves.toEqual({ cardType: "question", cardRef: { briefId: brief.id, slot: "first_question" } });
    await expect(w.interview.cardFor(w.scope(), { card: "question", slot: "procedure" })).rejects.toMatchObject({ statusCode: 409, code: "card_not_allowed" });
    await expect(w.interview.cardFor(w.scope(THREAD, TEAMMATE), { card: "question", slot: "first_question" })).rejects.toMatchObject({ statusCode: 409, code: "not_onboarding_thread" });
  });

  it("offers the first read's guesses as chips, records the chip clicked, and keeps the first answer to the card", async () => {
    const w = world();
    const brief = await w.start();
    await w.slot(brief.id, "likely_questions", { items: [{ text: "Is there parking?", confidence: "medium", sourceRef: null }, { text: "Can I bring my dog?", confidence: "low", sourceRef: null }] });
    const ref = { briefId: brief.id, slot: "first_question" };

    expect(await w.interview.presentCard({ workspaceId: WORKSPACE, cardType: "question", cardRef: ref })).toEqual({
      slot: "first_question", status: "pending", chips: [{ index: 0, text: "Is there parking?" }, { index: 1, text: "Can I bring my dog?" }],
    });
    expect(await w.interview.answerCard({ workspaceId: WORKSPACE, cardId: "card-1", cardType: "question", cardRef: ref, answer: { chip: 1 } })).toBe("recorded");
    expect(await w.interview.answerCard({ workspaceId: WORKSPACE, cardId: "card-1", cardType: "question", cardRef: ref, answer: { chip: 1 } })).toBe("recorded");
    expect(await w.interview.answerCard({ workspaceId: WORKSPACE, cardId: "card-1", cardType: "question", cardRef: ref, answer: { chip: 0 } })).toBe("already_answered");

    expect(w.briefs.slotValue(brief.id, "first_question")).toEqual({ text: "Can I bring my dog?", language: null });
    expect(w.telemetry.emit).toHaveBeenCalledWith(expect.objectContaining({ eventType: "onboarding.card_answered", metadata: expect.objectContaining({ cardType: "question", answerKind: "chip" }) }));
  });

  it("gives a card back when its answer cannot be recorded, so it can be answered again", async () => {
    const w = world();
    const brief = await w.start();
    const ref = { briefId: brief.id, slot: "first_question" };

    await expect(w.interview.answerCard({ workspaceId: WORKSPACE, cardId: "card-1", cardType: "question", cardRef: ref, answer: { chip: 2 } })).rejects.toMatchObject({ statusCode: 400 });
    expect(await w.interview.answerCard({ workspaceId: WORKSPACE, cardId: "card-1", cardType: "question", cardRef: ref, answer: { skip: true } })).toBe("recorded");
    expect(w.briefs.slots.get(brief.id)?.find((row) => row.key === "first_question")?.status).toBe("skipped");
  });

  it("adds the source a sources card is answered with", async () => {
    const w = world();
    const brief = await w.start();
    expect(await w.interview.answerCard({ workspaceId: WORKSPACE, cardId: "card-1", cardType: "sources", cardRef: { briefId: brief.id }, answer: { url: "https://stillwater.example" } })).toBe("recorded");

    expect(await w.interview.presentCard({ workspaceId: WORKSPACE, cardType: "sources", cardRef: { briefId: brief.id } })).toEqual({
      given: [{ kind: "website", state: "waiting_to_start" }],
      accepts: { website: true, pastedTextMaxChars: 20_000, filesPerSource: 10 },
    });
  });

  it("shows the first answer in the draft's own words and records the verdict, a correction also as a note", async () => {
    const w = world();
    const brief = await w.start();
    await w.answer(brief.id);
    const ref = { briefId: brief.id, questionDigest: questionDigest(QUESTION) };

    expect(await w.interview.presentCard({ workspaceId: WORKSPACE, cardType: "first_answer", cardRef: ref })).toEqual({
      question: QUESTION,
      answer: "Yes: twelve spaces behind the barn, and a shuttle meets the 10:40 train.",
      testSessionId: SESSION,
      cited: [],
      readSoFar: { pages: 2, files: 0 },
      stillReading: false,
      verdict: null,
    });
    expect(w.answers.read).toHaveBeenCalledWith({ workspaceId: WORKSPACE, agentId: AGENT, testSessionId: SESSION, turnId: TURN });
    await w.interview.answerCard({ workspaceId: WORKSPACE, cardId: "card-2", cardType: "first_answer", cardRef: ref, answer: { verdict: "not_quite", correction: "The shuttle runs on weekends only." } });

    expect(w.briefs.slotValue(brief.id, "first_answer_verdict")).toEqual({ verdict: "not_quite", correction: "The shuttle runs on weekends only." });
    expect(w.briefs.slotValue(brief.id, "notes")).toEqual({ items: [{ text: "The shuttle runs on weekends only.", origin: "operator" }] });
    expect(await w.interview.presentCard({ workspaceId: WORKSPACE, cardType: "first_answer", cardRef: { ...ref, questionDigest: questionDigest("Do you have a sauna?") } })).toBeNull();
  });
});

describe("what Ray records in the thread", () => {
  it("records the operator's question and names the cards that may follow it", async () => {
    const w = world();
    await w.start();
    expect(await w.interview.recordAnswer(w.scope(), { slot: "first_question", text: QUESTION })).toEqual({
      slot: "first_question", status: "settled", origin: "operator", nextCards: [{ card: "question", slot: "procedure" }],
    });
  });

  it("keeps a typed correction of the first answer as its verdict and a note, and refuses one before there is an answer", async () => {
    const w = world();
    const brief = await w.start();
    await expect(w.interview.recordAnswer(w.scope(), { slot: "correction", text: "Weekends only." })).rejects.toMatchObject({ statusCode: 409, code: "slot_not_open" });
    await w.answer(brief.id);

    expect(await w.interview.recordAnswer(w.scope(), { slot: "correction", text: "Weekends only." })).toMatchObject({ slot: "correction", status: "settled", origin: "operator" });
    expect(w.briefs.slotValue(brief.id, "first_answer_verdict")).toEqual({ verdict: "not_quite", correction: "Weekends only." });
  });

  it("refuses a voice adjustment while the brief holds no voice, and any answer on a thread that is not the operator's", async () => {
    const w = world();
    await w.start();
    await expect(w.interview.recordAnswer(w.scope(), { slot: "voice_adjustment", text: "Warmer." })).rejects.toMatchObject({ statusCode: 409, code: "slot_not_open" });
    await expect(w.interview.recordAnswer(w.scope(THREAD, TEAMMATE), { slot: "procedure", text: "Call the front desk." })).rejects.toMatchObject({ code: "not_onboarding_thread" });
  });

  it("adds a site given in the thread and reports where its reading stands", async () => {
    const w = world();
    await w.start();
    expect(await w.interview.addSource(w.scope(), { kind: "website", url: "https://stillwater.example" })).toEqual({ sourceId: expect.any(String), kind: "website", state: "waiting_to_start" });
  });
});

describe("the brief Ray reads", () => {
  it("holds the languages, outcomes, sources with counts, slots summarized to 300 characters, and the cards", async () => {
    const w = world();
    const brief = await w.start();
    await w.service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "website", url: "https://stillwater.example" } });
    await w.slot(brief.id, "business_name", { text: "Stillwater Retreat", confidence: "high" });
    await w.slot(brief.id, "voice_samples", { found: true, samples: [{ label: "Warm", excerpt: "x".repeat(400), sourceRef: null }] });

    const context = await w.interview.context({ workspaceId: WORKSPACE, briefId: brief.id });

    expect(context).toMatchObject({
      briefId: brief.id,
      operatorLanguage: "de",
      agentLanguage: null,
      signed: false,
      outcomes: [{ id: "job_description_signed", state: "todo" }, { id: "material_read", state: "in_progress" }],
      sources: { given: 1, read: 0, items: [{ kind: "website", state: "waiting_to_start", title: null, pagesReady: null, pagesKnown: null }] },
      firstAnswer: { state: "waiting" },
      openCard: { card: "question", slot: "first_question" },
      allowedCards: [{ card: "question", slot: "first_question" }],
      waiting: [{ kind: "source", sourceId: expect.any(String) }],
    });
    expect(context?.slots.find((row) => row.key === "business_name")).toEqual({ key: "business_name", status: "proposed", origin: "source", value: JSON.stringify({ text: "Stillwater Retreat", confidence: "high" }) });
    expect(context?.slots.find((row) => row.key === "voice_samples")?.value).toHaveLength(300);
  });

  it("is null for a brief that is gone", async () => {
    expect(await world().interview.context({ workspaceId: WORKSPACE, briefId: "5e4d3c2b-1a0f-4e9d-8c7b-6a5f4e3d2c1b" })).toBeNull();
  });
});
