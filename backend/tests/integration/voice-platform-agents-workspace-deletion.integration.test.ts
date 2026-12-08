import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { releaseVoiceRuntimesOfDeletedWorkspaces } from "../../src/app/composition/voiceChannel.js";
import { createWorkspaceDeletionHooks } from "../../src/app/composition/workspaceDeletion.js";
import { AccountRepository } from "../../src/db/repositories/accountRepository.js";
import { BackgroundJobRepository } from "../../src/db/repositories/backgroundJobRepository.js";
import { PersonalCredentialLifecycleRepository } from "../../src/db/repositories/personalCredentialLifecycleRepository.js";
import { WorkspaceRepository } from "../../src/db/repositories/workspaceRepository.js";
import { VoiceRuntimeConnectionRepository, type VoiceRuntimeProvisioner } from "../../src/modules/voiceChannel/public.js";
import type { VoiceVendorAccount } from "../../src/shared/domain/voiceVendor.js";
import { DefaultBackgroundJobQueue } from "../../src/shared/background-jobs/index.js";
import { Database } from "../../src/shared/infra/database.js";
import { createLogger } from "../../src/shared/observability/logger.js";
import { runAllTestMigrations } from "../support/databaseMigrations.js";
import { resolveIntegrationDatabase } from "./support/integrationDatabase.js";

const { describeIntegration, integrationDatabaseUrl } = await resolveIntegrationDatabase();

const PLATFORM_KEY = "xi-platform-secret-0123456789";

/**
 * A workspace's cascade takes its voice runtime connections, so a deletion reads the ones on
 * Radioso's own account inside its transaction and, once it committed, deletes each vendor agent
 * with Radioso's key. A vendor agent on the workspace's own account is the workspace's.
 */
describeIntegration("deleting a workspace or an organization releases its vendor agents on Radioso's account (Postgres)", () => {
  const database = new Database(integrationDatabaseUrl);
  const logger = createLogger("silent");
  const releaseAgent = vi.fn<VoiceRuntimeProvisioner["releaseAgent"]>(async () => undefined);
  const queue = new DefaultBackgroundJobQueue({
    writer: new BackgroundJobRepository(database.kysely),
    wake: { requestDrain: vi.fn(async () => {}) },
    logger,
  });
  const hooks = createWorkspaceDeletionHooks({
    queue,
    // These workspaces hold no voice recordings; their hand-off is tested in voice-recording-erasure.
    vendorHeld: () => ({ handOff: async () => ({ afterCommit: async () => undefined }) }),
    vendorAgents: releaseVoiceRuntimesOfDeletedWorkspaces({
      platform: { accountFor: async () => ({ credential: { apiKey: PLATFORM_KEY }, region: "eu" as const }) },
      provisioners: { elevenlabs: { releaseAgent } },
      metricsRegistry: null,
      logger,
    }),
  });
  const lifecycle = new PersonalCredentialLifecycleRepository(database.kysely, hooks.inTransaction);
  const rollingBack = new PersonalCredentialLifecycleRepository(database.kysely, async (trx, workspaceIds, deletion) => {
    await hooks.inTransaction(trx, workspaceIds, deletion);
    throw new Error("deletion failed after the hand-off");
  });
  const connections = new VoiceRuntimeConnectionRepository(database.kysely);
  const seededAccountIds: string[] = [];

  beforeAll(async () => {
    await runAllTestMigrations(database);
  });

  beforeEach(() => {
    releaseAgent.mockClear();
  });

  afterAll(async () => {
    const cleanup = new PersonalCredentialLifecycleRepository(database.kysely);
    for (const accountId of seededAccountIds) await cleanup.deleteAccount({ accountId, auditEvent: deletedEvent(accountId, "account.delete") });
    await database.close().catch(() => undefined);
  });

  const seedAccount = async (workspaceCount: number) => {
    const account = await new AccountRepository(database.kysely).create({
      name: "Voice runtimes",
      email: `voice-runtimes-${randomUUID()}@example.com`,
      passwordHash: "hash",
    });
    seededAccountIds.push(account.id);
    const workspaces = new WorkspaceRepository(database.kysely);
    const workspaceIds: string[] = [];
    for (let index = 0; index < workspaceCount; index += 1) workspaceIds.push((await workspaces.create(account.id, `Voice ${index}`)).id);
    return { accountId: account.id, workspaceIds };
  };

  /** An agent whose voice runs on a vendor agent Radioso maintains on `account`; returns that vendor agent's id. */
  const connectAgent = async (workspaceId: string, account: VoiceVendorAccount): Promise<string> => {
    const agentId = randomUUID();
    const vendorAgentId = `agent_${randomUUID()}`;
    await database.query("INSERT INTO agents (id, workspace_id, name) VALUES ($1, $2, 'Front desk')", [agentId, workspaceId]);
    await connections.save({ workspaceId, agentId, vendor: "elevenlabs", account, region: "eu", vendorAgentId, channelCredential: null });
    return vendorAgentId;
  };

  /** A deletion writes at least its own audit event. */
  const deletedEvent = (accountId: string, eventType: string) => ({ accountId, eventType, eventStatus: "success" as const, metadata: {} });

  const releasedIds = () => releaseAgent.mock.calls.map(([input]) => input.vendorAgentId).sort();

  it("deletes the workspace's vendor agents on Radioso's account once the deletion committed, and leaves the rest", async () => {
    const { accountId, workspaceIds: [deleted, kept] } = await seedAccount(2);
    const onPlatform = await connectAgent(deleted!, "platform");
    await connectAgent(deleted!, "workspace");
    await connectAgent(kept!, "platform");

    await expect(lifecycle.deleteWorkspace({ accountId, workspaceId: deleted!, auditEvent: deletedEvent(accountId, "workspace.delete") })).resolves.toBe(true);

    await vi.waitFor(() => expect(releaseAgent).toHaveBeenCalled());
    expect(releaseAgent.mock.calls.map(([input]) => input)).toEqual([
      { region: "eu", credential: { apiKey: PLATFORM_KEY }, vendorAgentId: onPlatform },
    ]);
  });

  it("deletes every workspace's vendor agents on Radioso's account when the organization goes", async () => {
    const { accountId, workspaceIds } = await seedAccount(2);
    const onPlatform = [await connectAgent(workspaceIds[0]!, "platform"), await connectAgent(workspaceIds[1]!, "platform")];

    await expect(lifecycle.deleteAccount({ accountId, auditEvent: deletedEvent(accountId, "account.delete") })).resolves.toBe(true);

    await vi.waitFor(() => expect(releaseAgent).toHaveBeenCalledTimes(2));
    expect(releasedIds()).toEqual([...onPlatform].sort());
  });

  it("deletes nothing at the vendor when the deletion rolls back", async () => {
    const { accountId, workspaceIds: [workspaceId] } = await seedAccount(1);
    await connectAgent(workspaceId!, "platform");

    await expect(rollingBack.deleteWorkspace({ accountId, workspaceId: workspaceId!, auditEvent: deletedEvent(accountId, "workspace.delete") })).rejects.toThrow("deletion failed after the hand-off");

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(releaseAgent).not.toHaveBeenCalled();
    const rows = await database.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM agent_voice_runtime_connections WHERE workspace_id = $1",
      [workspaceId],
    );
    expect(rows[0]?.count).toBe("1");
  });
});
