import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, expect, it } from "vitest";

import { ConversationRepository } from "../../src/db/repositories/conversationRepository.js";
import { documentEventEraser } from "../../src/app/composition/workspaceEventLog.js";
import { AgentRepository } from "../../src/db/repositories/agentRepository.js";
import { SetupOutcomeFactsRepository } from "../../src/db/repositories/setupOutcomeFactsRepository.js";
import { SetupOutcomesService } from "../../src/modules/onboarding/public.js";
import { DocumentRepository } from "../../src/db/repositories/documentRepository.js";
import { WorkspaceSetupStateRepository } from "../../src/db/repositories/workspaceSetupStateRepository.js";
import { WorkspaceSummaryService } from "../../src/modules/workspace/services/workspaceSummaryService.js";
import { Database } from "../../src/shared/infra/database.js";
import { resolveIntegrationDatabase } from "./support/integrationDatabase.js";
import { postgresWorkspaceEventRecorder } from "../../src/db/repositories/workspaceEventLogRepository.js";

const { describeIntegration, integrationDatabaseUrl } = await resolveIntegrationDatabase();

describeIntegration("workspace setup signals (Postgres)", () => {
  const database = new Database(integrationDatabaseUrl);
  const service = new WorkspaceSummaryService(
    new DocumentRepository(database.kysely, documentEventEraser),
    new ConversationRepository(database.kysely, postgresWorkspaceEventRecorder),
    new WorkspaceSetupStateRepository(database.kysely),
    {
      websiteCrawlerEnabled: true,
      chatReadiness: { isChatConfigured: async () => true },
      setupOutcomes: new SetupOutcomesService({
        facts: new SetupOutcomeFactsRepository(database.kysely, new AgentRepository(database.kysely)),
        handOff: { describe: async () => ({ emails: [], emailsFromOwner: false, webhookHost: null, changedAt: null, via: "none" }) },
      }),
    },
  );
  const accountId = randomUUID();
  const workspaceId = randomUUID();
  const otherWorkspaceId = randomUUID();

  const insertWorkspace = async (id: string) => {
    await database.query("INSERT INTO workspaces (id, account_id, name, public_route_key) VALUES ($1,$2,$3,$4)", [id, accountId, `Signals ${id}`, `signals-${id}`]);
    await database.query("INSERT INTO workspace_setup_state (workspace_id) VALUES ($1)", [id]);
  };
  const insertDocument = (workspace: string, status: string) => database.query(
    "INSERT INTO documents (id, title, source_content, markdown_content, status, workspace_id) VALUES ($1,$2,$3,$4,$5,$6)",
    [randomUUID(), "Doc", "body", "body", status, workspace],
  );

  beforeAll(async () => {
    await database.query("INSERT INTO accounts (id, name, email, password_hash) VALUES ($1,$2,$3,$4)", [accountId, "Signals Co", `signals-${accountId}@example.com`, "hash"]);
    await insertWorkspace(workspaceId);
    await insertWorkspace(otherWorkspaceId);
  });

  afterAll(async () => {
    await database.query("DELETE FROM accounts WHERE id = $1", [accountId]).catch(() => undefined);
    await database.close().catch(() => undefined);
  });

  it("reports nothing for a workspace nothing has happened in", async () => {
    expect(await service.getSetupSignals(workspaceId)).toMatchObject({ hasReadyDocuments: false, hasCompletedChat: false, setup: { shouldShowFirstRun: true } });
  });

  it("does not count a document that is not ready", async () => {
    await insertDocument(workspaceId, "processing");
    await insertDocument(workspaceId, "failed");
    expect((await service.getSetupSignals(workspaceId)).hasReadyDocuments).toBe(false);
  });

  it("agrees with the summary once a document is ready and a visitor conversation was answered, and reads only its own workspace", async () => {
    await insertDocument(otherWorkspaceId, "ready");
    expect((await service.getSetupSignals(workspaceId)).hasReadyDocuments).toBe(false);

    await insertDocument(workspaceId, "ready");
    const agentId = randomUUID();
    const conversationId = randomUUID();
    await database.query("INSERT INTO agents (id, workspace_id, name) VALUES ($1,$2,'Mira')", [agentId, workspaceId]);
    await database.query("UPDATE workspaces SET default_agent_id = $1 WHERE id = $2", [agentId, workspaceId]);
    // A conversation row alone, or a Ray probe's, does not count.
    await database.query("INSERT INTO conversations (id, workspace_id, agent_id) VALUES ($1,$2,$3)", [randomUUID(), workspaceId, agentId]);
    await database.query("INSERT INTO conversations (id, workspace_id, agent_id, source_channel) VALUES ($1,$2,$3,'operator_copilot_probe')", [randomUUID(), workspaceId, agentId]);
    // Ray's gate is wider than the outcome: any non-test production conversation opens it.
    expect(await service.getSetupSignals(workspaceId)).toMatchObject({ hasCompletedChat: false, hasProductionConversation: true });

    await database.query("INSERT INTO conversations (id, workspace_id, agent_id, source_channel) VALUES ($1,$2,$3,'anonymous')", [conversationId, workspaceId, agentId]);
    await database.query("INSERT INTO messages (id, conversation_id, role, content, workspace_id) VALUES ($1,$2,'assistant','Hello',$3)", [randomUUID(), conversationId, workspaceId]);

    const signals = await service.getSetupSignals(workspaceId);
    const summary = await service.getSummary(workspaceId);
    expect(signals).toEqual({ hasReadyDocuments: true, hasCompletedChat: true, hasProductionConversation: true, setup: summary.setup });
    expect(signals.setup.shouldShowFirstRun).toBe(false);
  });
});
