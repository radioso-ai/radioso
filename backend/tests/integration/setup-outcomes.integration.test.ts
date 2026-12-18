import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AgentRepository } from "../../src/db/repositories/agentRepository.js";
import { SetupOutcomeFactsRepository } from "../../src/db/repositories/setupOutcomeFactsRepository.js";
import { buildHandOffDestinationPort } from "../../src/app/composition/setupOutcomes.js";
import { SetupOutcomesService, type SetupOutcome } from "../../src/modules/onboarding/public.js";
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
  let hasDestination = false;
  const service = new SetupOutcomesService({
    facts,
    handOff: { hasDestination: async (input) => { void input; return hasDestination; } },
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
      hasDestination = true;
      expect(outcome(await read(), "hand_off_tested")).toMatchObject({ state: "in_progress", detail: { kind: "destination_only" } });

      const visitor = await insertConversation({ channel: "anonymous", messages: [{ role: "user" }] });
      await insertDelivery(visitor, "not_dispatched");
      expect(outcome(await read(), "hand_off_tested").detail).toEqual({ kind: "mail_not_sent" });

      await new Promise((resolve) => setTimeout(resolve, 5));
      await insertDelivery(visitor, "sent", "contact_request");
      expect(outcome(await read(), "hand_off_tested").detail).toEqual({ kind: "notice_sent" });

      await new Promise((resolve) => setTimeout(resolve, 5));
      await insertDelivery(visitor, "skipped_suppressed");
      expect(outcome(await read(), "hand_off_tested").detail).toEqual({ kind: "notice_refused" });
    });

    it("reads the notice's mail, not its webhook row", async () => {
      await database.query("DELETE FROM notification_deliveries WHERE workspace_id = $1", [workspaceId]);
      const visitor = await insertConversation({ channel: "anonymous", messages: [{ role: "user" }] });
      await insertDelivery(visitor, "not_dispatched");
      await new Promise((resolve) => setTimeout(resolve, 5));
      await database.query(
        "INSERT INTO notification_deliveries (workspace_id, agent_id, conversation_id, request_id, kind, channel, webhook_host, outcome) VALUES ($1,$2,$3,$4,'handoff','webhook','hooks.example','sent')",
        [workspaceId, agentId, visitor, randomUUID()],
      );
      expect(outcome(await read(), "hand_off_tested").detail).toEqual({ kind: "mail_not_sent" });
    });

    it("ignores a delivery of an operator test conversation and one of another agent", async () => {
      const probe = await insertConversation({ channel: "operator_copilot_probe", purpose: "operator_test" });
      await database.query("DELETE FROM notification_deliveries WHERE workspace_id = $1", [workspaceId]);
      await insertDelivery(probe, "sent");
      const visitor = await insertConversation({ agent: otherAgentId, channel: "anonymous" });
      await insertDelivery(visitor, "sent", "handoff", otherAgentId);
      expect(outcome(await read(), "hand_off_tested").detail).toEqual({ kind: "destination_only" });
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

    it("answers the hand-off destination through the contact-delivery resolver", async () => {
      const port = buildHandOffDestinationPort({
        resolveForAgent: async () => ({ emails: ["owner@stillwater.example"], webhook: null, via: "workspace_owner", recipientsFromWorkspaceOwner: true, agentId }),
      });
      expect(await port.hasDestination({ workspaceId, agentId })).toBe(true);
      const nobody = buildHandOffDestinationPort({
        resolveForAgent: async () => ({ emails: [], webhook: null, via: "none", recipientsFromWorkspaceOwner: false, agentId }),
      });
      expect(await nobody.hasDestination({ workspaceId, agentId })).toBe(false);
    });
  });

  describe("production conversations and bounded reads (unrun locally: needs the integration database)", () => {
    const busyWorkspaceId = randomUUID();
    const busyAgentId = randomUUID();
    const busyFacts = () => facts.read(busyWorkspaceId);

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
      expect((await busyFacts()).latestHandOffDelivery).toBe("not_dispatched");
    });
  });
});
