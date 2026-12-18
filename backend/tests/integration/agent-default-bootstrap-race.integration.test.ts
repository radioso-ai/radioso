import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AccountRepository } from "../../src/db/repositories/accountRepository.js";
import { AgentRepository } from "../../src/db/repositories/agentRepository.js";
import { WorkspaceRepository } from "../../src/db/repositories/workspaceRepository.js";
import { AgentService } from "../../src/modules/agents/services/agentService.js";
import { Database } from "../../src/shared/infra/database.js";
import { runAllTestMigrations } from "../support/databaseMigrations.js";

const integrationDatabaseUrl = process.env.INTEGRATION_DATABASE_URL;

const canReachIntegrationDatabase = async (databaseUrl?: string): Promise<boolean> => {
  if (!databaseUrl) return false;
  const database = new Database(databaseUrl);
  try {
    await database.query("SELECT 1");
    return true;
  } catch {
    return false;
  } finally {
    await database.close().catch(() => undefined);
  }
};

const describeIfDatabase = (await canReachIntegrationDatabase(integrationDatabaseUrl)) ? describe : describe.skip;

// Right after signup the first dashboard loads and the onboarding bootstrap reach a workspace
// with no agent at the same moment. Each used to find "no default" and create its own agent.
describeIfDatabase("default agent bootstrap under concurrent first requests (Kysely/Postgres)", () => {
  let database: Database;
  let service: AgentService;
  let agentRepository: AgentRepository;
  let workspaceRepository: WorkspaceRepository;
  let accountId: string;

  beforeAll(async () => {
    database = new Database(integrationDatabaseUrl!);
    await runAllTestMigrations(database);
    agentRepository = new AgentRepository(database.kysely);
    workspaceRepository = new WorkspaceRepository(database.kysely);
    service = new AgentService(agentRepository, workspaceRepository);
    const account = await new AccountRepository(database.kysely).create({
      name: "Default Agent Race IT",
      email: `default-agent-race-${randomUUID()}@example.com`,
      passwordHash: "hash",
    });
    accountId = account.id;
  });

  afterAll(async () => {
    await database?.close().catch(() => undefined);
  });

  const expectOneDefaultAgent = async (workspaceId: string): Promise<void> => {
    const agents = await agentRepository.listByWorkspaceId(workspaceId);
    const workspace = await workspaceRepository.findById(workspaceId);
    expect(agents).toHaveLength(1);
    expect(workspace?.defaultAgentId).toBe(agents[0]?.id);
  };

  it("creates exactly one agent when ensureDefaultAgent runs concurrently", async () => {
    const workspace = await workspaceRepository.create(accountId, "Race ensure");
    const results = await Promise.all(Array.from({ length: 8 }, () => service.ensureDefaultAgent(workspace.id)));

    expect(new Set(results.map((agent) => agent.id)).size).toBe(1);
    await expectOneDefaultAgent(workspace.id);
  });

  it("creates exactly one agent when list and resolve race on a fresh workspace", async () => {
    const workspace = await workspaceRepository.create(accountId, "Race list and resolve");
    const calls = Array.from({ length: 6 }, (_, index) =>
      index % 2 === 0 ? service.list(workspace.id) : service.resolve(workspace.id));
    await Promise.all(calls);

    await expectOneDefaultAgent(workspace.id);
  });
});
