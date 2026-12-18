import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, expect, it } from "vitest";

import { CopilotRepository } from "../../src/db/repositories/copilotRepository.js";
import { CopilotThreadRepository } from "../../src/db/repositories/copilotThreadRepository.js";
import { firstPartyCopilotProposalTargetTypes } from "../../src/modules/operatorCopilot/proposalContribution.js";
import { Database } from "../../src/shared/infra/database.js";
import { resolveIntegrationDatabase } from "./support/integrationDatabase.js";

const { describeIntegration, integrationDatabaseUrl } = await resolveIntegrationDatabase();

describeIntegration("CopilotThreadRepository (Postgres)", () => {
  const database = new Database(integrationDatabaseUrl);
  const conversations = new CopilotRepository(database.kysely, firstPartyCopilotProposalTargetTypes);
  const threads = new CopilotThreadRepository(database.kysely);
  const accountId = randomUUID();
  const workspaceId = randomUUID();
  const otherWorkspaceId = randomUUID();
  const operatorUserId = randomUUID();

  beforeAll(async () => {
    await database.query(`INSERT INTO accounts (id, name, email, password_hash) VALUES ($1,$2,$3,$4)`, [accountId, "Copilot Threads Co", `copilot-threads-${accountId}@example.com`, "hash"]);
    await database.query(`INSERT INTO workspaces (id, account_id, name, public_route_key) VALUES ($1,$2,$3,$4), ($5,$2,$6,$7)`, [workspaceId, accountId, "Copilot Threads", `route-${workspaceId}`, otherWorkspaceId, "Other Threads", `route-${otherWorkspaceId}`]);
    await database.query(`INSERT INTO users (id, email, password_hash) VALUES ($1,$2,$3)`, [operatorUserId, `copilot-threads-operator-${operatorUserId}@example.com`, "hash"]);
  });

  afterAll(async () => {
    await database.query(`DELETE FROM copilot_conversations WHERE workspace_id = ANY($1::uuid[])`, [[workspaceId, otherWorkspaceId]]).catch(() => undefined);
    await database.query(`DELETE FROM users WHERE id = $1`, [operatorUserId]).catch(() => undefined);
    await database.query(`DELETE FROM workspaces WHERE id = ANY($1::uuid[])`, [[workspaceId, otherWorkspaceId]]).catch(() => undefined);
    await database.query(`DELETE FROM accounts WHERE id = $1`, [accountId]).catch(() => undefined);
    await database.close().catch(() => undefined);
  });

  it("counts the operator messages of the named conversations in the workspace, and nothing else", async () => {
    const first = await conversations.createConversation({ workspaceId, operatorUserId, title: "Onboarding" });
    const second = await conversations.createConversation({ workspaceId, operatorUserId, title: "Onboarding, second agent" });
    const unnamed = await conversations.createConversation({ workspaceId, operatorUserId, title: "Something else" });
    const elsewhere = await conversations.createConversation({ workspaceId: otherWorkspaceId, operatorUserId, title: "Other workspace" });
    await conversations.createMessage({ conversationId: first.id, role: "operator", content: "Parking." });
    await conversations.createMessage({ conversationId: first.id, role: "copilot", content: "Noted.", outcome: "completed" });
    await conversations.createMessage({ conversationId: second.id, role: "operator", content: "Opening hours." });
    await conversations.createMessage({ conversationId: unnamed.id, role: "operator", content: "Not onboarding." });
    await conversations.createMessage({ conversationId: elsewhere.id, role: "operator", content: "Another workspace." });

    expect(await threads.countOperatorMessages({ workspaceId, conversationIds: [first.id, second.id, elsewhere.id] })).toBe(2);
    expect(await threads.countOperatorMessages({ workspaceId, conversationIds: [] })).toBe(0);
  });
});
