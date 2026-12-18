import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, expect, it } from "vitest";

import { buildOnboardingCopilot, createOnboardingThreadMessages, onboardingBundleProposals } from "../../src/app/composition/onboardingCopilot.js";
import { CopilotRepository } from "../../src/db/repositories/copilotRepository.js";
import { CopilotThreadRepository } from "../../src/db/repositories/copilotThreadRepository.js";
import { OnboardingBriefRepository } from "../../src/db/repositories/onboardingBriefRepository.js";
import { OnboardingMaterialRepository } from "../../src/db/repositories/onboardingMaterialRepository.js";
import { firstAnswerJob, questionDigest } from "../../src/modules/onboarding/jobs.js";
import { OnboardingInterview, OnboardingService, createFirstAnswerJobHandler, type SetupOutcomesReader } from "../../src/modules/onboarding/public.js";
import { OperatorCopilotService } from "../../src/modules/operatorCopilot/public.js";
import { copilotProactiveMessageJob, createCopilotProactiveMessageHandler } from "../../src/modules/operatorCopilot/proactiveMessages.js";
import { firstPartyCopilotProposalTargetTypes, noContributedCopilotProposals } from "../../src/modules/operatorCopilot/proposalContribution.js";
import { Database } from "../../src/shared/infra/database.js";
import { draftingJobDescription, RecordingJobQueue } from "../support/inMemoryOnboarding.js";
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
  const world = async () => {
    const documentId = await readyDocument();
    const jobs = new RecordingJobQueue();
    const snapshot: { briefId: string | null } = { briefId: null };
    const outcomes: SetupOutcomesReader = { read: async () => ({ agentId, briefId: snapshot.briefId, onboardingState: "open", hasProductionConversation: false, outcomes: [] }) };
    const websites = { crawlingEnabled: false, register: async () => { throw new Error("no site in this test"); } };
    const jobDescription = draftingJobDescription(briefs);
    const threadMessages = createOnboardingThreadMessages(conversations, { draft: (scope) => jobDescription.draft(scope), proposals: { proposalRepository: conversations, auditService: { record: async () => {} } }, accountOf: async () => accountId });
    const service = new OnboardingService({ briefs, progress: material, websites, documents: { createText: async () => ({ documentId }) }, jobs, outcomes, messages: threadMessages.messages });
    const interview = new OnboardingInterview({ briefs, progress: material, outcomes, service, answers: { readAnswer: async () => ANSWER }, websites, jobDescription, proposals: onboardingBundleProposals(conversations) });
    const copilot = buildOnboardingCopilot({ interview, jobDescription, threads, queue: jobs, messages: threadMessages });
    const probe = { ask: async () => ({ outcome: "answered" as const, testSessionId: randomUUID(), turnId: randomUUID(), attemptId: randomUUID(), citations: [] }) };
    const firstAnswer = createFirstAnswerJobHandler({ briefs, progress: material, probe, excerpts: material, jobs, messages: threadMessages.messages });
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
      usageLimitPolicy: { reserveAnswer: async () => ({ commit: async () => {}, release: async () => {} }) } as unknown as ConstructorParameters<typeof OperatorCopilotService>[0]["usageLimitPolicy"],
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
    return { jobs, service, interview, copilot, firstAnswer, proactive, ray, run, start };
  };

  it("binds a brief to one Ray thread, finds it by that thread, and lists the workspace's onboarding threads", async () => {
    const { brief } = await briefs.findOrCreate({ workspaceId, agentId, operatorUserId, operatorLanguage: "en" });
    const first = await conversations.createConversation({ workspaceId, operatorUserId, title: null });
    const second = await conversations.createConversation({ workspaceId, operatorUserId, title: null });

    expect(await briefs.bindConversation({ briefId: brief.id, conversationId: first.id })).toBe(true);
    expect(await briefs.bindConversation({ briefId: brief.id, conversationId: second.id })).toBe(false);
    expect(await briefs.findByConversation({ workspaceId, conversationId: first.id })).toMatchObject({ id: brief.id, copilotConversationId: first.id });
    expect(await briefs.findByConversation({ workspaceId: randomUUID(), conversationId: first.id })).toBeNull();
    expect(await briefs.listConversationIds(workspaceId)).toContain(first.id);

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
});
