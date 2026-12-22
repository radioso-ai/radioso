import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, expect, it } from "vitest";

import { buildOnboardingCopilot, createOnboardingThreadMessages, onboardingBundleProposals } from "../../src/app/composition/onboardingCopilot.js";
import { CopilotRepository } from "../../src/db/repositories/copilotRepository.js";
import { CopilotThreadRepository } from "../../src/db/repositories/copilotThreadRepository.js";
import { OnboardingBriefRepository } from "../../src/db/repositories/onboardingBriefRepository.js";
import { OnboardingMaterialRepository } from "../../src/db/repositories/onboardingMaterialRepository.js";
import { firstAnswerJob, offerJobDescriptionJob, questionDigest } from "../../src/modules/onboarding/jobs.js";
import { OnboardingInterview, OnboardingService, createFirstAnswerJobHandler, createJobDescriptionOffer, createOfferJobDescriptionJobHandler, type SetupOutcomesReader } from "../../src/modules/onboarding/public.js";
import { createAssembleJobHandler } from "../../src/modules/onboarding/assembleJob.js";
import type { BriefObserved } from "../../src/modules/onboarding/contracts/briefs.js";
import { buildOnboardingTurns } from "../../src/app/composition/onboardingTurns.js";
import { NoopUsageLimitPolicy } from "../../src/shared/domain/usageLimitPolicy.js";
import { OperatorCopilotService } from "../../src/modules/operatorCopilot/public.js";
import { copilotProactiveMessageJob, createCopilotProactiveMessageHandler } from "../../src/modules/operatorCopilot/proactiveMessages.js";
import { firstPartyCopilotProposalTargetTypes, noContributedCopilotProposals } from "../../src/modules/operatorCopilot/proposalContribution.js";
import { Database } from "../../src/shared/infra/database.js";
import { draftingJobDescription, RecordingJobQueue, publishedLaunchCards, publishedSurface } from "../support/inMemoryOnboarding.js";
import { resolveIntegrationDatabase } from "./support/integrationDatabase.js";

const { describeIntegration, integrationDatabaseUrl } = await resolveIntegrationDatabase();

const QUESTION = "Is there parking, and a shuttle from the station?";
const ANSWER = "Yes: twelve spaces behind the barn, and a shuttle meets the 10:40 train.";

describeIntegration("the onboarding brief's Ray thread (Postgres)", () => {
  const database = new Database(integrationDatabaseUrl);
  const briefs = new OnboardingBriefRepository(database.kysely);
  const material = new OnboardingMaterialRepository(database.kysely);
  const conversations = new CopilotRepository(database.kysely, firstPartyCopilotProposalTargetTypes);
  const threads = new CopilotThreadRepository(database.kysely);
  const accountId = randomUUID();
  const workspaceId = randomUUID();
  const agentId = randomUUID();
  const operatorUserId = randomUUID();

  beforeAll(async () => {
    await database.query("INSERT INTO accounts (id, name, email, password_hash) VALUES ($1,$2,$3,$4)", [accountId, "Barn Inn", `onboarding-thread-${accountId}@example.com`, "hash"]);
    await database.query("INSERT INTO workspaces (id, account_id, name, public_route_key) VALUES ($1,$2,$3,$4)", [workspaceId, accountId, "Barn Inn", `onboarding-thread-${workspaceId}`]);
    await database.query("INSERT INTO users (id, email, password_hash) VALUES ($1,$2,$3)", [operatorUserId, `onboarding-thread-operator-${operatorUserId}@example.com`, "hash"]);
    await database.query("INSERT INTO agents (id, workspace_id, name) VALUES ($1,$2,'Mira')", [agentId, workspaceId]);
    await database.query("UPDATE workspaces SET default_agent_id = $1 WHERE id = $2", [agentId, workspaceId]);
  });

  afterAll(async () => {
    await database.query("DELETE FROM copilot_conversations WHERE workspace_id = $1", [workspaceId]).catch(() => undefined);
    await database.query("DELETE FROM users WHERE id = $1", [operatorUserId]).catch(() => undefined);
    await database.query("DELETE FROM accounts WHERE id = $1", [accountId]).catch(() => undefined);
    await database.close().catch(() => undefined);
  });

  const readyDocument = async () => {
    const id = randomUUID();
    await database.query(
      "INSERT INTO documents (id, workspace_id, title, source_content, markdown_content, status, source_kind) VALUES ($1,$2,'House rules',$3,$3,'ready','inline_text')",
      [id, workspaceId, "Twelve parking spaces behind the barn. A shuttle meets the 10:40 train."],
    );
    return id;
  };

  /** Onboarding and Ray wired as composition wires them, over Postgres, with every job run by hand and no realtime channel. */
  const world = async (options: { turnLimit?: number } = {}) => {
    const documentId = await readyDocument();
    const jobs = new RecordingJobQueue();
    const snapshot: { briefId: string | null } = { briefId: null };
    const outcomes: SetupOutcomesReader = { read: async () => ({ agentId, briefId: snapshot.briefId, onboardingState: "open", hasProductionConversation: false, outcomes: [] }) };
    const websites = { crawlingEnabled: false, register: async () => { throw new Error("no site in this test"); } };
    const jobDescription = draftingJobDescription(briefs);
    const threadMessages = createOnboardingThreadMessages(conversations, { proposals: { proposalRepository: conversations, auditService: { record: async () => {} } }, accountOf: async () => accountId });
    const service = new OnboardingService({ briefs, progress: material, websites, documents: { createText: async () => ({ documentId }) }, jobs, outcomes, messages: threadMessages.messages });
    const policy = new (class extends NoopUsageLimitPolicy { async getOnboardingTurnLimit() { return options.turnLimit ?? null; } })();
    const turns = buildOnboardingTurns({ db: database.kysely, workspaces: { findById: async () => ({ accountId }) as never }, usageLimitPolicy: policy });
    const launch = publishedLaunchCards(briefs);
    const interview = new OnboardingInterview({ briefs, progress: material, outcomes, service, answers: { readAnswer: async () => ANSWER }, websites, jobDescription, live: publishedSurface, proposals: onboardingBundleProposals(conversations) });
    const copilot = buildOnboardingCopilot({ interview, launch, threads, onboardingTurnsUsed: turns.onboardingTurnsUsed, queue: jobs, messages: threadMessages });
    const probe = { ask: async () => ({ outcome: "answered" as const, testSessionId: randomUUID(), turnId: randomUUID(), attemptId: randomUUID(), citations: [] }) };
    const firstAnswer = createFirstAnswerJobHandler({ briefs, progress: material, probe, room: turns.room, excerpts: material, jobs, messages: threadMessages.messages });
    const proactive = createCopilotProactiveMessageHandler({
      threads,
      cards: copilot.cards,
      capabilityRunner: { runStreaming: () => ({ events: (async function* () {})(), result: Promise.resolve({ terminatedReason: "completed" as const, finalMessage: "Your assistant has its first answer.", stepsTaken: 1, toolResultTokensUsed: 0, wallTimeMs: 1 }) }) },
      prompt: "You are Ray.",
      workspaceRouteKeyResolver: { resolveWorkspaceKey: async () => "barn-inn" },
      metrics: null,
      logger: null,
    });
    const ray = new OperatorCopilotService({
      contributedProposals: noContributedCopilotProposals,
      repository: conversations,
      threads,
      mode: copilot,
      capabilityRunner: { runStreaming: () => { throw new Error("no turn runs in this test"); } },
      usageLimitPolicy: policy,
      auditService: { record: async () => {} },
      workspaceRouteKeyResolver: { resolveWorkspaceKey: async () => "barn-inn" },
      prompt: "You are Ray.",
      tools: [],
      contextContributors: [],
      currentAuthorization: { hasAllPermissions: async () => true },
    });
    const run = async (kind: string, handler: { run: (payload: never, context: never) => Promise<unknown> }) => {
      for (const request of jobs.requests.filter((queued) => queued.kind === kind)) {
        await handler.run(request.payload as never, { jobId: randomUUID(), attempt: 1, signal: new AbortController().signal } as never);
      }
    };
    const start = async () => {
      const { brief } = await service.startBrief({ workspaceId, operatorUserId, agentId: null, operatorLanguage: "en" });
      snapshot.briefId = brief.id;
      return brief;
    };
    return { turns, jobs, service, interview, copilot, firstAnswer, proactive, ray, run, start, threadMessages, jobDescription };
  };

  it("binds a brief to one Ray thread, and finds it by that thread", async () => {
    const { brief } = await briefs.findOrCreate({ workspaceId, agentId, operatorUserId, operatorLanguage: "en" });
    const first = await conversations.createConversation({ workspaceId, operatorUserId, title: null });
    const second = await conversations.createConversation({ workspaceId, operatorUserId, title: null });

    expect(await briefs.bindConversation({ briefId: brief.id, conversationId: first.id })).toBe(true);
    expect(await briefs.bindConversation({ briefId: brief.id, conversationId: second.id })).toBe(false);
    expect(await briefs.findByConversation({ workspaceId, conversationId: first.id })).toMatchObject({ id: brief.id, copilotConversationId: first.id });
    expect(await briefs.findByConversation({ workspaceId: randomUUID(), conversationId: first.id })).toBeNull();

    await conversations.deleteConversation({ id: first.id, workspaceId, operatorUserId });
    expect(await briefs.findByConversation({ workspaceId, conversationId: first.id })).toBeNull();
    await database.query("DELETE FROM onboarding_briefs WHERE id = $1", [brief.id]);
  });

  it("claims a card's answer once, reports a repeat of it as the same, and gives the card back on release", async () => {
    const { brief } = await briefs.findOrCreate({ workspaceId, agentId, operatorUserId, operatorLanguage: "en" });
    const cardId = randomUUID();

    expect(await briefs.claimCardAnswer({ briefId: brief.id, cardId, answerDigest: "a" })).toBe("claimed");
    expect(await briefs.claimCardAnswer({ briefId: brief.id, cardId, answerDigest: "a" })).toBe("same");
    expect(await briefs.claimCardAnswer({ briefId: brief.id, cardId, answerDigest: "b" })).toBe("different");
    expect((await briefs.find({ workspaceId, briefId: brief.id }))?.observed.cardAnswers).toEqual({ [cardId]: "a" });

    await briefs.releaseCardAnswer({ briefId: brief.id, cardId, answerDigest: "b" });
    expect((await briefs.find({ workspaceId, briefId: brief.id }))?.observed.cardAnswers).toEqual({ [cardId]: "a" });
    await briefs.releaseCardAnswer({ briefId: brief.id, cardId, answerDigest: "a" });
    expect(await briefs.claimCardAnswer({ briefId: brief.id, cardId, answerDigest: "b" })).toBe("claimed");
    await database.query("DELETE FROM onboarding_briefs WHERE id = $1", [brief.id]);
  });

  it("reads back everything the jobs observed, so a snapshot it swaps against is the one stored", async () => {
    const { brief } = await briefs.findOrCreate({ workspaceId, agentId, operatorUserId, operatorLanguage: "en" });
    // Every field, so a field the repository does not read back fails here rather than in a job.
    const observed: Required<BriefObserved> = {
      outcomes: { material_read: "done" },
      firstReadDocumentIds: ["doc-a"],
      crawlRefusedSourceIds: [randomUUID()],
      crawlStartFailedSourceIds: [randomUUID()],
      firstAnswerEnded: { questionDigest: questionDigest(QUESTION), reason: "usage_limit", sources: 1 },
      probeTurns: [`onboarding.first_answer:${brief.id}:${questionDigest(QUESTION)}`],
      notesIngestEnded: { reason: "limited_by_plan" },
      cardAnswers: { [randomUUID()]: "digest" },
      jobDescriptionAwaited: true,
    };

    expect(await briefs.replaceObserved({ briefId: brief.id, expected: brief.observed, next: observed })).toBe(true);
    const stored = (await briefs.find({ workspaceId, briefId: brief.id }))!.observed;
    expect(stored).toEqual(observed);
    expect(await briefs.replaceObserved({ briefId: brief.id, expected: stored, next: {} })).toBe(true);
    await database.query("DELETE FROM onboarding_briefs WHERE id = $1", [brief.id]);
  });

  it("offers the job description in the thread once, when the assembly the procedure started finishes", async () => {
    const w = await world();
    const brief = await w.start();
    await w.service.addSource({ workspaceId, briefId: brief.id, source: { kind: "text", text: "Twelve parking spaces behind the barn.", title: "House rules" } });
    const voice = { label: "Warm", line: "Warm and plain.", style: "Friendly and brief.", greeting: "Hello, welcome to the Barn Inn. How can I help?", sample: null, sourceRef: null };
    await briefs.writeSlot({ briefId: brief.id, key: "business_name", value: { text: "Barn Inn", confidence: "high" }, origin: "source", status: "proposed", sourceRef: null });
    await briefs.writeSlot({ briefId: brief.id, key: "voice_options", value: { voices: [voice], names: [{ text: "Mira", reason: "Short." }], noVoiceInSource: true }, origin: "generated", status: "settled", sourceRef: null });
    await briefs.writeSlot({ briefId: brief.id, key: "voice", value: { index: 0, ...voice, adjustment: null, greetingKept: true }, origin: "operator_choice", status: "settled", sourceRef: null });
    await briefs.writeSlot({ briefId: brief.id, key: "name", value: { text: "Mira" }, origin: "operator_choice", status: "settled", sourceRef: null });
    await w.service.recordAnswer({ workspaceId, briefId: brief.id, answer: { slot: "first_question", text: QUESTION } });
    await w.service.recordAnswer({ workspaceId, briefId: brief.id, answer: { slot: "procedure", text: "Ask for the booking reference, then pass it to the front desk." } });
    const offer = createJobDescriptionOffer({ briefs, messages: w.threadMessages.messages, jobDescription: w.jobDescription, openCard: (ref) => w.interview.openCard(ref) });
    const routine = {
      draft: { name: "front-desk", enabled: true, activation: { triggerDescription: "A guest needs a person.", gateRef: null, priority: 0, reentryMode: "once_per_conversation" as const }, slots: [], steps: [{ stableStepId: "ask", kind: "chat" as const, toolRef: null, instruction: "Ask for the booking reference.", ordinal: 0, metadata: {} }], transitions: [], terminals: [{ stableStepId: "end", kind: "complete" as const, instruction: null, ordinal: 0 }] },
      origin: "repaired" as const,
      validation: { ok: true, diagnostics: [] },
    };
    const assemble = createAssembleJobHandler({
      briefs,
      packs: { draft: async () => ({ directives: [{ name: "no-prices-by-chat", condition: { kind: "always" as const }, action: "Never quote a price in the chat." }], routine }) },
      models: { complete: async () => JSON.stringify({ text: "The assistant answers guests' questions about the Barn Inn." }) },
      offer,
    });

    await w.run("onboarding.assemble", assemble);
    await w.run("onboarding.assemble", assemble);
    await w.run(copilotProactiveMessageJob.kind, w.proactive);

    const thread = (await briefs.find({ workspaceId, briefId: brief.id }))!;
    expect(thread.observed.jobDescriptionAwaited).toBeUndefined();
    const offered = await database.query<{ target_type: string; message_id: string | null }>("SELECT target_type, message_id FROM copilot_proposals WHERE conversation_id = $1", [thread.copilotConversationId]);
    expect(offered).toEqual([{ target_type: "onboarding_bundle", message_id: expect.any(String) }]);
    await conversations.deleteConversation({ id: thread.copilotConversationId!, workspaceId, operatorUserId });
    await database.query("DELETE FROM onboarding_briefs WHERE id = $1", [brief.id]);
  });

  it("offers the job description once the last card is answered, when the drafts finished before the voice and name were chosen", async () => {
    const w = await world();
    const brief = await w.start();
    const thread = { workspaceId, operatorUserId, conversationId: brief.copilotConversationId! };
    await w.service.addSource({ workspaceId, briefId: brief.id, source: { kind: "text", text: "Twelve parking spaces behind the barn.", title: "House rules" } });
    await briefs.writeSlot({ briefId: brief.id, key: "business_name", value: { text: "Barn Inn", confidence: "high" }, origin: "source", status: "proposed", sourceRef: null });
    await w.service.recordAnswer({ workspaceId, briefId: brief.id, answer: { slot: "first_question", text: QUESTION } });
    // With no first answer and no voices yet, the plan asks the procedure first, the usual order.
    expect(await w.interview.openCard({ workspaceId, briefId: brief.id })).toEqual({ card: "question", slot: "procedure" });
    const offer = createJobDescriptionOffer({ briefs, messages: w.threadMessages.messages, jobDescription: w.jobDescription, openCard: (ref) => w.interview.openCard(ref) });
    // The worker runs each offer as it is asked for, and a completed job frees its key for the next answer.
    const offers = createOfferJobDescriptionJobHandler({ offer });
    const runOffers = async () => {
      const queued = w.jobs.requests.filter((request) => request.kind === offerJobDescriptionJob.kind);
      for (const request of queued) {
        await offers.run(request.payload, { jobId: randomUUID(), attempt: 1, signal: new AbortController().signal });
        w.jobs.requests.splice(w.jobs.requests.indexOf(request), 1);
      }
      return queued.length;
    };
    await w.interview.recordAnswer(thread, { slot: "procedure", text: "Ask for the booking reference, then pass it to the front desk." });
    expect(await runOffers()).toBe(1);
    await w.run("onboarding.assemble", createAssembleJobHandler({ briefs, packs: { draft: async () => ({ directives: [], routine: null }) }, models: { complete: async () => JSON.stringify({ text: "The assistant answers guests' questions about the Barn Inn." }) }, offer }));
    // The first answer and the voices land after the drafts; the job that wrote the voices finds the name still open.
    await briefs.writeSlot({ briefId: brief.id, key: "first_answer", value: { question: QUESTION, testSessionId: randomUUID(), turnId: randomUUID(), attemptId: randomUUID(), readSoFar: { pages: 0, files: 1 }, cited: [] }, origin: "generated", status: "settled", sourceRef: null });
    const voice = { label: "Warm", line: "Warm and plain.", style: "Friendly and brief.", greeting: "Hello, welcome to the Barn Inn. How can I help?", sample: null, sourceRef: null };
    await briefs.writeSlot({ briefId: brief.id, key: "voice_options", value: { voices: [voice], names: [{ text: "Mira", reason: "Short." }], noVoiceInSource: true }, origin: "generated", status: "proposed", sourceRef: null });
    await offer({ workspaceId, briefId: brief.id });
    expect(await database.query("SELECT id FROM copilot_proposals WHERE conversation_id = $1", [thread.conversationId])).toEqual([]);

    const answer = async (cardType: "first_answer" | "voice" | "name", cardRef: Record<string, string>, value: unknown) =>
      w.interview.answerCard({ workspaceId, cardId: randomUUID(), cardType, cardRef, answer: value });
    await answer("first_answer", { briefId: brief.id, questionDigest: questionDigest(QUESTION) }, { verdict: "right" });
    await runOffers();
    await answer("voice", (await w.interview.cardFor(thread, "voice")).cardRef, { index: 0 });
    await runOffers();
    expect(await database.query("SELECT id FROM copilot_proposals WHERE conversation_id = $1", [thread.conversationId])).toEqual([]);
    await answer("name", (await w.interview.cardFor(thread, "name")).cardRef, { name: "Mira", how: "chose" });
    expect(await runOffers()).toBe(1);
    await w.run(copilotProactiveMessageJob.kind, w.proactive);

    const offered = await database.query<{ target_type: string; message_id: string | null }>("SELECT target_type, message_id FROM copilot_proposals WHERE conversation_id = $1", [thread.conversationId]);
    expect(offered).toEqual([{ target_type: "onboarding_bundle", message_id: expect.any(String) }]);
    expect((await briefs.find({ workspaceId, briefId: brief.id }))!.observed.jobDescriptionAwaited).toBeUndefined();
    await conversations.deleteConversation({ id: thread.conversationId, workspaceId, operatorUserId });
    await database.query("DELETE FROM onboarding_briefs WHERE id = $1", [brief.id]);
  });

  it("shows the first answer the job posts in the thread's next read, with no realtime channel", async () => {
    const w = await world();
    const brief = await w.start();
    await w.service.addSource({ workspaceId, briefId: brief.id, source: { kind: "text", text: "Twelve parking spaces behind the barn.", title: "House rules" } });
    await w.service.recordAnswer({ workspaceId, briefId: brief.id, answer: { slot: "first_question", text: QUESTION } });
    // The brief's view syncs it: the question is recorded and the text is read, so the first answer is asked for.
    await w.service.sync({ workspaceId, briefId: brief.id });
    expect(w.jobs.requests).toContainEqual(expect.objectContaining({ kind: firstAnswerJob.kind, payload: { workspaceId, briefId: brief.id, questionDigest: questionDigest(QUESTION) } }));

    await w.run(firstAnswerJob.kind, w.firstAnswer);
    await w.run(copilotProactiveMessageJob.kind, w.proactive);

    const thread = (await briefs.find({ workspaceId, briefId: brief.id }))!.copilotConversationId!;
    const read = await w.ray.get(workspaceId, operatorUserId, thread);
    expect(read?.messages.map((message) => message.cards?.map((card) => card.cardType))).toEqual([["sources"], ["first_answer"]]);
    expect(read?.messages.at(-1)).toMatchObject({
      role: "copilot",
      content: "Your assistant has its first answer.",
      cards: [{ cardType: "first_answer", answeredAt: null, data: expect.objectContaining({ question: QUESTION, answer: ANSWER }) }],
    });
    await expect(w.copilot.modes.modeFor({ workspaceId, operatorUserId, conversationId: thread })).resolves.toMatchObject({ mode: "onboarding", briefId: brief.id });

    // The operator deletes the thread; the next start opens another, and the first answer arrives there too.
    await conversations.deleteConversation({ id: thread, workspaceId, operatorUserId });
    const reopened = (await w.start()).copilotConversationId!;
    await w.run(copilotProactiveMessageJob.kind, w.proactive);
    expect(reopened).not.toBe(thread);
    expect((await w.ray.get(workspaceId, operatorUserId, reopened))?.messages.map((message) => message.cards?.map((card) => card.cardType))).toEqual([["sources"], ["first_answer"]]);
  });

  it("refuses Ray's next turn with onboarding_turns once a probe has taken the last turn", async () => {
    const options = { turnLimit: 1_000 };
    const w = await world(options);
    const brief = await w.start();
    const thread = brief.copilotConversationId!;
    await conversations.createMessage({ conversationId: thread, role: "operator", content: "Parking." });
    // The plan's limit sits one turn above what the workspace has used: the probe takes the last one.
    const before = await w.turns.onboardingTurnsUsed(workspaceId);
    options.turnLimit = before + 1;
    expect(await w.turns.room.claim({ workspaceId, briefId: brief.id, key: "first-answer-key" })).toBe("claimed");
    expect(await w.turns.onboardingTurnsUsed(workspaceId)).toBe(before + 1);
    expect(await w.turns.room.claim({ workspaceId, briefId: brief.id, key: "another-key" })).toBe("turn_cap");

    const turn = async () => {
      for await (const _event of w.ray.runTurn({
        surface: "dashboard", workspaceId, accountId, operatorUserId, conversationId: thread, message: "And pets?",
        pageContext: { view: "other", agentId: null, conversationId: null, selection: null, entities: [] },
        permissions: new Set(["workspace.agents.manage", "workspace.agents.read"]),
      })) { /* the refusal throws before any event */ }
    };
    await expect(turn()).rejects.toMatchObject({ statusCode: 429, code: "usage_limit_exceeded", details: { resource: "onboarding_turns", limit: before + 1, used: before + 1 } });
    await database.query("DELETE FROM onboarding_briefs WHERE id = $1", [brief.id]);
  });
});
