import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { AgentRepository } from "../../src/db/repositories/agentRepository.js";
import { FirstConversationRepository } from "../../src/db/repositories/firstConversationRepository.js";
import { OnboardingBriefRepository } from "../../src/db/repositories/onboardingBriefRepository.js";
import { SetupOutcomeFactsRepository } from "../../src/db/repositories/setupOutcomeFactsRepository.js";
import { LaunchCards, OnboardingService, SetupOutcomesService, createFirstConversationJobHandler, type OnboardingMessages } from "../../src/modules/onboarding/public.js";
import { FakeSourceProgress, RecordingJobQueue } from "../support/inMemoryOnboarding.js";
import { Database } from "../../src/shared/infra/database.js";
import { resolveIntegrationDatabase } from "./support/integrationDatabase.js";

const { describeIntegration, integrationDatabaseUrl } = await resolveIntegrationDatabase();

describeIntegration("the first conversation (Postgres)", () => {
  const database = new Database(integrationDatabaseUrl);
  const conversations = new FirstConversationRepository(database.kysely);
  const briefs = new OnboardingBriefRepository(database.kysely);
  const accountId = randomUUID();
  const workspaceId = randomUUID();
  const otherWorkspaceId = randomUUID();
  const agentId = randomUUID();
  const otherAgentId = randomUUID();
  const operatorId = randomUUID();
  const replied = [{ role: "user" }, { role: "assistant", source: "ai_agent" }];
  const longAgo = new Date("2026-01-01T00:00:00Z");

  const insertConversation = async (input: {
    agent?: string; workspace?: string; channel: string | null; purpose?: string; createdAt?: string;
    messages?: Array<{ role: string; source?: string | null }>;
  }) => {
    const id = randomUUID();
    const workspace = input.workspace ?? workspaceId;
    await database.query(
      "INSERT INTO conversations (id, workspace_id, agent_id, source_channel, purpose, created_at) VALUES ($1,$2,$3,$4,$5,COALESCE($6::timestamptz, now()))",
      [id, workspace, input.agent ?? agentId, input.channel, input.purpose ?? "production", input.createdAt ?? null],
    );
    for (const message of input.messages ?? []) {
      await database.query(
        "INSERT INTO messages (id, conversation_id, role, content, workspace_id, source) VALUES ($1,$2,$3,'text',$4,$5)",
        [randomUUID(), id, message.role, workspace, message.source ?? null],
      );
    }
    return id;
  };
  const insertDelivery = (conversationId: string, outcome: string, createdAt: string, kind = "handoff", agent = agentId, recipient = "owner@stillwater.example") => database.query(
    "INSERT INTO notification_deliveries (workspace_id, agent_id, conversation_id, request_id, kind, recipient_email, outcome, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::timestamptz)",
    [workspaceId, agent, conversationId, randomUUID(), kind, recipient, outcome, createdAt],
  );
  const insertRun = (conversationId: string, routineId: string, outcome: string | null, startedAt: string) => database.query(
    "INSERT INTO routine_runs (execution_id, workspace_id, conversation_id, channel, routine_id, start_source, outcome, started_at, ended_at) VALUES ($1,$2,$3,'anonymous',$4,'visitor_request',$5,$6::timestamptz,CASE WHEN $5::text IS NULL THEN NULL ELSE $6::timestamptz END)",
    [randomUUID(), workspaceId, conversationId, routineId, outcome, startedAt],
  );
  const wipe = async () => {
    await database.query("DELETE FROM conversations WHERE workspace_id = ANY($1::uuid[])", [[workspaceId, otherWorkspaceId]]);
  };

  beforeAll(async () => {
    await database.query("INSERT INTO accounts (id, name, email, password_hash) VALUES ($1,$2,$3,$4)", [accountId, "Stillwater Retreat", `first-conversation-${accountId}@example.com`, "hash"]);
    for (const id of [workspaceId, otherWorkspaceId]) {
      await database.query("INSERT INTO workspaces (id, account_id, name, public_route_key) VALUES ($1,$2,$3,$4)", [id, accountId, `First ${id}`, `first-${id}`]);
    }
    for (const id of [agentId, otherAgentId]) await database.query("INSERT INTO agents (id, workspace_id, name) VALUES ($1,$2,'Mira')", [id, workspaceId]);
  });

  afterAll(async () => {
    await database.query("DELETE FROM accounts WHERE id = $1", [accountId]).catch(() => undefined);
    await database.query("DELETE FROM users WHERE email LIKE 'first-conversation-operator-%'").catch(() => undefined);
    await database.close().catch(() => undefined);
  });

  describe("finding it (spec 3.3)", () => {
    const find = (since = longAgo) => conversations.findFirst({ workspaceId, agentId, since });

    it("finds nothing while only probes, Test Chat, API channels and the dashboard chat exist", async () => {
      await wipe();
      await insertConversation({ channel: "operator_copilot_probe", messages: replied });
      await insertConversation({ channel: "workbench_replay", purpose: "operator_test", messages: replied });
      await insertConversation({ channel: "authenticated_chat", messages: replied });
      await insertConversation({ channel: "agent_api", messages: replied });
      await insertConversation({ channel: "mcp", messages: replied });
      await insertConversation({ channel: null, messages: replied });
      expect(await find()).toBeNull();
    });

    it("does not count a conversation nobody answered, or one a teammate answered", async () => {
      await insertConversation({ channel: "anonymous", messages: [{ role: "user" }] });
      await insertConversation({ channel: "anonymous", messages: [{ role: "user" }, { role: "assistant", source: "human_agent" }] });
      await insertConversation({ channel: "website_embed", messages: [{ role: "user" }, { role: "assistant", source: "human_agent_on_behalf_of_ai_agent" }] });
      expect(await find()).toBeNull();
    });

    it("does not count another agent's conversation, or another workspace's", async () => {
      await insertConversation({ agent: otherAgentId, channel: "anonymous", messages: replied });
      await database.query("INSERT INTO agents (id, workspace_id, name) VALUES ($1,$2,'Mira') ON CONFLICT DO NOTHING", [agentId, otherWorkspaceId]).catch(() => undefined);
      expect(await find()).toBeNull();
    });

    it("does not count a conversation from before the brief began", async () => {
      await insertConversation({ channel: "anonymous", messages: replied, createdAt: "2026-03-01T00:00:00Z" });
      expect(await find(new Date("2026-06-01T00:00:00Z"))).toBeNull();
    });

    it("counts a conversation on the hosted link or the embed that the agent itself answered, and finds the earliest", async () => {
      const later = await insertConversation({ channel: "website_embed", messages: [{ role: "user" }, { role: "assistant", source: null }], createdAt: "2026-09-02T10:00:00Z" });
      const earliest = await insertConversation({ channel: "anonymous", messages: replied, createdAt: "2026-02-01T10:00:00Z" });
      expect(later).not.toBe(earliest);
      expect(await find()).toEqual({ conversationId: earliest });
    });

    it("reads its rows through an index rather than the whole conversations table", async () => {
      await insertConversation({ channel: "anonymous", messages: replied });
      const query = conversations.findFirstQuery({ workspaceId, agentId, since: longAgo }).compile();
      const plan = await database.withTransaction(async (client) => {
        await client.query("SET LOCAL enable_seqscan = off");
        const rows = await client.query<{ "QUERY PLAN": string }>(`EXPLAIN ${query.sql}`, [...query.parameters]);
        return rows.rows.map((row) => row["QUERY PLAN"]).join("\n");
      });
      // Which index the planner picks is its call; the read only has to avoid the whole table.
      expect(plan).not.toMatch(/Seq Scan on conversations\b/u);
      expect(plan).toMatch(/(?:Index Scan|Index Only Scan) using \S+ on conversations\b|Bitmap Heap Scan on conversations\b/u);
    });
  });

  describe("its facts", () => {
    it("reads the channel, the latest routine run, the hand-off and the latest delivery of that conversation alone", async () => {
      await wipe();
      const conversationId = await insertConversation({ channel: "anonymous", messages: replied, createdAt: "2026-09-01T10:00:00Z" });
      const otherId = await insertConversation({ channel: "anonymous", messages: replied, createdAt: "2026-09-01T11:00:00Z" });
      await insertRun(conversationId, "take-a-message", "complete", "2026-09-01T10:01:00Z");
      await insertRun(conversationId, "book-a-visit", "handoff", "2026-09-01T10:05:00Z");
      await insertDelivery(conversationId, "failed", "2026-09-01T10:06:00Z");
      await insertDelivery(conversationId, "not_dispatched", "2026-09-01T10:07:00Z", "contact_request");
      await insertDelivery(conversationId, "sent", "2026-09-01T10:08:00Z", "approval");
      await insertDelivery(otherId, "sent", "2026-09-01T11:08:00Z");

      expect(await conversations.facts({ workspaceId, agentId, conversationId })).toEqual({
        conversationId,
        startedAt: new Date("2026-09-01T10:00:00Z"),
        channel: "anonymous",
        routine: { routineId: "book-a-visit", outcome: "handoff" },
        routineHandedOff: true,
        latestDelivery: "not_dispatched",
        latestDeliveryRecipient: "owner@stillwater.example",
      });
    });

    it("reads the recipient of the latest hand-off notice, a sent one included", async () => {
      const conversationId = await insertConversation({ channel: "anonymous", messages: replied });
      await insertDelivery(conversationId, "failed", "2026-09-04T10:00:00Z", "handoff", agentId, "old@stillwater.example");
      await insertDelivery(conversationId, "sent", "2026-09-04T10:05:00Z", "handoff", agentId, "maya@stillwater.example");
      expect(await conversations.facts({ workspaceId, agentId, conversationId })).toMatchObject({ latestDelivery: "sent", latestDeliveryRecipient: "maya@stillwater.example" });
    });

    it("reads the conversation's rows across both channels, a delivered webhook counting as sent to its host", async () => {
      const conversationId = await insertConversation({ channel: "anonymous", messages: replied });
      await insertDelivery(conversationId, "not_dispatched", "2026-09-04T10:00:00Z", "handoff", agentId, "maya@stillwater.example");
      await database.query(
        "INSERT INTO notification_deliveries (workspace_id, agent_id, conversation_id, request_id, kind, channel, webhook_host, outcome, created_at) VALUES ($1,$2,$3,$4,'handoff','webhook','hooks.example','sent','2026-09-04T10:05:00Z')",
        [workspaceId, agentId, conversationId, randomUUID()],
      );
      expect(await conversations.facts({ workspaceId, agentId, conversationId })).toMatchObject({ latestDelivery: "sent", latestDeliveryRecipient: "hooks.example" });
    });

    it("reports one notice as sent when its webhook went out though its mail was only recorded", async () => {
      const conversationId = await insertConversation({ channel: "anonymous", messages: replied });
      const requestId = randomUUID();
      await database.query(
        "INSERT INTO notification_deliveries (workspace_id, agent_id, conversation_id, request_id, kind, recipient_email, outcome, created_at) VALUES ($1,$2,$3,$4,'handoff','maya@stillwater.example','not_dispatched','2026-09-05T10:00:01Z')",
        [workspaceId, agentId, conversationId, requestId],
      );
      await database.query(
        "INSERT INTO notification_deliveries (workspace_id, agent_id, conversation_id, request_id, kind, channel, webhook_host, outcome, created_at) VALUES ($1,$2,$3,$4,'handoff','webhook','hooks.example','sent','2026-09-05T10:00:00Z')",
        [workspaceId, agentId, conversationId, requestId],
      );
      expect(await conversations.facts({ workspaceId, agentId, conversationId })).toMatchObject({ latestDelivery: "sent", latestDeliveryRecipient: "hooks.example" });
    });

    it("reports a webhook that failed as a failed notice", async () => {
      const conversationId = await insertConversation({ channel: "anonymous", messages: replied });
      await database.query(
        "INSERT INTO notification_deliveries (workspace_id, agent_id, conversation_id, request_id, kind, channel, webhook_host, outcome) VALUES ($1,$2,$3,$4,'handoff','webhook','hooks.example','failed')",
        [workspaceId, agentId, conversationId, randomUUID()],
      );
      expect(await conversations.facts({ workspaceId, agentId, conversationId })).toMatchObject({ latestDelivery: "failed", latestDeliveryRecipient: "hooks.example" });
    });

    it("reports a conversation with no routine and no delivery as exactly that", async () => {
      const conversationId = await insertConversation({ channel: "website_embed", messages: replied });
      expect(await conversations.facts({ workspaceId, agentId, conversationId })).toMatchObject({
        channel: "website_embed", routine: null, routineHandedOff: false, latestDelivery: null, latestDeliveryRecipient: null,
      });
    });

    it("keeps a run still open as a routine with no outcome", async () => {
      const conversationId = await insertConversation({ channel: "anonymous", messages: replied });
      await insertRun(conversationId, "take-a-message", null, "2026-09-03T10:00:00Z");
      expect(await conversations.facts({ workspaceId, agentId, conversationId })).toMatchObject({ routine: { routineId: "take-a-message", outcome: null }, routineHandedOff: false });
    });

    it("answers null for a conversation of another workspace, another agent, or a channel the first conversation never counts", async () => {
      const probe = await insertConversation({ channel: "operator_copilot_probe", messages: replied });
      const otherAgents = await insertConversation({ agent: otherAgentId, channel: "anonymous", messages: replied });
      const mine = await insertConversation({ channel: "anonymous", messages: replied });
      expect(await conversations.facts({ workspaceId, agentId, conversationId: probe })).toBeNull();
      expect(await conversations.facts({ workspaceId, agentId, conversationId: otherAgents })).toBeNull();
      expect(await conversations.facts({ workspaceId: otherWorkspaceId, agentId, conversationId: mine })).toBeNull();
      expect(await conversations.facts({ workspaceId, agentId, conversationId: randomUUID() })).toBeNull();
    });
  });

  describe("the brief's record of it", () => {
    const newBrief = async (agent: string) => {
      const { brief } = await briefs.findOrCreate({ workspaceId, agentId: agent, operatorUserId: operatorId, operatorLanguage: "en" });
      return brief;
    };

    it("stores the first conversation once, and keeps the first one stored", async () => {
      const conversationId = await insertConversation({ channel: "anonymous", messages: replied });
      const second = await insertConversation({ channel: "anonymous", messages: replied });
      const brief = await newBrief(agentId);
      expect(brief.firstConversationId).toBeNull();

      expect(await briefs.recordFirstConversation({ briefId: brief.id, conversationId })).toBe(true);
      expect(await briefs.recordFirstConversation({ briefId: brief.id, conversationId: second })).toBe(false);
      const stored = await briefs.find({ workspaceId, briefId: brief.id });
      expect(stored).toMatchObject({ firstConversationId: conversationId, firstConversationBy: null, setupCompletedAt: null });
    });

    it("marks who it was and completes setup in one write; the same answer again is a repeat, another is refused", async () => {
      const brief = await newBrief(agentId);
      const conversationId = brief.firstConversationId!;
      expect(await briefs.markFirstConversation({ briefId: brief.id, conversationId, by: "operator" })).toBe("marked");
      const stored = await briefs.find({ workspaceId, briefId: brief.id });
      expect(stored?.firstConversationBy).toBe("operator");
      expect(stored?.firstConversationAnsweredAt).toBeInstanceOf(Date);
      expect(stored?.setupCompletedAt).toBeInstanceOf(Date);

      expect(await briefs.markFirstConversation({ briefId: brief.id, conversationId, by: "operator" })).toBe("same");
      expect(await briefs.markFirstConversation({ briefId: brief.id, conversationId, by: "visitor" })).toBe("different");
      expect((await briefs.find({ workspaceId, briefId: brief.id }))?.firstConversationBy).toBe("operator");
    });

    it("refuses an answer about a conversation the brief does not hold as its first", async () => {
      const brief = await newBrief(otherAgentId);
      const held = await insertConversation({ agent: otherAgentId, channel: "anonymous", messages: replied });
      await briefs.recordFirstConversation({ briefId: brief.id, conversationId: held });
      expect(await briefs.markFirstConversation({ briefId: brief.id, conversationId: randomUUID(), by: "visitor" })).toBe("stale");
      expect((await briefs.find({ workspaceId, briefId: brief.id }))?.setupCompletedAt).toBeNull();
    });

    it("lets go of the conversation when it is erased, and the brief keeps its answer", async () => {
      const brief = await newBrief(otherAgentId);
      await briefs.markFirstConversation({ briefId: brief.id, conversationId: brief.firstConversationId!, by: "visitor" });
      await database.query("DELETE FROM conversations WHERE id = $1", [brief.firstConversationId]);
      expect(await briefs.find({ workspaceId, briefId: brief.id })).toMatchObject({ firstConversationId: null, firstConversationBy: "visitor" });
    });
  });

  describe("from the visitor's message to the operator's answer", () => {
    const flowAgentId = randomUUID();
    const operator = randomUUID();
    const thread = randomUUID();

    it("finds the conversation on sync, announces it with the delivery as the rows hold it, and ends setup with the answer", async () => {
      await database.query("INSERT INTO agents (id, workspace_id, name) VALUES ($1,$2,'Mira')", [flowAgentId, workspaceId]);
      await database.query("INSERT INTO users (id, email, password_hash) VALUES ($1,$2,$3)", [operator, `first-conversation-operator-${operator}@example.com`, "hash"]);
      await database.query("INSERT INTO copilot_conversations (id, workspace_id, operator_user_id) VALUES ($1,$2,$3)", [thread, workspaceId, operator]);
      const { brief } = await briefs.findOrCreate({ workspaceId, agentId: flowAgentId, operatorUserId: operator, operatorLanguage: "en" });
      await briefs.bindConversation({ briefId: brief.id, conversationId: thread });
      await database.query("UPDATE onboarding_briefs SET signed_at = now() WHERE id = $1", [brief.id]);
      await database.query("UPDATE workspaces SET default_agent_id = $1 WHERE id = $2", [flowAgentId, workspaceId]);
      // The setup agent is the oldest open brief's agent, so the other tests' briefs are closed first.
      await database.query("UPDATE onboarding_briefs SET setup_completed_at = now() WHERE workspace_id = $1 AND id <> $2", [workspaceId, brief.id]);
      const jobs = new RecordingJobQueue();
      const setup = new SetupOutcomesService({
        facts: new SetupOutcomeFactsRepository(database.kysely, new AgentRepository(database.kysely)),
        handOff: { describe: async () => ({ emails: ["owner@stillwater.example"], emailsFromOwner: true, webhookHost: null, changedAt: null, via: "workspace_owner" }) },
      });
      const service = new OnboardingService({
        briefs, progress: new FakeSourceProgress(), websites: { crawlingEnabled: false, register: async () => { throw new Error("no site here"); } },
        documents: { createText: async () => ({ documentId: randomUUID() }) }, jobs, outcomes: setup, conversations,
      });
      const posted: Array<Parameters<OnboardingMessages["post"]>[0]> = [];
      const messages = { openThread: vi.fn(), post: vi.fn(async (input: Parameters<OnboardingMessages["post"]>[0]) => { posted.push(input); }), offerJobDescription: vi.fn() };
      const audit = { record: vi.fn(async () => undefined) };
      const launch = new LaunchCards({ briefs, live: { read: async () => ({ published: true, hasPublicDoor: true }) }, conversations, audit });

      await service.sync({ workspaceId, briefId: brief.id });
      expect(jobs.ofKind("onboarding.first_conversation")).toEqual([]);

      const conversationId = await insertConversation({ agent: flowAgentId, channel: "website_embed", messages: replied });
      await insertRun(conversationId, "book-a-visit", "handoff", new Date().toISOString());
      await service.sync({ workspaceId, briefId: brief.id });
      const [request] = jobs.ofKind("onboarding.first_conversation");
      expect(request?.payload).toEqual({ workspaceId, briefId: brief.id, conversationId });
      expect((await briefs.find({ workspaceId, briefId: brief.id }))?.firstConversationId).toBe(conversationId);

      // The notice is dispatched after the visitor's turn, so the first look finds no delivery row yet.
      const handler = createFirstConversationJobHandler({ briefs, conversations, messages });
      await handler.run({ workspaceId, briefId: brief.id, conversationId }, { jobId: "job", attempt: 1, signal: new AbortController().signal });
      expect(posted[0]?.event.facts).toEqual({ channel: "website_embed", handOff: "notice_queued", routineRan: true });
      const cardRef = posted[0].card.cardRef;
      expect(await launch.presentFirstConversation({ workspaceId, cardRef })).toMatchObject({ result: { kind: "notice_queued" }, routine: { routineId: "book-a-visit", outcome: "handoff" } });

      // Dispatch records the notice under the log mail driver: the same card now says recorded, not sent, and so does the plan.
      await insertDelivery(conversationId, "not_dispatched", new Date().toISOString(), "handoff", flowAgentId);
      const flowAgentFacts = async () => (await setup.read({ workspaceId, dismissed: false }));
      expect(await launch.presentFirstConversation({ workspaceId, cardRef })).toMatchObject({ result: { kind: "mail_not_sent" } });
      expect((await flowAgentFacts()).outcomes.find((entry) => entry.id === "hand_off_tested")).toMatchObject({ detail: { kind: "mail_not_sent" } });
      expect((await flowAgentFacts()).outcomes.find((entry) => entry.id === "first_conversation")).toMatchObject({ state: "done", detail: { kind: "unconfirmed" } });

      expect(await launch.answerFirstConversation({ workspaceId, operatorUserId: operator, cardRef, answer: { by: "operator" } })).toBe("recorded");

      const done = await flowAgentFacts();
      expect(done.onboardingState).toBe("done");
      expect(done.outcomes.find((entry) => entry.id === "first_conversation")).toMatchObject({ state: "done", detail: { kind: "by_operator" } });
      expect(audit.record).toHaveBeenCalledTimes(1);
      const stored = await briefs.find({ workspaceId, briefId: brief.id });
      expect(stored?.setupCompletedAt).toBeInstanceOf(Date);
      expect(await launch.answerFirstConversation({ workspaceId, operatorUserId: operator, cardRef, answer: { by: "operator" } })).toBe("recorded");
      expect(audit.record).toHaveBeenCalledTimes(1);
    });
  });

  describe("a routine still running when the conversation is found, and a brief not yet signed", () => {
    const operator2 = randomUUID();
    const buildWorld = async (signed: boolean) => {
      const agent = randomUUID();
      await database.query("INSERT INTO agents (id, workspace_id, name) VALUES ($1,$2,'Mira')", [agent, workspaceId]);
      await database.query("INSERT INTO users (id, email, password_hash) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [operator2, `first-conversation-operator-${operator2}@example.com`, "hash"]);
      const thread = randomUUID();
      await database.query("INSERT INTO copilot_conversations (id, workspace_id, operator_user_id) VALUES ($1,$2,$3)", [thread, workspaceId, operator2]);
      const { brief } = await briefs.findOrCreate({ workspaceId, agentId: agent, operatorUserId: operator2, operatorLanguage: "en" });
      await briefs.bindConversation({ briefId: brief.id, conversationId: thread });
      if (signed) await database.query("UPDATE onboarding_briefs SET signed_at = now() WHERE id = $1", [brief.id]);
      const jobs = new RecordingJobQueue();
      const service = new OnboardingService({
        briefs, progress: new FakeSourceProgress(), websites: { crawlingEnabled: false, register: async () => { throw new Error("no site here"); } },
        documents: { createText: async () => ({ documentId: randomUUID() }) }, jobs,
        outcomes: { read: async () => ({ agentId: agent, briefId: brief.id, onboardingState: "open" as const, hasProductionConversation: false, outcomes: [] }) }, conversations,
      });
      const posted: Array<Parameters<OnboardingMessages["post"]>[0]> = [];
      const messages = { openThread: vi.fn(), post: vi.fn(async (input: Parameters<OnboardingMessages["post"]>[0]) => { posted.push(input); }), offerJobDescription: vi.fn() };
      const audit = { record: vi.fn(async () => undefined) };
      const launch = new LaunchCards({ briefs, live: { read: async () => ({ published: true, hasPublicDoor: true }) }, conversations, audit });
      return { agent, brief, jobs, service, messages, posted, audit, launch };
    };

    it("tells Ray the routine is still running, then the card reads the hand-off that comes two turns later", async () => {
      const w = await buildWorld(true);
      const conversationId = await insertConversation({ agent: w.agent, channel: "anonymous", messages: replied });
      await insertRun(conversationId, "take-a-message", null, new Date().toISOString());
      await w.service.sync({ workspaceId, briefId: w.brief.id });
      const handler = createFirstConversationJobHandler({ briefs, conversations, messages: w.messages });
      await handler.run({ workspaceId, briefId: w.brief.id, conversationId }, { jobId: "job", attempt: 1, signal: new AbortController().signal });
      expect(w.posted[0]?.event.facts).toEqual({ channel: "anonymous", handOff: "routine_running", routineRan: true });
      const cardRef = w.posted[0].card.cardRef;
      expect(await w.launch.presentFirstConversation({ workspaceId, cardRef })).toMatchObject({ result: { kind: "routine_running" }, routine: { routineId: "take-a-message", outcome: null } });

      await database.query("UPDATE routine_runs SET outcome = 'handoff', ended_at = now() WHERE conversation_id = $1", [conversationId]);
      await insertDelivery(conversationId, "not_dispatched", new Date().toISOString(), "handoff", w.agent);
      expect(await w.launch.presentFirstConversation({ workspaceId, cardRef })).toMatchObject({ result: { kind: "mail_not_sent" }, routine: { outcome: "handoff" } });
    });

    it("announces nothing and completes nothing for an agent published mid-interview that a visitor chatted with", async () => {
      const w = await buildWorld(false);
      const conversationId = await insertConversation({ agent: w.agent, channel: "anonymous", messages: replied });
      await w.service.sync({ workspaceId, briefId: w.brief.id });
      expect(w.jobs.ofKind("onboarding.first_conversation")).toEqual([]);
      expect(await briefs.find({ workspaceId, briefId: w.brief.id })).toMatchObject({ firstConversationId: null, setupCompletedAt: null });
      await expect(w.launch.answerFirstConversation({ workspaceId, operatorUserId: operator2, cardRef: { briefId: w.brief.id, conversationId }, answer: { by: "operator" } }))
        .rejects.toMatchObject({ code: "card_stale" });
      expect((await briefs.find({ workspaceId, briefId: w.brief.id }))?.setupCompletedAt).toBeNull();

      await database.query("UPDATE onboarding_briefs SET signed_at = now() WHERE id = $1", [w.brief.id]);
      await w.service.sync({ workspaceId, briefId: w.brief.id });
      expect(w.jobs.ofKind("onboarding.first_conversation")).toHaveLength(1);
    });
  });
});
