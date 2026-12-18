import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FirstConversationRepository } from "../../src/db/repositories/firstConversationRepository.js";
import { OnboardingBriefRepository } from "../../src/db/repositories/onboardingBriefRepository.js";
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
  const insertDelivery = (conversationId: string, outcome: string, createdAt: string, kind = "handoff") => database.query(
    "INSERT INTO notification_deliveries (workspace_id, agent_id, conversation_id, request_id, kind, recipient_email, outcome, created_at) VALUES ($1,$2,$3,$4,$5,'owner@stillwater.example',$6,$7::timestamptz)",
    [workspaceId, agentId, conversationId, randomUUID(), kind, outcome, createdAt],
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
      expect(plan).toMatch(/idx_conversations_workspace_(agent_updated_id|created_at)/u);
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
      });
    });

    it("reports a conversation with no routine and no delivery as exactly that", async () => {
      const conversationId = await insertConversation({ channel: "website_embed", messages: replied });
      expect(await conversations.facts({ workspaceId, agentId, conversationId })).toMatchObject({
        channel: "website_embed", routine: null, routineHandedOff: false, latestDelivery: null,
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
});
