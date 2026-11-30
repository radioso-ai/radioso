import { randomUUID } from "node:crypto";

import { afterAll, expect, it } from "vitest";

import { AccountRepository } from "../../src/db/repositories/accountRepository.js";
import { WorkspaceRepository } from "../../src/db/repositories/workspaceRepository.js";
import { Database } from "../../src/shared/infra/database.js";
import { resolveIntegrationDatabase } from "./support/integrationDatabase.js";

// The turn planner tells its model which organization the agent speaks for (#1922): the name of
// the organization that owns the workspace, read fresh, so a rename reaches the next turn.

const { describeIntegration, integrationDatabaseUrl } = await resolveIntegrationDatabase();

describeIntegration("WorkspaceRepository.findOrganizationName (Postgres)", () => {
  const database = new Database(integrationDatabaseUrl);
  const accounts = new AccountRepository(database.kysely);
  const workspaces = new WorkspaceRepository(database.kysely);
  const accountIds: string[] = [];

  afterAll(async () => {
    for (const accountId of accountIds) {
      await database.query(`DELETE FROM workspaces WHERE account_id = $1`, [accountId]).catch(() => undefined);
      await database.query(`DELETE FROM accounts WHERE id = $1`, [accountId]).catch(() => undefined);
    }
    await database.close().catch(() => undefined);
  });

  const organizationWithWorkspace = async (name: string) => {
    const account = await accounts.create({ name, email: `org-${randomUUID()}@example.com`, passwordHash: "hash" });
    accountIds.push(account.id);
    return { account, workspace: await workspaces.create(account.id, "Default") };
  };

  it("names the organization that owns the workspace, and follows a rename", async () => {
    const { account, workspace } = await organizationWithWorkspace("Radioso");
    await organizationWithWorkspace("Northwind");

    expect(await workspaces.findOrganizationName(workspace.id)).toBe("Radioso");

    await accounts.updateName(account.id, "Radioso Labs");
    expect(await workspaces.findOrganizationName(workspace.id)).toBe("Radioso Labs");
  });

  it("is null for a workspace that does not exist", async () => {
    expect(await workspaces.findOrganizationName(randomUUID())).toBeNull();
  });
});
