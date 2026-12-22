import { describe, expect, it, vi } from "vitest";

import { OnboardingService } from "../../../src/modules/onboarding/briefService.js";
import type { OnboardingMessages } from "../../../src/modules/onboarding/contracts/briefs.js";
import type { JobDescriptionDraft, JobDescriptionProposals, OnboardingBundle } from "../../../src/modules/onboarding/contracts/jobDescription.js";
import type { SetupOutcome, SetupOutcomesReader } from "../../../src/modules/onboarding/contracts/setupOutcomes.js";
import { cardAnswerKind, planInterview, type InterviewCardType } from "../../../src/modules/onboarding/domain/interviewCards.js";
import { OnboardingInterview } from "../../../src/modules/onboarding/interview.js";
import { questionDigest } from "../../../src/modules/onboarding/jobs.js";
import { draftingJobDescription, FakeSourceProgress, InMemoryBriefStore, RecordingJobQueue } from "../../support/inMemoryOnboarding.js";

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
const SECOND_QUESTION = "Can I bring my dog?";

const outcomes: SetupOutcome[] = [
  { id: "job_description_signed", state: "todo", detail: null },
  { id: "material_read", state: "in_progress", detail: { kind: "reading", pagesReady: 2, pagesKnown: 41 } },
];

const world = (drafts?: Pick<OnboardingBundle, "draft">, proposals: JobDescriptionProposals = { stateAt: async () => null }) => {
  const briefs = new InMemoryBriefStore();
  briefs.agentsByWorkspace.set(WORKSPACE, { defaultAgentId: AGENT, agentIds: [AGENT, SECOND_AGENT] });
  const progress = new FakeSourceProgress();
  const jobs = new RecordingJobQueue();
  const threads = [THREAD, SECOND_THREAD];
  const messages = {
    openThread: vi.fn(async () => ({ conversationId: threads.shift() ?? "no-more-threads" })),
    post: vi.fn<OnboardingMessages["post"]>(async () => undefined),
    offerJobDescription: vi.fn<OnboardingMessages["offerJobDescription"]>(async () => undefined),
  };
  const snapshot: { briefId: string | null } = { briefId: null };
  const setupOutcomes: SetupOutcomesReader = {
    read: async () => ({ agentId: AGENT, briefId: snapshot.briefId, onboardingState: "open", hasProductionConversation: false, outcomes }),
  };
  const websites = { crawlingEnabled: true, register: vi.fn(async ({ url }: { url: string }) => ({ documentSourceId: SITE_SOURCE, url })) };
  const telemetry = { emit: vi.fn(async () => null) };
  const service = new OnboardingService({ briefs, progress, websites, documents: { createText: vi.fn(async () => ({ documentId: SESSION })) }, jobs, outcomes: setupOutcomes, telemetry, messages });
  const answers = { readAnswer: vi.fn(async (): Promise<string | null> => "Yes: twelve spaces behind the barn, and a shuttle meets the 10:40 train.") };
  const live = { published: true, hasPublicDoor: true };
  const interview = new OnboardingInterview({ briefs, progress, outcomes: setupOutcomes, service, answers, websites, jobDescription: drafts ?? draftingJobDescription(briefs), live: { read: async () => live }, proposals, telemetry });
  const start = async (operatorUserId = OPERATOR, agentId: string | null = null) => {
    const { brief } = await service.startBrief({ workspaceId: WORKSPACE, operatorUserId, agentId, operatorLanguage: "de" });
    snapshot.briefId ??= brief.id;
    return brief;
  };
  const scope = (conversationId = THREAD, operatorUserId = OPERATOR) => ({ workspaceId: WORKSPACE, operatorUserId, conversationId });
  const slot = (briefId: string, key: string, value: unknown, origin: "source" | "operator" | "generated" = "source", status: "proposed" | "settled" = "proposed") =>
    briefs.writeSlot({ briefId, key: key as never, value, origin, status, sourceRef: null });
  const answer = async (briefId: string, question = QUESTION) => {
    await slot(briefId, "first_question", { text: question, language: null }, "operator", "settled");
    await slot(briefId, "first_answer", { question, testSessionId: SESSION, turnId: TURN, attemptId: ATTEMPT, readSoFar: { pages: 2, files: 0 }, cited: [] }, "generated", "settled");
  };
  const card = (cardId: string, cardType: InterviewCardType, cardRef: unknown, answer: unknown) =>
    interview.answerCard({ workspaceId: WORKSPACE, cardId, cardType, cardRef, answer });
  const kept = (briefId: string, cardId: string) => briefs.briefs.get(briefId)?.observed.cardAnswers?.[cardId];
  return { briefs, progress, jobs, messages, service, interview, answers, telemetry, live, start, scope, slot, answer, card, kept };
};

describe("the brief's Ray thread", () => {
  it("opens a thread for a new brief's operator once, binds it, and posts the sources card there on every start under one event", async () => {
    const w = world();
    const brief = await w.start();
    await w.start();

    expect(brief.copilotConversationId).toBe(THREAD);
    expect(w.messages.openThread).toHaveBeenCalledTimes(1);
    expect(w.messages.openThread).toHaveBeenCalledWith({ workspaceId: WORKSPACE, operatorUserId: OPERATOR });
    expect(w.messages.post).toHaveBeenCalledTimes(2);
    expect(w.messages.post.mock.calls[1]).toEqual(w.messages.post.mock.calls[0]);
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

  it("posts the first answer into the thread on every start, so one finished while the brief had no thread reaches the new one", async () => {
    const w = world();
    const brief = await w.start();
    w.briefs.briefs.set(brief.id, { ...w.briefs.briefs.get(brief.id)!, copilotConversationId: null });
    await w.answer(brief.id);

    await w.start();
    await w.start();

    const firstAnswerPosts = w.messages.post.mock.calls.filter(([message]) => message.event.kind === "onboarding.first_answer_ready");
    expect(firstAnswerPosts).toHaveLength(2);
    expect(firstAnswerPosts[1]).toEqual(firstAnswerPosts[0]);
    expect(firstAnswerPosts[0]?.[0]).toEqual({
      workspaceId: WORKSPACE,
      conversationId: SECOND_THREAD,
      operatorUserId: OPERATOR,
      eventId: `onboarding.first_answer_ready:${questionDigest(QUESTION)}`,
      event: { kind: "onboarding.first_answer_ready", facts: { citedSources: 0, pagesRead: 2, filesRead: 0 } },
      language: "de",
      card: { cardType: "first_answer", cardRef: { briefId: brief.id, questionDigest: questionDigest(QUESTION) } },
    });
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

  const facts = { signed: false, sourceCount: 1, slotStatus: status({}), firstAnswerReady: false, firstAnswerJudged: false, identityOptionsReady: false, published: false, firstConversationPending: false };

  it("asks for material, then the operator's question, then a verdict on the first answer, then the procedure", () => {
    expect(planInterview({ ...facts, sourceCount: 0 }))
      .toEqual({ openCard: { card: "sources" }, allowedCards: [{ card: "question", slot: "first_question" }, { card: "sources" }] });
    expect(planInterview(facts).openCard).toEqual({ card: "question", slot: "first_question" });
    expect(planInterview({ ...facts, slotStatus: status({ first_question: "settled" }), firstAnswerReady: true }))
      .toEqual({ openCard: { card: "first_answer" }, allowedCards: [{ card: "question", slot: "procedure" }, { card: "sources" }] });
    expect(planInterview({ ...facts, slotStatus: status({ first_question: "settled" }), firstAnswerReady: true, firstAnswerJudged: true }).openCard)
      .toEqual({ card: "question", slot: "procedure" });
    expect(planInterview({ ...facts, signed: true, published: true })).toEqual({ openCard: null, allowedCards: [] });
  });

  it("asks for the voice and then the name once their options are drafted, before the procedure", () => {
    const judged = { ...facts, firstAnswerReady: true, firstAnswerJudged: true, identityOptionsReady: true };

    expect(planInterview({ ...judged, slotStatus: status({ first_question: "settled" }) })).toEqual({
      openCard: { card: "voice" },
      allowedCards: [{ card: "question", slot: "procedure" }, { card: "voice" }, { card: "name" }, { card: "sources" }],
    });
    expect(planInterview({ ...judged, slotStatus: status({ first_question: "settled", voice: "skipped" }) }).openCard).toEqual({ card: "name" });
    expect(planInterview({ ...judged, slotStatus: status({ first_question: "settled", voice: "settled", name: "settled" }) }))
      .toEqual({ openCard: { card: "question", slot: "procedure" }, allowedCards: [{ card: "question", slot: "procedure" }, { card: "sources" }] });
    expect(planInterview({ ...judged, identityOptionsReady: false, slotStatus: status({ first_question: "settled" }) }).allowedCards)
      .toEqual([{ card: "question", slot: "procedure" }, { card: "sources" }]);
  });

  it("takes more material through the sources card until the brief is signed", async () => {
    const w = world();
    const brief = await w.start();
    await w.service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "website", url: "https://stillwater.example" } });

    await expect(w.interview.cardFor(w.scope(), "sources")).resolves.toEqual({ cardType: "sources", cardRef: { briefId: brief.id } });
    w.briefs.briefs.set(brief.id, { ...w.briefs.briefs.get(brief.id)!, signedAt: new Date() });
    await expect(w.interview.cardFor(w.scope(), "sources")).rejects.toMatchObject({ statusCode: 409, code: "card_not_allowed", message: expect.stringContaining("It shows no card now.") });
  });

  it("shows the question the plan asks now as the question card, on the operator's own thread only", async () => {
    const w = world();
    const brief = await w.start();

    await expect(w.interview.cardFor(w.scope(), "question")).resolves.toEqual({ cardType: "question", cardRef: { briefId: brief.id, slot: "first_question" } });
    await w.service.recordAnswer({ workspaceId: WORKSPACE, briefId: brief.id, answer: { slot: "first_question", text: "Is there parking?" } });
    await expect(w.interview.cardFor(w.scope(), "question")).resolves.toEqual({ cardType: "question", cardRef: { briefId: brief.id, slot: "procedure" } });
    await expect(w.interview.cardFor(w.scope(THREAD, TEAMMATE), "question")).rejects.toMatchObject({ statusCode: 409, code: "not_onboarding_thread" });
    await w.service.recordAnswer({ workspaceId: WORKSPACE, briefId: brief.id, answer: { slot: "procedure", skip: true } });
    // The refusal names what the plan does show, so Ray picks again from the brief as it stands, not the list its turn began with.
    await expect(w.interview.cardFor(w.scope(), "question")).rejects.toMatchObject({ statusCode: 409, code: "card_not_allowed", message: expect.stringContaining("It shows: ") });
  });

  it("offers the first read's guesses as chips, records the chip clicked, and keeps the first answer to the card", async () => {
    const w = world();
    const brief = await w.start();
    await w.slot(brief.id, "likely_questions", { items: [{ text: "Is there parking?", confidence: "medium", sourceRef: null }, { text: "Can I bring my dog?", confidence: "low", sourceRef: null }] });
    const ref = { briefId: brief.id, slot: "first_question" };

    expect(await w.interview.presentCard({ workspaceId: WORKSPACE, cardType: "question", cardRef: ref })).toEqual({
      slot: "first_question", status: "pending", chips: [{ index: 0, text: "Is there parking?" }, { index: 1, text: "Can I bring my dog?" }],
    });
    expect(await w.card("card-1", "question", ref, { chip: 1, text: SECOND_QUESTION })).toBe("recorded");
    expect(await w.card("card-1", "question", ref, { chip: 1, text: SECOND_QUESTION })).toBe("recorded");
    expect(await w.card("card-1", "question", ref, { chip: 0, text: "Is there parking?" })).toBe("already_answered");

    expect(w.briefs.slotValue(brief.id, "first_question")).toEqual({ text: SECOND_QUESTION, language: null });
    expect(w.telemetry.emit).toHaveBeenCalledWith(expect.objectContaining({ eventType: "onboarding.card_answered", metadata: expect.objectContaining({ cardType: "question", answerKind: "chip" }) }));
  });

  it("gives a card back when its answer cannot be recorded, so it can be answered again", async () => {
    const w = world();
    const brief = await w.start();
    const ref = { briefId: brief.id };

    await expect(w.card("card-1", "sources", ref, { documentIds: [SESSION] })).rejects.toMatchObject({ statusCode: 404 });
    expect(w.kept(brief.id, "card-1")).toBeUndefined();
    expect(await w.card("card-1", "sources", ref, { tellMyself: true })).toBe("recorded");
    expect(w.briefs.sources.map((source) => source.kind)).toEqual(["tell_myself"]);
  });

  it("refuses a click on a guess the first read has rewritten since the card was shown, and keeps nothing for it", async () => {
    const w = world();
    const brief = await w.start();
    const guesses = (texts: string[]) => w.slot(brief.id, "likely_questions", { items: texts.map((text) => ({ text, confidence: "medium", sourceRef: null })) });
    await guesses(["Is there parking?", SECOND_QUESTION]);
    const ref = { briefId: brief.id, slot: "first_question" };
    await guesses([SECOND_QUESTION]);

    await expect(w.card("card-1", "question", ref, { chip: 0, text: "Is there parking?" })).rejects.toMatchObject({ statusCode: 409, code: "card_stale" });
    await expect(w.card("card-1", "question", ref, { chip: 1, text: SECOND_QUESTION })).rejects.toMatchObject({ statusCode: 409, code: "card_stale" });
    expect(w.kept(brief.id, "card-1")).toBeUndefined();
    expect(await w.card("card-1", "question", ref, { chip: 0, text: SECOND_QUESTION })).toBe("recorded");
    expect(w.briefs.slotValue(brief.id, "first_question")).toEqual({ text: SECOND_QUESTION, language: null });
  });

  it("refuses a card the brief no longer asks: a question answered since, a first answer to an old question, any card on a signed brief", async () => {
    const w = world();
    const brief = await w.start();
    await w.answer(brief.id);
    const oldAnswer = { briefId: brief.id, questionDigest: questionDigest(QUESTION) };
    await w.answer(brief.id, SECOND_QUESTION);

    await expect(w.card("card-1", "question", { briefId: brief.id, slot: "first_question" }, { skip: true })).rejects.toMatchObject({ statusCode: 409, code: "card_stale" });
    await expect(w.card("card-2", "first_answer", oldAnswer, { verdict: "right" })).rejects.toMatchObject({ statusCode: 409, code: "card_stale" });
    w.briefs.briefs.set(brief.id, { ...w.briefs.briefs.get(brief.id)!, signedAt: new Date() });
    await expect(w.card("card-3", "sources", { briefId: brief.id }, { tellMyself: true })).rejects.toMatchObject({ statusCode: 409, code: "card_stale" });

    expect(["card-1", "card-2", "card-3"].map((id) => w.kept(brief.id, id))).toEqual([undefined, undefined, undefined]);
    expect(w.briefs.slotValue(brief.id, "first_answer_verdict")).toBeUndefined();
    expect(w.briefs.sources).toEqual([]);
  });

  it("records an answer again when the card holds it but the brief does not, the way a stop between the two leaves it", async () => {
    const w = world();
    const brief = await w.start();
    await w.slot(brief.id, "likely_questions", { items: [{ text: "Is there parking?", confidence: "medium", sourceRef: null }] });
    const ref = { briefId: brief.id, slot: "first_question" };
    const answer = { chip: 0, text: "Is there parking?" };
    // The process stops after the card keeps the answer: recording fails and nothing gives the card back.
    vi.spyOn(w.service, "recordAnswer").mockRejectedValueOnce(new Error("The process stopped"));
    vi.spyOn(w.briefs, "releaseCardAnswer").mockResolvedValueOnce(undefined);
    await expect(w.card("card-1", "question", ref, answer)).rejects.toThrow("The process stopped");
    expect(w.kept(brief.id, "card-1")).toBeDefined();

    expect(await w.card("card-1", "question", ref, answer)).toBe("recorded");
    expect(w.briefs.slotValue(brief.id, "first_question")).toEqual({ text: "Is there parking?", language: null });
  });

  it("names how each card answer was given", () => {
    expect([{ chip: 0, text: "Is there parking?" }, { url: "https://stillwater.example" }, { documentIds: [SESSION] }, { tellMyself: true }, { skip: true }, { verdict: "right" }, { verdict: "not_quite", correction: "Weekends only." }].map(cardAnswerKind))
      .toEqual(["chip", "typed", "upload", "tell_myself", "skip", "chip", "typed"]);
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
      // The seeded slot predates `why`: nothing was cited, so the card reads it as no source.
      why: "answered_without_sources",
      readSoFar: { pages: 2, files: 0 },
      stillReading: false,
      verdict: null,
    });
    expect(w.answers.readAnswer).toHaveBeenCalledWith({ workspaceId: WORKSPACE, agentId: AGENT, testSessionId: SESSION, turnId: TURN });
    await w.interview.answerCard({ workspaceId: WORKSPACE, cardId: "card-2", cardType: "first_answer", cardRef: ref, answer: { verdict: "not_quite", correction: "The shuttle runs on weekends only." } });

    expect(w.briefs.slotValue(brief.id, "first_answer_verdict")).toEqual({ verdict: "not_quite", correction: "The shuttle runs on weekends only.", questionDigest: questionDigest(QUESTION) });
    expect(w.briefs.slotValue(brief.id, "notes")).toEqual({ items: [{ text: "The shuttle runs on weekends only.", origin: "operator" }] });
    expect(await w.interview.presentCard({ workspaceId: WORKSPACE, cardType: "first_answer", cardRef: ref })).toMatchObject({ verdict: { verdict: "not_quite", correction: "The shuttle runs on weekends only." } });
    expect(await w.interview.presentCard({ workspaceId: WORKSPACE, cardType: "first_answer", cardRef: { ...ref, questionDigest: questionDigest("Do you have a sauna?") } })).toBeNull();
  });

  it("asks for a verdict again on a new question's first answer: one given on the old answer is no verdict on it", async () => {
    const w = world();
    const brief = await w.start();
    await w.service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "tell_myself" } });
    await w.answer(brief.id);
    await w.card("card-1", "first_answer", { briefId: brief.id, questionDigest: questionDigest(QUESTION) }, { verdict: "right" });
    expect((await w.interview.context({ workspaceId: WORKSPACE, briefId: brief.id }))?.openCard).toEqual({ card: "question", slot: "procedure" });

    await w.answer(brief.id, SECOND_QUESTION);

    expect((await w.interview.context({ workspaceId: WORKSPACE, briefId: brief.id }))?.openCard).toEqual({ card: "first_answer" });
    expect(await w.interview.presentCard({ workspaceId: WORKSPACE, cardType: "first_answer", cardRef: { briefId: brief.id, questionDigest: questionDigest(SECOND_QUESTION) } })).toMatchObject({ question: SECOND_QUESTION, verdict: null });
  });
});

describe("the first answer's why", () => {
  it("presents the stored why, so the card says why the draft could not answer", async () => {
    const w = world();
    const brief = await w.start();
    await w.answer(brief.id);
    await w.slot(brief.id, "first_answer", { question: QUESTION, testSessionId: SESSION, turnId: TURN, attemptId: ATTEMPT, readSoFar: { pages: 2, files: 0 }, cited: [], why: "not_in_material" }, "generated", "settled");
    expect(await w.interview.presentCard({ workspaceId: WORKSPACE, cardType: "first_answer", cardRef: { briefId: brief.id, questionDigest: questionDigest(QUESTION) } }))
      .toMatchObject({ why: "not_in_material" });
  });
});

describe("what Ray records in the thread", () => {
  it("records the operator's question and names the cards that may follow it", async () => {
    const w = world();
    await w.start();
    expect(await w.interview.recordAnswer(w.scope(), { slot: "first_question", text: QUESTION })).toEqual({
      slot: "first_question", status: "settled", origin: "operator", nextCards: [{ card: "question", slot: "procedure" }, { card: "sources" }],
      openCard: { card: "sources" }, jobDescription: { next: "wait" },
    });
  });

  it("keeps the operator's verdict on the first answer, a correction also as a note once, and refuses one before there is an answer", async () => {
    const w = world();
    const brief = await w.start();
    await expect(w.interview.recordAnswer(w.scope(), { slot: "first_answer", verdict: "right" })).rejects.toMatchObject({ statusCode: 409, code: "slot_not_open" });
    await w.answer(brief.id);

    expect(await w.interview.recordAnswer(w.scope(), { slot: "first_answer", verdict: "right" })).toMatchObject({ slot: "first_answer", status: "settled", origin: "operator" });
    expect(w.briefs.slotValue(brief.id, "first_answer_verdict")).toEqual({ verdict: "right", correction: null, questionDigest: questionDigest(QUESTION) });
    await w.interview.recordAnswer(w.scope(), { slot: "first_answer", verdict: "not_quite", correction: "Weekends only." });
    await w.interview.recordAnswer(w.scope(), { slot: "first_answer", verdict: "not_quite", correction: "Weekends only." });

    expect(w.briefs.slotValue(brief.id, "first_answer_verdict")).toEqual({ verdict: "not_quite", correction: "Weekends only.", questionDigest: questionDigest(QUESTION) });
    expect(w.briefs.slotValue(brief.id, "notes")).toEqual({ items: [{ text: "Weekends only.", origin: "operator" }] });
  });

  it("refuses any answer on a thread that is not the operator's", async () => {
    const w = world();
    await w.start();
    await expect(w.interview.recordAnswer(w.scope(THREAD, TEAMMATE), { slot: "procedure", text: "Call the front desk." })).rejects.toMatchObject({ code: "not_onboarding_thread" });
  });

  it("adds a site given in the thread and reports where its reading stands", async () => {
    const w = world();
    await w.start();
    expect(await w.interview.addSource(w.scope(), { kind: "website", url: "https://stillwater.example" })).toEqual({ sourceId: expect.any(String), kind: "website", state: "waiting_to_start", alreadyOnBrief: false });
  });

  it("returns a source the brief already holds as it is, and says it was there already", async () => {
    const w = world();
    const brief = await w.start();
    const first = await w.interview.addSource(w.scope(), { kind: "website", url: "https://stillwater.example" });

    const again = await w.interview.addSource(w.scope(), { kind: "website", url: "https://stillwater.example/" });

    expect(again).toEqual({ ...first, alreadyOnBrief: true });
    expect(await w.briefs.listSources(brief.id)).toHaveLength(1);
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
      // The sources card is not a question: once material is given it is offered on request, never listed as a card to show.
      allowedCards: [{ card: "question", slot: "first_question" }],
      moreMaterial: true,
      waiting: [{ kind: "source", sourceId: expect.any(String) }],
      assistantName: null,
      jobDescription: { state: "not_ready", waitingFor: ["procedure", "identity_options"], next: "wait" },
    });
    expect(context?.slots.find((row) => row.key === "business_name")).toEqual({ key: "business_name", status: "proposed", origin: "source", answered: false, value: JSON.stringify({ text: "Stillwater Retreat", confidence: "high" }) });
    expect(context?.slots.find((row) => row.key === "voice_samples")?.value).toHaveLength(300);
  });

  it("reads a skipped slot as answered, with nothing to ask again, whatever guess the brief holds beside it", async () => {
    const w = world();
    const brief = await w.start();
    await w.slot(brief.id, "needs_person", { items: [{ situation: "Group bookings", quote: "", confidence: "high", sourceRef: null }] });
    await w.service.recordAnswer({ workspaceId: WORKSPACE, briefId: brief.id, answer: { slot: "first_question", skip: true } });
    await w.service.recordAnswer({ workspaceId: WORKSPACE, briefId: brief.id, answer: { slot: "procedure", skip: true } });

    const context = await w.interview.context({ workspaceId: WORKSPACE, briefId: brief.id });

    expect(context?.slots.find((row) => row.key === "procedure")).toEqual({ key: "procedure", status: "skipped", origin: "operator", answered: true, value: null });
    expect(context?.slots.find((row) => row.key === "needs_person")).toMatchObject({ answered: false, status: "proposed" });
    expect(context?.allowedCards).not.toContainEqual({ card: "question", slot: "procedure" });
    expect(context?.openCard).not.toEqual({ card: "question", slot: "procedure" });
  });

  it("names the assistant once the operator chose its name, and says when the job description is ready", async () => {
    const w = world({ draft: async () => ({ state: "ready", payload: { name: "Mira", summary: "Answers guests.", presentation: { agentPublished: false, routineDrafted: true }, briefId: "brief", briefVersion: 4, items: [] }, versionToken: "jd1.a.b.c" }) });
    const brief = await w.start();
    await w.slot(brief.id, "name", { text: "Mira" }, "operator", "settled");

    await expect(w.interview.context({ workspaceId: WORKSPACE, briefId: brief.id })).resolves.toMatchObject({ assistantName: "Mira", jobDescription: { state: "ready", waitingFor: [] } });
  });

  it("tells Ray to propose a ready job description once no card is open, not while that version is pending, and not after the operator dismissed it", async () => {
    let versionToken = "jd1.a.b.c";
    const states = new Map<string, "pending" | "dismissed">();
    const proposals = { stateAt: vi.fn(async (input: { versionToken: string }) => states.get(input.versionToken) ?? null) };
    const w = world({ draft: async () => ({ state: "ready", payload: { name: "Mira", summary: "Answers guests.", presentation: { agentPublished: false, routineDrafted: true }, briefId: "brief", briefVersion: 4, items: [] }, versionToken }) }, proposals);
    const brief = await w.start();
    const next = async () => (await w.interview.context({ workspaceId: WORKSPACE, briefId: brief.id }))?.jobDescription.next;

    expect(await next()).toBe("none");
    await w.service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "tell_myself" } });
    await w.slot(brief.id, "first_question", { text: QUESTION, language: null }, "operator", "settled");
    await expect(w.interview.recordAnswer(w.scope(), { slot: "procedure", text: "Take their name and pass it on." })).resolves.toMatchObject({ openCard: null, jobDescription: { next: "propose" } });
    expect(await next()).toBe("propose");

    states.set(versionToken, "pending");
    expect(await next()).toBe("proposed");
    expect(proposals.stateAt).toHaveBeenLastCalledWith({ workspaceId: WORKSPACE, conversationId: THREAD, operatorUserId: OPERATOR, briefId: brief.id, versionToken });
    states.set(versionToken, "dismissed");
    expect(await next()).toBe("dismissed");
    // An answer that moves the brief makes a new version, which Ray proposes again.
    versionToken = "jd1.a.b.d";
    expect(await next()).toBe("propose");
  });

  it("names the card a recorded answer leads to", async () => {
    const w = world();
    const brief = await w.start();
    await w.service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "tell_myself" } });

    await expect(w.interview.recordAnswer(w.scope(), { slot: "first_question", text: QUESTION })).resolves.toMatchObject({
      openCard: { card: "question", slot: "procedure" },
      jobDescription: { next: "wait" },
    });
  });

  it("is null for a brief that is gone", async () => {
    expect(await world().interview.context({ workspaceId: WORKSPACE, briefId: "5e4d3c2b-1a0f-4e9d-8c7b-6a5f4e3d2c1b" })).toBeNull();
  });
});

describe("the voice and name cards", () => {
  const voiceOf = (label: string) => ({ label, line: `${label} and warm.`, style: `Speak ${label.toLowerCase()}ly.`, greeting: `Willkommen (${label}).`, sample: null, sourceRef: null });
  const options = {
    voices: [voiceOf("Calm"), voiceOf("Bright"), voiceOf("Plain")],
    names: [{ text: "Mira", reason: "Short and friendly." }, { text: "Stillwater Desk", reason: "Says the place." }],
    noVoiceInSource: false,
  };
  const identityWorld = async () => {
    const w = world();
    const brief = await w.start();
    await w.answer(brief.id);
    await w.slot(brief.id, "voice_options", options, "generated", "settled");
    const cardOf = async (card: "voice" | "name") => (await w.interview.cardFor(w.scope(), card)).cardRef;
    const slotOf = (key: string) => w.briefs.slots.get(brief.id)?.find((slot) => slot.key === key);
    return { ...w, brief, cardOf, slotOf };
  };

  it("offers the drafted voices and names only once they are on the brief", async () => {
    const w = world();
    const brief = await w.start();
    await w.answer(brief.id);

    await expect(w.interview.cardFor(w.scope(), "voice")).rejects.toMatchObject({ code: "card_not_allowed" });
    await w.slot(brief.id, "voice_options", options, "generated", "settled");
    await expect(w.interview.cardFor(w.scope(), "voice")).resolves.toEqual({ cardType: "voice", cardRef: { briefId: brief.id, optionsDigest: expect.stringMatching(/^[0-9a-f]{16}$/u) } });
    // Ray shows the card rather than retelling the options, so it never reads them.
    expect((await w.interview.context({ workspaceId: WORKSPACE, briefId: brief.id }))?.slots.map((slot) => slot.key)).not.toContain("voice_options");
  });

  it("shows the voices with what the operator chose, and records the voice clicked with their own words on it", async () => {
    const w = await identityWorld();
    const ref = await w.cardOf("voice");

    await expect(w.card("voice-card", "voice", ref, { index: 1, adjustment: "Never use slang." })).resolves.toBe("recorded");

    expect(w.slotOf("voice")).toMatchObject({ origin: "operator_choice", status: "settled", value: { index: 1, label: "Bright", adjustment: "Never use slang.", greetingKept: true } });
    await expect(w.interview.presentCard({ workspaceId: WORKSPACE, cardType: "voice", cardRef: ref })).resolves.toMatchObject({
      status: "settled", noVoiceInSource: false, chosen: { index: 1, adjustment: "Never use slang." },
      voices: [expect.objectContaining({ index: 0, label: "Calm" }), expect.objectContaining({ index: 1 }), expect.objectContaining({ index: 2 })],
    });
  });

  it("takes the first voice, marked assumed, for a skipped voice, and leaves a skipped name to the job description", async () => {
    const w = await identityWorld();

    await w.card("voice-card", "voice", await w.cardOf("voice"), { skip: true });
    await w.card("name-card", "name", await w.cardOf("name"), { skip: true });

    expect(w.slotOf("voice")).toMatchObject({ origin: "assumed", status: "settled", value: { index: 0, label: "Calm", adjustment: null, greetingKept: true } });
    expect(w.slotOf("name")).toMatchObject({ status: "skipped" });
  });

  it("keeps the words an operator gives later on a voice they skipped", async () => {
    const w = await identityWorld();
    await w.card("voice-card", "voice", await w.cardOf("voice"), { skip: true });

    await expect(w.interview.recordAnswer(w.scope(), { slot: "voice_adjustment", text: "Use first names." })).resolves.toMatchObject({ slot: "voice_adjustment", status: "settled", origin: "assumed" });
    expect(w.slotOf("voice")).toMatchObject({ origin: "assumed", value: { index: 0, adjustment: "Use first names." } });
  });

  it("records a name picked from the card or typed, and refuses a pick the card does not offer", async () => {
    const w = await identityWorld();
    const ref = await w.cardOf("name");

    await expect(w.card("name-card", "name", ref, { name: "Someone Else", how: "chose" })).rejects.toMatchObject({ statusCode: 400, code: "invalid_card_answer" });
    await expect(w.card("name-card", "name", ref, { name: "Mira", how: "chose" })).resolves.toBe("recorded");
    expect(w.slotOf("name")).toMatchObject({ origin: "operator_choice", status: "settled", value: { text: "Mira" } });
    await expect(w.interview.presentCard({ workspaceId: WORKSPACE, cardType: "name", cardRef: ref })).resolves.toMatchObject({ status: "settled", chosen: "Mira", names: [{ index: 0, text: "Mira", reason: "Short and friendly." }, expect.anything()] });

    const typed = await identityWorld();
    await typed.card("name-card", "name", await typed.cardOf("name"), { name: "Wren", how: "typed" });
    expect(typed.slotOf("name")).toMatchObject({ origin: "operator", value: { text: "Wren" } });
    expect(typed.telemetry.emit).toHaveBeenCalledWith(expect.objectContaining({ eventType: "onboarding.card_answered", metadata: expect.objectContaining({ cardType: "name", answerKind: "typed" }) }));
  });

  it("refuses a voice at a place the card does not offer as an invalid answer, and records nothing", async () => {
    const w = world();
    const brief = await w.start();
    await w.answer(brief.id);
    await w.slot(brief.id, "voice_options", { ...options, voices: [voiceOf("Calm")] }, "generated", "settled");

    await expect(w.card("voice-card", "voice", (await w.interview.cardFor(w.scope(), "voice")).cardRef, { index: 2 })).rejects.toMatchObject({ statusCode: 400, code: "invalid_card_answer" });
    expect(w.briefs.slots.get(brief.id)?.find((slot) => slot.key === "voice")).toBeUndefined();
  });

  it("makes a card stale once the options are drafted again, and once its choice is made", async () => {
    const w = await identityWorld();
    const ref = await w.cardOf("voice");

    await w.slot(w.brief.id, "voice_options", { ...options, voices: [voiceOf("Brisk")] }, "generated", "settled");
    await expect(w.card("voice-card", "voice", ref, { index: 0 })).rejects.toMatchObject({ code: "card_stale" });
    await expect(w.interview.presentCard({ workspaceId: WORKSPACE, cardType: "voice", cardRef: ref })).resolves.toBeNull();

    const fresh = await w.cardOf("voice");
    await w.card("voice-card-2", "voice", fresh, { index: 0 });
    await expect(w.card("voice-card-3", "voice", fresh, { index: 0 })).rejects.toMatchObject({ code: "card_stale" });
  });

  it("keeps the operator's words on a voice they chose, clears them on a skip, and refuses them before a voice is chosen", async () => {
    const w = await identityWorld();

    await expect(w.interview.recordAnswer(w.scope(), { slot: "voice_adjustment", text: "Use first names." })).rejects.toMatchObject({ code: "slot_not_open" });
    await w.card("voice-card", "voice", await w.cardOf("voice"), { index: 0 });

    await expect(w.interview.recordAnswer(w.scope(), { slot: "voice_adjustment", text: "Use first names." })).resolves.toMatchObject({ slot: "voice_adjustment", status: "settled", origin: "operator_choice" });
    expect(w.slotOf("voice")).toMatchObject({ value: { index: 0, adjustment: "Use first names." } });
    await expect(w.interview.recordAnswer(w.scope(), { slot: "voice_adjustment", text: "x".repeat(301) })).rejects.toMatchObject({ statusCode: 400 });
    await w.interview.recordAnswer(w.scope(), { slot: "voice_adjustment", skip: true });
    expect(w.slotOf("voice")).toMatchObject({ value: { adjustment: null } });
  });
});

describe("the job description Ray proposes", () => {
  const payload = { name: "Mira", summary: "Answers guests.", presentation: { agentPublished: false, routineDrafted: true }, briefId: "brief", briefVersion: 4, items: [] };

  it("hands Ray the thread brief's job description, and marks a wait so the job that ends it offers the description", async () => {
    let draft: JobDescriptionDraft = { state: "not_ready", waitingFor: ["assemble"] };
    const w = world({ draft: vi.fn(async () => draft) });
    const brief = await w.start();

    await expect(w.interview.jobDescription(w.scope())).resolves.toEqual({ state: "not_ready", waitingFor: ["assemble"] });
    expect(w.briefs.briefs.get(brief.id)?.observed.jobDescriptionAwaited).toBe(true);

    draft = { state: "ready", payload, versionToken: "jd1.a.b.c" };
    await expect(w.interview.jobDescription(w.scope())).resolves.toEqual({ state: "ready", briefId: brief.id, payload, versionToken: "jd1.a.b.c" });
    expect(w.briefs.briefs.get(brief.id)?.observed.jobDescriptionAwaited).toBeUndefined();
  });

  it("refuses a signed brief, and a thread that is not the operator's onboarding thread", async () => {
    const w = world({ draft: async () => ({ state: "signed" }) });
    await w.start();

    await expect(w.interview.jobDescription(w.scope())).rejects.toMatchObject({ statusCode: 409, code: "job_description_signed" });
    await expect(w.interview.jobDescription(w.scope(THREAD, TEAMMATE))).rejects.toMatchObject({ code: "not_onboarding_thread" });
  });
});

describe("what the context says is open", () => {
  it("lists the sources card as a card to show only while the brief holds no material", async () => {
    const w = world();
    const brief = await w.start();
    const before = (await w.interview.context({ workspaceId: WORKSPACE, briefId: brief.id }))!;
    expect(before).toMatchObject({ openCard: { card: "sources" }, moreMaterial: false });
    expect(before.allowedCards).toContainEqual({ card: "sources" });

    await w.service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "text", text: "Check-in is at 15:00." } });
    const after = (await w.interview.context({ workspaceId: WORKSPACE, briefId: brief.id }))!;
    expect(after.allowedCards).not.toContainEqual({ card: "sources" });
    expect(after.moreMaterial).toBe(true);
  });

  it("after the procedure is answered nothing in the context asks for a card, and the sources card is not one", async () => {
    const w = world();
    const brief = await w.start();
    await w.service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "text", text: "Check-in is at 15:00." } });
    await w.slot(brief.id, "first_question", { text: "When is check-in?", language: null }, "operator", "settled");
    await w.slot(brief.id, "procedure", { text: "Collect the dates and hand them to the desk.", language: null }, "operator", "settled");
    const context = (await w.interview.context({ workspaceId: WORKSPACE, briefId: brief.id }))!;
    expect(context.openCard).toBeNull();
    expect(context.allowedCards).toEqual([]);
    expect(context.moreMaterial).toBe(true);
  });
});

describe("the cards that close the interview", () => {
  const signed = async (w: ReturnType<typeof world>) => {
    const brief = await w.start();
    w.briefs.briefs.set(brief.id, { ...w.briefs.briefs.get(brief.id)!, signedAt: new Date() });
    return brief;
  };

  it("shows the go-live card for a signed brief whose assistant is not published, and no card once it is", async () => {
    const w = world();
    const brief = await signed(w);
    w.live.published = false;

    await expect(w.interview.cardFor(w.scope(), "go_live")).resolves.toEqual({ cardType: "go_live", cardRef: { briefId: brief.id } });
    expect((await w.interview.context({ workspaceId: WORKSPACE, briefId: brief.id }))).toMatchObject({ openCard: { card: "go_live" }, allowedCards: [{ card: "go_live" }] });

    w.live.published = true;
    await expect(w.interview.cardFor(w.scope(), "go_live")).rejects.toMatchObject({ statusCode: 409, code: "card_not_allowed" });
  });

  it("refuses the go-live card before the job description is signed", async () => {
    const w = world();
    await w.start();
    w.live.published = false;
    await expect(w.interview.cardFor(w.scope(), "go_live")).rejects.toMatchObject({ statusCode: 409, code: "card_not_allowed" });
  });

  it("waits on the first-conversation card once a visitor used the link: it is the open card and nothing else is shown", async () => {
    const w = world();
    const brief = await signed(w);
    w.briefs.briefs.set(brief.id, { ...w.briefs.briefs.get(brief.id)!, firstConversationId: "5c4d3e2f-1a0b-4c9d-8e7f-6a5b4c3d2e1f" });
    const context = await w.interview.context({ workspaceId: WORKSPACE, briefId: brief.id });
    expect(context).toMatchObject({ openCard: { card: "first_conversation" }, allowedCards: [], jobDescription: { next: "none" } });
  });

  it("leaves the onboarding mode for the default one once the first conversation is answered", async () => {
    const w = world();
    const brief = await signed(w);
    const conversationId = "5c4d3e2f-1a0b-4c9d-8e7f-6a5b4c3d2e1f";
    w.briefs.briefs.set(brief.id, { ...w.briefs.briefs.get(brief.id)!, firstConversationId: conversationId });
    expect(await w.interview.modeFor(w.scope())).toMatchObject({ briefId: brief.id });

    expect(await w.briefs.markFirstConversation({ briefId: brief.id, conversationId, by: "operator" })).toBe("marked");

    expect(await w.interview.modeFor(w.scope())).toBeNull();
    expect(await w.interview.cardAfterAnswer(w.scope())).toBeNull();
  });
});
