import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AgentRepository } from "../../src/db/repositories/agentRepository.js";
import { SetupOutcomeFactsRepository } from "../../src/db/repositories/setupOutcomeFactsRepository.js";
import { buildContactDeliveryResolver } from "../../src/app/composition/contactDelivery.js";
import { buildHandOffDestinationPort } from "../../src/app/composition/setupOutcomes.js";
import { AgentSkillRepository } from "../../src/modules/agentSkills/repository.js";
import { SetupOutcomesService, type HandOffDestination, type SetupOutcome } from "../../src/modules/onboarding/public.js";
import { Database } from "../../src/shared/infra/database.js";
import { resolveIntegrationDatabase } from "./support/integrationDatabase.js";

const { describeIntegration, integrationDatabaseUrl } = await resolveIntegrationDatabase();

describeIntegration("setup outcomes (Postgres)", () => {
  const database = new Database(integrationDatabaseUrl);
  const accountId = randomUUID();
  const workspaceId = randomUUID();
  const otherWorkspaceId = randomUUID();
  const agentId = randomUUID();
  const otherAgentId = randomUUID();
  const operatorId = randomUUID();
  const facts = new SetupOutcomeFactsRepository(database.kysely, new AgentRepository(database.kysely));
  const OWNER = "owner@stillwater.example";
  const nobody: HandOffDestination = { emails: [], emailsFromOwner: false, webhookHost: null, changedAt: null, via: "none" };
  let destination: HandOffDestination = nobody;
  const service = new SetupOutcomesService({
    facts,
    handOff: { describe: async (input) => { void input; return destination; } },
  });

  const read = async (dismissed = false) => service.read({ workspaceId, dismissed });
  const outcome = (snapshot: Awaited<ReturnType<typeof read>>, id: SetupOutcome["id"]) => snapshot.outcomes.find((entry) => entry.id === id)!;

  const insertAgent = async (workspace: string, id: string, options: { enabledSurface?: "anonymousChat" | "websiteEmbed" | null } = {}) => {
    const outputModes = options.enabledSurface ? { [options.enabledSurface]: { enabled: true } } : {};
    await database.query("INSERT INTO agents (id, workspace_id, name, output_modes) VALUES ($1,$2,$3,$4::jsonb)", [id, workspace, "Mira", JSON.stringify(outputModes)]);
  };
  const publish = async (workspace: string, id: string) => {
    const revisionId = randomUUID();
    await database.query(
      "INSERT INTO agent_revisions (id, agent_id, workspace_id, snapshot, source_draft_generation, published_at, published_version) VALUES ($1,$2,$3,'{}'::jsonb,1,now(),1)",
      [revisionId, id, workspace],
    );
    await database.query("UPDATE agents SET published_revision_id = $1 WHERE id = $2", [revisionId, id]);
  };
  const insertConversation = async (input: { agent?: string; channel: string | null; purpose?: string; messages?: Array<{ role: string; source?: string | null }> }) => {
    const id = randomUUID();
    await database.query(
      "INSERT INTO conversations (id, workspace_id, agent_id, source_channel, purpose) VALUES ($1,$2,$3,$4,$5)",
      [id, workspaceId, input.agent ?? agentId, input.channel, input.purpose ?? "production"],
    );
    for (const message of input.messages ?? []) {
      await database.query(
        "INSERT INTO messages (id, conversation_id, role, content, workspace_id, source) VALUES ($1,$2,$3,'text',$4,$5)",
        [randomUUID(), id, message.role, workspaceId, message.source ?? null],
      );
    }
    return id;
  };
  const insertDelivery = async (conversationId: string, outcomeName: string, kind = "handoff", agent = agentId) => database.query(
    "INSERT INTO notification_deliveries (workspace_id, agent_id, conversation_id, request_id, kind, recipient_email, outcome) VALUES ($1,$2,$3,$4,$5,'owner@stillwater.example',$6)",
    [workspaceId, agent, conversationId, randomUUID(), kind, outcomeName],
  );

  beforeAll(async () => {
    await database.query("INSERT INTO accounts (id, name, email, password_hash) VALUES ($1,$2,$3,$4)", [accountId, "Stillwater Retreat", `outcomes-${accountId}@example.com`, "hash"]);
    for (const id of [workspaceId, otherWorkspaceId]) {
      await database.query("INSERT INTO workspaces (id, account_id, name, public_route_key) VALUES ($1,$2,$3,$4)", [id, accountId, `Outcomes ${id}`, `outcomes-${id}`]);
      await database.query("INSERT INTO workspace_setup_state (workspace_id) VALUES ($1)", [id]);
    }
  });

  afterAll(async () => {
    await database.query("DELETE FROM accounts WHERE id = $1", [accountId]).catch(() => undefined);
    await database.close().catch(() => undefined);
  });

  it("answers all five outcomes todo and no agent for a workspace without one", async () => {
    const snapshot = await read();
    expect(snapshot.agentId).toBeNull();
    expect(snapshot.outcomes.map((entry) => entry.state)).toEqual(["todo", "todo", "todo", "todo", "todo"]);
  });

  describe("with a default agent", () => {
    beforeAll(async () => {
      await insertAgent(workspaceId, agentId, { enabledSurface: "anonymousChat" });
      await insertAgent(workspaceId, otherAgentId, { enabledSurface: "anonymousChat" });
      await database.query("UPDATE workspaces SET default_agent_id = $1 WHERE id = $2", [agentId, workspaceId]);
    });

    it("describes the default agent, eligible for onboarding", async () => {
      const snapshot = await read();
      expect(snapshot).toMatchObject({ agentId, briefId: null, onboardingState: "eligible" });
    });

    it("does not count a Ray probe turn, Test Chat, or an API channel as a first conversation", async () => {
      const replied = [{ role: "user" }, { role: "assistant" }];
      await insertConversation({ channel: "operator_copilot_probe", messages: replied });
      await insertConversation({ channel: "workbench_replay", purpose: "operator_test", messages: replied });
      await insertConversation({ channel: "authenticated_chat", messages: replied });
      await insertConversation({ channel: "agent_api", messages: replied });
      await insertConversation({ channel: "mcp", messages: replied });
      await insertConversation({ channel: null, messages: replied });
      expect(outcome(await read(), "first_conversation").state).toBe("todo");
    });

    it("does not count a conversation on the link whose only assistant message is a teammate's takeover reply, nor one nobody answered", async () => {
      await insertConversation({ channel: "anonymous", messages: [{ role: "user" }, { role: "assistant", source: "human_agent" }] });
      await insertConversation({ channel: "website_embed", messages: [{ role: "user" }, { role: "assistant", source: "human_agent_on_behalf_of_ai_agent" }] });
      await insertConversation({ channel: "anonymous", messages: [{ role: "user" }] });
      expect(outcome(await read(), "first_conversation").state).toBe("todo");
    });

    it("does not count a conversation with another agent of the workspace", async () => {
      await insertConversation({ agent: otherAgentId, channel: "anonymous", messages: [{ role: "user" }, { role: "assistant" }] });
      expect(outcome(await read(), "first_conversation").state).toBe("todo");
    });

    it("counts a visitor conversation on the website embed that the agent answered", async () => {
      await insertConversation({ channel: "website_embed", messages: [{ role: "user" }, { role: "assistant", source: "ai_agent" }] });
      expect(outcome(await read(), "first_conversation")).toMatchObject({ state: "done", detail: { kind: "unconfirmed" } });
      expect((await read()).onboardingState).toBe("ineligible");
    });

    it("counts a visitor conversation on the hosted link too", async () => {
      await database.query("DELETE FROM conversations WHERE workspace_id = $1 AND source_channel = 'website_embed'", [workspaceId]);
      expect(outcome(await read(), "first_conversation").state).toBe("todo");
      await insertConversation({ channel: "anonymous", messages: [{ role: "user" }, { role: "assistant" }] });
      expect(outcome(await read(), "first_conversation").state).toBe("done");
    });

    it("is not live until the agent is published, then done with its public door open", async () => {
      expect(outcome(await read(), "live").state).toBe("todo");
      await publish(workspaceId, agentId);
      expect(outcome(await read(), "live")).toEqual({ id: "live", state: "done", detail: null });
    });

    it("reports a published agent with neither the link nor the embed on as live with no public door", async () => {
      await database.query("UPDATE agents SET output_modes = '{}'::jsonb WHERE id = $1", [agentId]);
      expect(outcome(await read(), "live")).toEqual({ id: "live", state: "done", detail: { kind: "no_public_door" } });
      await database.query("UPDATE agents SET output_modes = $2::jsonb WHERE id = $1", [agentId, JSON.stringify({ anonymousChat: { enabled: true } })]);
    });

    it("reports the hand-off from the resolver and the latest production delivery", async () => {
      expect(outcome(await read(), "hand_off_tested")).toMatchObject({ state: "todo", detail: { kind: "no_hand_off" } });
      destination = { emails: [OWNER], emailsFromOwner: true, webhookHost: null, changedAt: null, via: "workspace_owner" };
      expect(outcome(await read(), "hand_off_tested")).toMatchObject({ state: "in_progress", detail: { kind: "destination_only" } });

      const visitor = await insertConversation({ channel: "anonymous", messages: [{ role: "user" }] });
      await insertDelivery(visitor, "not_dispatched");
      expect(outcome(await read(), "hand_off_tested").detail).toEqual({ kind: "mail_not_sent" });

      await new Promise((resolve) => setTimeout(resolve, 5));
      await insertDelivery(visitor, "sent", "contact_request");
      expect(outcome(await read(), "hand_off_tested").detail).toEqual({ kind: "notice_sent" });

      await new Promise((resolve) => setTimeout(resolve, 5));
      await insertDelivery(visitor, "skipped_suppressed");
      expect(outcome(await read(), "hand_off_tested").detail).toEqual({ kind: "notice_refused", reason: "skipped_suppressed" });
    });

    it("reads the latest notice across both channels, a webhook post being a notice too", async () => {
      await database.query("DELETE FROM notification_deliveries WHERE workspace_id = $1", [workspaceId]);
      const visitor = await insertConversation({ channel: "anonymous", messages: [{ role: "user" }] });
      destination = { emails: [OWNER], emailsFromOwner: false, webhookHost: "hooks.stillwater.example", changedAt: null, via: "agent_setting" };
      await insertDelivery(visitor, "not_dispatched");
      await new Promise((resolve) => setTimeout(resolve, 5));
      await database.query(
        "INSERT INTO notification_deliveries (workspace_id, agent_id, conversation_id, request_id, kind, channel, webhook_host, outcome) VALUES ($1,$2,$3,$4,'handoff','webhook','hooks.stillwater.example','failed')",
        [workspaceId, agentId, visitor, randomUUID()],
      );
      expect(outcome(await read(), "hand_off_tested").detail).toEqual({ kind: "notice_refused", reason: "failed" });
    });

    describe("proof", () => {
      const insertTest = async (input: { email?: string; webhookHost?: string; outcome?: string; receivedAt?: Date | null; createdAt?: Date; agent?: string; requestId?: string }) => database.query(
        "INSERT INTO notification_deliveries (workspace_id, agent_id, conversation_id, request_id, kind, channel, recipient_email, webhook_host, outcome, received_at, created_at) VALUES ($1,$2,NULL,$3,'test',$4,$5,$6,$7,$8,$9)",
        [workspaceId, input.agent ?? agentId, input.requestId ?? randomUUID(), input.webhookHost ? "webhook" : "email", input.email ?? null, input.webhookHost ?? null, input.outcome ?? "sent", input.receivedAt ?? null, input.createdAt ?? new Date()],
      );
      const clear = () => database.query("DELETE FROM notification_deliveries WHERE workspace_id = $1", [workspaceId]);

      const scopeOf = (overrides: Partial<HandOffDestination>): HandOffDestination => ({ emails: [], emailsFromOwner: false, webhookHost: null, changedAt: null, via: "contact_human", ...overrides });
      const proofFor = (dest: HandOffDestination) => facts.read(workspaceId, async () => dest).then((read) => read.handOff);

      it("reads a test copy that was received, with no conversation and without the production join", async () => {
        await clear();
        await insertTest({ email: "jo@stillwater.example", receivedAt: new Date() });
        await insertTest({ email: "unopened@stillwater.example" });
        await insertTest({ email: "other-agent@stillwater.example", receivedAt: new Date(), agent: otherAgentId });
        destination = scopeOf({ emails: ["jo@stillwater.example"] });
        expect((await proofFor(destination)).receivedEmails).toEqual(["jo@stillwater.example"]);
        expect(outcome(await read(), "hand_off_tested")).toEqual({ id: "hand_off_tested", state: "done", detail: { kind: "received" } });
      });

      it("drops the proof once the address is no longer in the destination, and keeps it while it is", async () => {
        destination = scopeOf({ emails: [OWNER] });
        expect(outcome(await read(), "hand_off_tested").state).toBe("in_progress");
        destination = scopeOf({ emails: ["jo@stillwater.example", OWNER] });
        expect(outcome(await read(), "hand_off_tested").detail).toEqual({ kind: "received" });
      });

      it("reads the latest test notice as the notice, and an unopened copy as sent", async () => {
        await clear();
        destination = scopeOf({ emails: [OWNER, "wait@stillwater.example"] });
        await insertTest({ email: OWNER, outcome: "sent" });
        expect(outcome(await read(), "hand_off_tested").detail).toEqual({ kind: "notice_sent" });
        await insertTest({ email: "wait@stillwater.example", outcome: "skipped_unconfirmed", createdAt: new Date(Date.now() + 50) });
        expect(outcome(await read(), "hand_off_tested").detail).toEqual({ kind: "notice_refused", reason: "skipped_unconfirmed" });
      });

      it("reads a notice sent to an address or host that is no longer the destination as no notice at all", async () => {
        await clear();
        await insertTest({ email: OWNER, outcome: "sent" });
        await insertTest({ webhookHost: "old.stillwater.example", outcome: "sent" });
        destination = scopeOf({ emails: ["duty@stillwater.example"] });
        expect(outcome(await read(), "hand_off_tested").detail).toEqual({ kind: "destination_only", to: "recipients" });
        destination = scopeOf({ webhookHost: "hooks.stillwater.example", changedAt: new Date(Date.now() - 60_000) });
        expect(outcome(await read(), "hand_off_tested").detail).toEqual({ kind: "destination_only", to: "webhook" });
        destination = scopeOf({ emails: [OWNER] });
        expect(outcome(await read(), "hand_off_tested").detail).toEqual({ kind: "notice_sent" });
      });

      it("reads a notice sent before the destination last changed as no notice, even to a host that is the destination again", async () => {
        await clear();
        const changedAt = new Date(Date.now() - 60_000);
        // localhost, then 127.0.0.1, then localhost again: the skill was edited twice since this notice.
        await insertTest({ webhookHost: "hooks.stillwater.example", outcome: "sent", createdAt: new Date(changedAt.getTime() - 3_600_000) });
        destination = scopeOf({ webhookHost: "hooks.stillwater.example", changedAt });
        expect(outcome(await read(), "hand_off_tested").detail).toEqual({ kind: "destination_only", to: "webhook" });
        await insertTest({ webhookHost: "hooks.stillwater.example", outcome: "failed", createdAt: new Date() });
        expect(outcome(await read(), "hand_off_tested").detail).toEqual({ kind: "notice_refused", reason: "failed" });
        // Mail has no change time to compare when no skill resolves it: a notice to a current address counts.
        await insertTest({ email: OWNER, outcome: "sent", createdAt: new Date(changedAt.getTime() - 3_600_000) });
        destination = scopeOf({ emails: [OWNER], emailsFromOwner: true, via: "workspace_owner", changedAt: null });
        expect(outcome(await read(), "hand_off_tested").detail).toEqual({ kind: "notice_sent" });
      });

      it("reads a webhook the receiver answered only for the current host and after the change, whatever old-host traffic follows", async () => {
        await clear();
        const changedAt = new Date(Date.now() - 60_000);
        destination = scopeOf({ webhookHost: "hooks.stillwater.example", changedAt });
        await insertTest({ webhookHost: "hooks.stillwater.example", createdAt: new Date(changedAt.getTime() - 1000) });
        expect(outcome(await read(), "hand_off_tested").state).toBe("in_progress");
        await insertTest({ webhookHost: "hooks.stillwater.example", createdAt: new Date(Date.now() - 5000) });
        // Twelve newer deliveries to an old host must not push the current host's proof out of the read.
        for (let index = 0; index < 12; index += 1) await insertTest({ webhookHost: "old.stillwater.example", createdAt: new Date(Date.now() - index * 10) });
        expect((await proofFor(destination)).webhookDelivered.map((entry) => entry.host)).toEqual(["hooks.stillwater.example"]);
        expect(outcome(await read(), "hand_off_tested")).toEqual({ id: "hand_off_tested", state: "done", detail: { kind: "webhook_delivered" } });
      });

      it("counts a production webhook through its production conversation, and not one of an operator test conversation", async () => {
        await clear();
        destination = scopeOf({ webhookHost: "hooks.stillwater.example", via: "agent_setting" });
        const probe = await insertConversation({ channel: "operator_copilot_probe", purpose: "operator_test" });
        const insertWebhook = (conversationId: string) => database.query(
          "INSERT INTO notification_deliveries (workspace_id, agent_id, conversation_id, request_id, kind, channel, webhook_host, outcome) VALUES ($1,$2,$3,$4,'handoff','webhook','hooks.stillwater.example','sent')",
          [workspaceId, agentId, conversationId, randomUUID()],
        );
        await insertWebhook(probe);
        expect(outcome(await read(), "hand_off_tested").state).toBe("in_progress");
        await insertWebhook(await insertConversation({ channel: "anonymous", messages: [{ role: "user" }] }));
        expect(outcome(await read(), "hand_off_tested").detail).toEqual({ kind: "webhook_delivered" });
      });

      it("bounds a production webhook by the release its conversation is pinned to", async () => {
        await clear();
        const changedAt = new Date(Date.now() - 60_000);
        destination = scopeOf({ webhookHost: "hooks.stillwater.example", changedAt });
        const release = async (publishedAt: Date) => {
          const id = randomUUID();
          await database.query(
            "INSERT INTO agent_revisions (id, agent_id, workspace_id, snapshot, source_draft_generation, published_at, published_version) VALUES ($1,$2,$3,'{}'::jsonb,1,$4,(SELECT coalesce(max(published_version), 0) + 1 FROM agent_revisions WHERE agent_id = $2))",
            [id, agentId, workspaceId, publishedAt],
          );
          return id;
        };
        const pinned = async (revisionId: string) => {
          const conversationId = await insertConversation({ channel: "anonymous", messages: [{ role: "user" }] });
          await database.query("UPDATE conversations SET agent_revision_id = $1 WHERE id = $2", [revisionId, conversationId]);
          await database.query(
            "INSERT INTO notification_deliveries (workspace_id, agent_id, conversation_id, request_id, kind, channel, webhook_host, outcome) VALUES ($1,$2,$3,$4,'handoff','webhook','hooks.stillwater.example','sent')",
            [workspaceId, agentId, conversationId, randomUUID()],
          );
        };
        // Delivered now, but through a release published before the destination changed.
        await pinned(await release(new Date(changedAt.getTime() - 3_600_000)));
        expect(outcome(await read(), "hand_off_tested").state).toBe("in_progress");
        await pinned(await release(new Date(changedAt.getTime() + 1000)));
        expect(outcome(await read(), "hand_off_tested").detail).toEqual({ kind: "webhook_delivered" });
      });

      it("bounds each read, whatever the log holds", async () => {
        await clear();
        const emails = Array.from({ length: 30 }, (_, index) => `copy${index}@stillwater.example`);
        for (const [index, email] of emails.entries()) await insertTest({ email, receivedAt: new Date(), createdAt: new Date(Date.now() - index * 1000) });
        const proof = await proofFor(scopeOf({ emails }));
        expect(proof.receivedEmails).toHaveLength(25);
        expect(proof.receivedEmails[0]).toBe("copy0@stillwater.example");
      });

      it("plans every read through notification_deliveries_agent_idx, never a sequential scan of the table", async () => {
        const queries = facts.handOffQueries({ workspaceId, agentId, destination: scopeOf({ emails: [OWNER], emailsFromOwner: false, webhookHost: "hooks.stillwater.example", changedAt: new Date() }) });
        for (const [name, query] of Object.entries(queries)) {
          expect(query, name).not.toBeNull();
          const compiled = query!.compile();
          const plan = await database.withTransaction(async (client) => {
            await client.query("SET LOCAL enable_seqscan = off");
            const result = await client.query<{ "QUERY PLAN": string }>(`EXPLAIN ${compiled.sql}`, [...compiled.parameters]);
            return result.rows.map((row) => row["QUERY PLAN"]).join("\n");
          });
          expect(plan, name).toContain("notification_deliveries_agent_idx");
          expect(plan, name).not.toMatch(/Seq Scan on notification_deliveries/u);
        }
      });
    });

    it("ignores a delivery of an operator test conversation and one of another agent", async () => {
      destination = { emails: [OWNER], emailsFromOwner: true, webhookHost: null, changedAt: null, via: "workspace_owner" };
      const probe = await insertConversation({ channel: "operator_copilot_probe", purpose: "operator_test" });
      await database.query("DELETE FROM notification_deliveries WHERE workspace_id = $1", [workspaceId]);
      await insertDelivery(probe, "sent");
      const visitor = await insertConversation({ agent: otherAgentId, channel: "anonymous" });
      await insertDelivery(visitor, "sent", "handoff", otherAgentId);
      expect(outcome(await read(), "hand_off_tested").detail).toEqual({ kind: "destination_only", to: "owner" });
    });

    it("reads documents of its own workspace: a ready one is done, a unfinished one is in progress", async () => {
      expect(outcome(await read(), "material_read").state).toBe("todo");
      const document = (status: string, workspace = workspaceId) => database.query(
        "INSERT INTO documents (id, title, source_content, markdown_content, status, workspace_id) VALUES ($1,'Doc','body','body',$2,$3)",
        [randomUUID(), status, workspace],
      );
      await document("ready", otherWorkspaceId);
      expect(outcome(await read(), "material_read").state).toBe("todo");
      await document("failed");
      expect(outcome(await read(), "material_read")).toMatchObject({ state: "in_progress", detail: { kind: "nothing_readable" } });
      await document("ready");
      expect(outcome(await read(), "material_read").state).toBe("done");
      await document("processing");
      expect(outcome(await read(), "material_read")).toMatchObject({ state: "in_progress", detail: { kind: "processing_file" } });
    });

    it("follows an open brief: its agent, signature, who the first conversation was, and onboarding state", async () => {
      const briefId = randomUUID();
      await database.query(
        "INSERT INTO onboarding_briefs (id, workspace_id, agent_id, operator_user_id) VALUES ($1,$2,$3,$4)",
        [briefId, workspaceId, otherAgentId, operatorId],
      );
      let snapshot = await read();
      expect(snapshot).toMatchObject({ agentId: otherAgentId, briefId, onboardingState: "open" });
      expect(outcome(snapshot, "job_description_signed").state).toBe("todo");
      // The brief's agent has no visitor conversation of its own that counts yet, and is a draft.
      expect(outcome(snapshot, "live").state).toBe("todo");

      await database.query("INSERT INTO onboarding_brief_slots (brief_id, slot_key, value, origin, status) VALUES ($1,'business_name','{\"text\":\"Stillwater Retreat\"}'::jsonb,'source','settled')", [briefId]);
      expect(outcome(await read(), "job_description_signed")).toMatchObject({ state: "in_progress", detail: { kind: "drafting" } });

      await database.query("UPDATE onboarding_briefs SET signed_at = now() WHERE id = $1", [briefId]);
      expect(outcome(await read(), "job_description_signed").state).toBe("done");

      await database.query("UPDATE onboarding_briefs SET setup_completed_at = now(), first_conversation_by = 'operator' WHERE id = $1", [briefId]);
      snapshot = await read();
      // A completed brief is no longer open, so setup falls back to the default agent, whose brief is none.
      expect(snapshot).toMatchObject({ agentId, briefId: null, onboardingState: "ineligible" });
    });

    it("reads the brief's own sources for the material it has read", async () => {
      const briefId = randomUUID();
      const documentId = randomUUID();
      await database.query("INSERT INTO documents (id, title, source_content, markdown_content, status, workspace_id) VALUES ($1,'Brochure','body','body','ready',$2)", [documentId, workspaceId]);
      await database.query("DELETE FROM onboarding_briefs WHERE workspace_id = $1", [workspaceId]);
      await database.query("INSERT INTO onboarding_briefs (id, workspace_id, agent_id, operator_user_id) VALUES ($1,$2,$3,$4)", [briefId, workspaceId, otherAgentId, operatorId]);
      await database.query("INSERT INTO onboarding_brief_sources (id, brief_id, kind, document_id) VALUES ($1,$2,'file',$3)", [randomUUID(), briefId, documentId]);
      const snapshot = await read();
      expect(outcome(snapshot, "material_read").state).toBe("done");
      await database.query("UPDATE documents SET status = 'failed' WHERE id = $1", [documentId]);
      expect(outcome(await read(), "material_read")).toMatchObject({ state: "in_progress", detail: { kind: "nothing_readable" } });
    });

    it("reads a brief's site from its crawl start: waiting, given up, refused by the plan, or cut short by it", async () => {
      const briefId = randomUUID();
      const documentSourceId = randomUUID();
      const siteId = randomUUID();
      await database.query("DELETE FROM onboarding_briefs WHERE workspace_id = $1", [workspaceId]);
      await database.query("DELETE FROM documents WHERE workspace_id = $1", [workspaceId]);
      await database.query("INSERT INTO onboarding_briefs (id, workspace_id, agent_id, operator_user_id) VALUES ($1,$2,$3,$4)", [briefId, workspaceId, otherAgentId, operatorId]);
      await database.query("INSERT INTO document_sources (id, workspace_id, kind, name, config) VALUES ($1,$2,'website','Stillwater',$3::jsonb)", [documentSourceId, workspaceId, JSON.stringify({ url: "https://stillwater.example" })]);
      await database.query("INSERT INTO onboarding_brief_sources (id, brief_id, kind, document_source_id) VALUES ($1,$2,'website',$3)", [siteId, briefId, documentSourceId]);
      const observe = (observed: Record<string, unknown>) => database.query("UPDATE onboarding_briefs SET observed = $2::jsonb WHERE id = $1", [briefId, JSON.stringify(observed)]);

      expect(outcome(await read(), "material_read")).toEqual({ id: "material_read", state: "in_progress", detail: { kind: "reading", pagesReady: 0, pagesKnown: 0 } });
      await observe({ crawlStartFailedSourceIds: [siteId] });
      expect(outcome(await read(), "material_read")).toEqual({ id: "material_read", state: "in_progress", detail: { kind: "crawl_failed" } });
      await observe({ crawlRefusedSourceIds: [siteId] });
      expect(outcome(await read(), "material_read")).toEqual({ id: "material_read", state: "in_progress", detail: { kind: "limited_by_plan" } });

      const crawlJobId = randomUUID();
      await observe({});
      await database.query(
        "INSERT INTO website_crawl_jobs (id, workspace_id, source_id, requested_url, crawl_limit, status, result_json) VALUES ($1,$2,$3,'https://stillwater.example',50,'completed',$4::jsonb)",
        [crawlJobId, workspaceId, documentSourceId, JSON.stringify({ limitedByPlan: true })],
      );
      await database.query("UPDATE onboarding_brief_sources SET crawl_job_id = $1 WHERE id = $2", [crawlJobId, siteId]);
      expect(outcome(await read(), "material_read")).toEqual({ id: "material_read", state: "in_progress", detail: { kind: "limited_by_plan" } });
    });

    it("describes a webhook-only skill through the real resolver as the owner's mail plus the webhook, not as set recipients", async () => {
      await database.query("DELETE FROM notification_deliveries WHERE workspace_id = $1", [workspaceId]);
      const userId = randomUUID();
      await database.query("INSERT INTO users (id, email, password_hash) VALUES ($1,$2,'hash')", [userId, OWNER]);
      await database.query("INSERT INTO account_memberships (id, account_id, user_id, role, status) VALUES ($1,$2,$3,'owner','active')", [randomUUID(), accountId, userId]);
      const skillId = randomUUID();
      await database.query(
        "INSERT INTO agent_skills (id, agent_id, workspace_id, skill_name, kind, config, updated_at) VALUES ($1,$2,$3,'contact_human','notify',$4::jsonb,'2026-12-11T10:00:00Z')",
        [skillId, agentId, workspaceId, JSON.stringify({ delivery: { recipientEmails: [], webhook: { url: "https://hooks.stillwater.example/in/secret" } } })],
      );
      try {
        const port = buildHandOffDestinationPort({ resolver: buildContactDeliveryResolver(database), skills: new AgentSkillRepository(database.kysely) });
        const described = await port.describe({ workspaceId, agentId });
        expect(described).toEqual({
          emails: [OWNER], emailsFromOwner: true, webhookHost: "hooks.stillwater.example", changedAt: new Date("2026-12-11T10:00:00Z"), via: "contact_human",
        });
        // The plan then says the owner and the webhook, never "the recipients you set".
        destination = described;
        expect(outcome(await read(), "hand_off_tested").detail).toEqual({ kind: "destination_only", to: "owner_and_webhook" });
      } finally {
        await database.query("DELETE FROM agent_skills WHERE id = $1", [skillId]);
        await database.query("DELETE FROM account_memberships WHERE user_id = $1", [userId]);
        await database.query("DELETE FROM users WHERE id = $1", [userId]);
      }
    });

    it("describes the hand-off destination through the contact-delivery resolver, with its webhook's host and its skill's change time", async () => {
      const skills = new AgentSkillRepository(database.kysely);
      const owner = buildHandOffDestinationPort({
        resolver: { resolveForAgent: async () => ({ emails: [OWNER], webhook: null, via: "workspace_owner", recipientsFromWorkspaceOwner: true, agentId }) },
        skills,
      });
      expect(await owner.describe({ workspaceId, agentId })).toEqual({ emails: [OWNER], emailsFromOwner: true, webhookHost: null, changedAt: null, via: "workspace_owner" });

      const skillId = randomUUID();
      await database.query("INSERT INTO agent_skills (id, agent_id, workspace_id, skill_name, kind, updated_at) VALUES ($1,$2,$3,'contact_human','notify','2026-12-10T10:00:00Z')", [skillId, agentId, workspaceId]);
      const configured = buildHandOffDestinationPort({
        resolver: { resolveForAgent: async () => ({ emails: [], webhook: { url: "https://Hooks.Stillwater.example/in/secret-path?token=1" }, via: "contact_human", recipientsFromWorkspaceOwner: false, agentId }) },
        skills,
      });
      expect(await configured.describe({ workspaceId, agentId })).toEqual({
        emails: [], emailsFromOwner: false, webhookHost: "hooks.stillwater.example", changedAt: new Date("2026-12-10T10:00:00Z"), via: "contact_human",
      });
      await database.query("DELETE FROM agent_skills WHERE id = $1", [skillId]);

      const nobody = buildHandOffDestinationPort({
        resolver: { resolveForAgent: async () => ({ emails: [], webhook: null, via: "none", recipientsFromWorkspaceOwner: false, agentId }) },
        skills,
      });
      expect(await nobody.describe({ workspaceId, agentId })).toMatchObject({ emails: [], emailsFromOwner: false, webhookHost: null, via: "none" });
    });
  });

  describe("production conversations and bounded reads (unrun locally: needs the integration database)", () => {
    const busyWorkspaceId = randomUUID();
    const busyAgentId = randomUUID();
    const busyFacts = () => facts.read(busyWorkspaceId, async () => ({ emails: [OWNER], emailsFromOwner: true, webhookHost: null, changedAt: null, via: "workspace_owner" }));

    beforeAll(async () => {
      await database.query("INSERT INTO workspaces (id, account_id, name, public_route_key) VALUES ($1,$2,$3,$4)", [busyWorkspaceId, accountId, "Busy", `busy-${busyWorkspaceId}`]);
      await database.query("INSERT INTO workspace_setup_state (workspace_id) VALUES ($1)", [busyWorkspaceId]);
      await database.query("INSERT INTO agents (id, workspace_id, name) VALUES ($1,$2,'Mira')", [busyAgentId, busyWorkspaceId]);
      await database.query("UPDATE workspaces SET default_agent_id = $1 WHERE id = $2", [busyAgentId, busyWorkspaceId]);
    });

    const conversation = (channel: string | null, purpose = "production", agent: string | null = busyAgentId) => database.query(
      "INSERT INTO conversations (id, workspace_id, agent_id, source_channel, purpose) VALUES ($1,$2,$3,$4,$5)",
      [randomUUID(), busyWorkspaceId, agent, channel, purpose],
    );

    it("has no production conversation while only Ray probes, Test Chat and the dashboard chat exist", async () => {
      await conversation("operator_copilot_probe");
      await conversation("workbench_replay", "operator_test");
      await conversation("authenticated_chat");
      expect((await busyFacts()).hasProductionConversation).toBe(false);
    });

    it("counts a production conversation on any other channel or agent, yet not as the first conversation", async () => {
      await conversation("whatsapp", "production", null);
      const read = await busyFacts();
      expect(read.hasProductionConversation).toBe(true);
      expect(read.hasFirstConversation).toBe(false);
    });

    it("reads document status with probes, not rows", async () => {
      const document = (status: string) => database.query(
        "INSERT INTO documents (id, title, source_content, markdown_content, status, workspace_id) VALUES ($1,'Doc','body','body',$2,$3)",
        [randomUUID(), status, busyWorkspaceId],
      );
      expect((await busyFacts()).material).toMatchObject({ hasReadyDocument: false, hasFailedDocument: false, unfinishedDocumentId: null });
      await document("ready");
      await document("failed");
      await document("queued");
      expect((await busyFacts()).material).toMatchObject({ hasReadyDocument: true, hasFailedDocument: true, unfinishedDocumentId: expect.any(String) });
    });

    it("counts a running crawl's pages in SQL from its checkpoint and ignores finished crawls", async () => {
      const urls = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => `https://stillwater.example/${prefix}${index}`);
      const crawl = (status: string, checkpoint: unknown) => database.query(
        "INSERT INTO website_crawl_jobs (id, workspace_id, requested_url, crawl_limit, status, checkpoint_json) VALUES ($1,$2,'https://stillwater.example',50,$3,$4::jsonb)",
        [randomUUID(), busyWorkspaceId, status, JSON.stringify(checkpoint)],
      );
      await crawl("completed", { processedCanonicalUrls: urls("done", 9) });
      expect((await busyFacts()).material.crawl).toBeNull();
      await crawl("processing", { processedCanonicalUrls: urls("p", 2), queuedUrls: urls("q", 38), processingUrls: urls("w", 1), discoveredUrls: urls("d", 20) });
      expect((await busyFacts()).material.crawl).toEqual({ pagesReady: 2, pagesKnown: 41 });
      // A checkpoint with no lists reads as empty rather than failing the read.
      await crawl("queued", {});
      expect((await busyFacts()).material.crawl).toEqual({ pagesReady: 2, pagesKnown: 41 });
    });

    it("breaks a tie between two deliveries that share a timestamp by id", async () => {
      const visitor = await database.query<{ id: string }>("SELECT id FROM conversations WHERE workspace_id = $1 AND agent_id = $2 AND purpose = 'production' ORDER BY id LIMIT 1", [busyWorkspaceId, busyAgentId]);
      const conversationId = visitor[0].id;
      const stamp = new Date();
      for (const outcomeName of ["sent", "not_dispatched"]) {
        await database.query(
          "INSERT INTO notification_deliveries (id, workspace_id, agent_id, conversation_id, request_id, kind, recipient_email, outcome, created_at) VALUES ($1,$2,$3,$4,$5,'handoff','owner@stillwater.example',$6,$7)",
          [outcomeName === "sent" ? "00000000-0000-4000-8000-000000000001" : "00000000-0000-4000-8000-000000000002", busyWorkspaceId, busyAgentId, conversationId, randomUUID(), outcomeName, stamp],
        );
      }
      expect((await busyFacts()).handOff.latestNotice).toEqual({ outcome: "not_dispatched", channel: "email" });
    });
  });
});
