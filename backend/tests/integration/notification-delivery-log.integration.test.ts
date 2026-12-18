import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { AccountAccessService } from "../../src/modules/account/public.js";
import { AccountMembershipRepository } from "../../src/db/repositories/accountMembershipRepository.js";
import { WorkspaceGrantRepository } from "../../src/db/repositories/workspaceGrantRepository.js";
import { NotificationDeliveryRepository } from "../../src/db/repositories/notificationDeliveryRepository.js";
import { TestNoticeRepository } from "../../src/db/repositories/testNoticeRepository.js";
import { NotificationRecipientIdentityRepository, NotificationRecipientStateRepository } from "../../src/db/repositories/notificationRecipientStateRepository.js";
import { UndeliveredRecipientAlertRepository } from "../../src/db/repositories/undeliveredRecipientAlertRepository.js";
import { NotificationAdministratorRepository } from "../../src/db/repositories/notificationAdministratorRepository.js";
import { NotificationDeliveryOutcomeRepository } from "../../src/db/repositories/notificationDeliveryOutcomeRepository.js";
import { buildNotificationAdministratorFallback, buildNotificationDeliveryRecorder } from "../../src/app/composition/contactDelivery.js";
import { ContactSendActionHandler } from "../../src/modules/chat/services/actions/contactSendActionHandler.js";
import { EmailWebhookOperatorNotificationSink } from "../../src/modules/chat/services/actions/emailWebhookSink.js";
import {
  NotificationDeliveryAdmissionService,
  NotificationDeliveryLog,
  NotificationDeliveryReader,
  NotificationRecipientPolicyService,
  NoticeTestService,
  TestNoticeAdmission,
  UNDELIVERED_ALERT_WINDOW_MS,
  UndeliveredRecipientAlerts,
} from "../../src/modules/operatorNotifications/public.js";
import type { UsageLimitPolicy } from "../../src/shared/domain/usageLimitPolicy.js";
import { Database } from "../../src/shared/infra/database.js";
import { createLogger } from "../../src/shared/observability/logger.js";
import { runAllTestMigrations } from "../support/databaseMigrations.js";
import { resolveIntegrationDatabase } from "./support/integrationDatabase.js";

const { describeIntegration, integrationDatabaseUrl } = await resolveIntegrationDatabase();

describeIntegration("notification delivery log (Postgres)", () => {
  const databaseName = `notification_delivery_log_${randomUUID().replaceAll("-", "")}_test`;
  let database: Database;
  const accountId = randomUUID();
  const workspaceId = randomUUID();
  const otherWorkspaceId = randomUUID();
  const agentId = randomUUID();
  const otherAgentId = randomUUID();
  const conversationId = randomUUID();
  let deliveries: NotificationDeliveryRepository;
  let states: NotificationRecipientStateRepository;
  let alertStore: UndeliveredRecipientAlertRepository;
  let administrators: NotificationAdministratorRepository;

  const createdUserIds: string[] = [];
  const addUser = async (email: string, options: { role: string; verified?: boolean; disabled?: boolean; status?: string }) => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    await database.query(
      "INSERT INTO users (id, email, password_hash, email_verified_at, disabled_at) VALUES ($1, $2, $3, $4, $5)",
      [userId, email, "hash", options.verified === false ? null : new Date(), options.disabled ? new Date() : null],
    );
    await database.query(
      "INSERT INTO account_memberships (id, account_id, user_id, role, status) VALUES ($1, $2, $3, $4, $5)",
      [randomUUID(), accountId, userId, options.role, options.status ?? "active"],
    );
    return userId;
  };
  const grantWorkspaceRole = (targetWorkspaceId: string, userId: string, role: "admin" | "member") => database.query(
    "INSERT INTO workspace_grants (id, workspace_id, account_id, user_id, role) VALUES ($1, $2, $3, $4, $5)",
    [randomUUID(), targetWorkspaceId, accountId, userId, role],
  );
  const suppressedAddresses: string[] = [];
  const suppress = (email: string) => {
    suppressedAddresses.push(email);
    return database.query(
      "INSERT INTO notification_email_suppressions (normalized_email, reason, provider, provider_event_id) VALUES ($1, 'hard_bounce', 'resend', $2)",
      [email, randomUUID()],
    );
  };

  const rows = (where = "workspace_id = $1", params: unknown[] = [workspaceId]) => database.query<{
    recipient_email: string; outcome: string; kind: string; agent_id: string | null; created_at: Date; updated_at: Date;
  }>(`SELECT recipient_email, outcome, kind, agent_id, created_at, updated_at FROM notification_deliveries WHERE ${where} ORDER BY recipient_email`, params);

  beforeAll(async () => {
    const admin = new pg.Pool({ connectionString: integrationDatabaseUrl });
    try {
      await admin.query(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    } finally {
      await admin.end();
    }
    const url = new URL(integrationDatabaseUrl);
    url.pathname = `/${databaseName}`;
    url.searchParams.delete("options");
    database = new Database(url.toString());
    await runAllTestMigrations(database);
    await database.query(
      "INSERT INTO accounts (id, name, email, password_hash) VALUES ($1, $2, $3, $4)",
      [accountId, "Acme", `account-${accountId}@example.com`, "hash"],
    );
    for (const id of [workspaceId, otherWorkspaceId]) {
      await database.query(
        "INSERT INTO workspaces (id, account_id, name, public_route_key) VALUES ($1, $2, $3, $4)",
        [id, accountId, "Acme workspace", `acme-${randomUUID()}`],
      );
    }
    await database.query("INSERT INTO agents (id, workspace_id, name) VALUES ($1, $2, 'Front desk')", [agentId, workspaceId]);
    await database.query("INSERT INTO agents (id, workspace_id, name) VALUES ($1, $2, 'Billing')", [otherAgentId, workspaceId]);
    await database.query("INSERT INTO conversations (id, workspace_id, agent_id) VALUES ($1, $2, $3)", [conversationId, workspaceId, agentId]);
    deliveries = new NotificationDeliveryRepository(database.kysely);
    states = new NotificationRecipientStateRepository(database.kysely);
    alertStore = new UndeliveredRecipientAlertRepository(database.kysely, states);
    administrators = new NotificationAdministratorRepository(database.kysely);
  }, 30_000);

  afterAll(async () => {
    await database?.close().catch(() => undefined);
    const admin = new pg.Pool({ connectionString: integrationDatabaseUrl });
    try {
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    } finally {
      await admin.end().catch(() => undefined);
    }
  }, 30_000);

  /** Removes the people this suite added, and only them. */
  const removeTestUsers = async () => {
    await database.query("DELETE FROM workspace_grants WHERE user_id = ANY($1::uuid[])", [createdUserIds]);
    await database.query("DELETE FROM notification_email_suppressions WHERE normalized_email = ANY($1::text[])", [suppressedAddresses]);
    suppressedAddresses.length = 0;
    await database.query("DELETE FROM account_memberships WHERE user_id = ANY($1::uuid[])", [createdUserIds]);
    await database.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [createdUserIds]);
    createdUserIds.length = 0;
  };

  afterEach(removeTestUsers);

  beforeEach(async () => {
    await database.query("DELETE FROM notification_deliveries WHERE workspace_id = ANY($1::uuid[])", [[workspaceId, otherWorkspaceId]]);
  });

  const subject = (requestId: string, overrides: Partial<Parameters<NotificationDeliveryRepository["upsert"]>[0]> = {}) => ({
    workspaceId,
    agentId: null,
    conversationId,
    requestId,
    kind: "handoff" as const,
    ...overrides,
  });

  describe("NotificationDeliveryRepository", () => {
    it("writes one row per address and takes the conversation's agent when the notice names none", async () => {
      await deliveries.upsert(subject(randomUUID(), { kind: "contact_request" }), [
        { email: "a@example.com", outcome: "sent" },
        { email: "b@example.com", outcome: "skipped_unconfirmed" },
      ]);

      expect(await rows()).toMatchObject([
        { recipient_email: "a@example.com", outcome: "sent", kind: "contact_request", agent_id: agentId },
        { recipient_email: "b@example.com", outcome: "skipped_unconfirmed", kind: "contact_request", agent_id: agentId },
      ]);
    });

    it("keeps the agent a notice names over the conversation's", async () => {
      await deliveries.upsert(subject(randomUUID(), { agentId: otherAgentId }), [{ email: "a@example.com", outcome: "sent" }]);

      expect((await rows())[0]?.agent_id).toBe(otherAgentId);
    });

    it("updates the same row when a request is retried, so a later success replaces a failure", async () => {
      const requestId = randomUUID();
      await deliveries.upsert(subject(requestId), [{ email: "a@example.com", outcome: "failed" }]);
      const [first] = await rows();

      await deliveries.upsert(subject(requestId), [{ email: "a@example.com", outcome: "sent" }]);

      const all = await rows();
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({ outcome: "sent" });
      expect(all[0]?.created_at.getTime()).toBe(first?.created_at.getTime());
      expect(all[0]?.updated_at.getTime()).toBeGreaterThanOrEqual(first.updated_at.getTime());
    });

    it("does not unsay a mail that went out when a retry finds the address skipped", async () => {
      const requestId = randomUUID();
      await deliveries.upsert(subject(requestId), [{ email: "a@example.com", outcome: "sent" }]);

      await deliveries.upsert(subject(requestId), [{ email: "a@example.com", outcome: "skipped_suppressed" }]);

      expect((await rows())[0]?.outcome).toBe("sent");
    });

    it("lets a skip change to another outcome on a later attempt", async () => {
      const requestId = randomUUID();
      await deliveries.upsert(subject(requestId), [{ email: "a@example.com", outcome: "skipped_unconfirmed" }]);

      await deliveries.upsert(subject(requestId), [{ email: "a@example.com", outcome: "sent" }]);

      expect((await rows())[0]?.outcome).toBe("sent");
    });

    it("keeps different requests to the same address apart", async () => {
      await deliveries.upsert(subject(randomUUID()), [{ email: "a@example.com", outcome: "sent" }]);
      await deliveries.upsert(subject(randomUUID()), [{ email: "a@example.com", outcome: "sent" }]);

      expect(await rows()).toHaveLength(2);
    });

    it("writes nothing, and does not fail, for a conversation that no longer exists", async () => {
      await expect(deliveries.upsert(subject(randomUUID(), { conversationId: randomUUID() }), [
        { email: "a@example.com", outcome: "sent" },
      ])).resolves.toBeUndefined();

      expect(await rows()).toEqual([]);
    });

    describe("webhook rows", () => {
      const webhookRows = () => database.query<{
        channel: string; recipient_email: string | null; webhook_host: string | null; outcome: string; kind: string; agent_id: string | null; created_at: Date; updated_at: Date;
      }>("SELECT channel, recipient_email, webhook_host, outcome, kind, agent_id, created_at, updated_at FROM notification_deliveries WHERE workspace_id = $1 AND channel = 'webhook'", [workspaceId]);

      it("writes one webhook row naming the host, taking the conversation's agent, beside the address rows", async () => {
        const requestId = randomUUID();
        await deliveries.upsert(subject(requestId), [{ email: "a@example.com", outcome: "sent" }]);

        await deliveries.upsertWebhook(subject(requestId), { host: "hooks.example", outcome: "sent" });

        expect(await webhookRows()).toMatchObject([
          { channel: "webhook", recipient_email: null, webhook_host: "hooks.example", outcome: "sent", kind: "handoff", agent_id: agentId },
        ]);
        expect(await rows("request_id = $1 AND channel = 'email'", [requestId])).toHaveLength(1);
      });

      it("updates the same row on a retry, so a later success replaces a failure", async () => {
        const requestId = randomUUID();
        await deliveries.upsertWebhook(subject(requestId), { host: "hooks.example", outcome: "failed" });
        const [first] = await webhookRows();

        await deliveries.upsertWebhook(subject(requestId), { host: "hooks.example", outcome: "sent" });

        const all = await webhookRows();
        expect(all).toHaveLength(1);
        expect(all[0]).toMatchObject({ outcome: "sent" });
        expect(all[0]?.created_at.getTime()).toBe(first?.created_at.getTime());
      });

      it("names the host of the latest attempt when a retry resolves another destination", async () => {
        const requestId = randomUUID();
        await deliveries.upsertWebhook(subject(requestId), { host: "old-hooks.example", outcome: "failed" });

        await deliveries.upsertWebhook(subject(requestId), { host: "new-hooks.example", outcome: "sent" });

        expect(await webhookRows()).toMatchObject([{ webhook_host: "new-hooks.example", outcome: "sent" }]);
      });

      it("never overwrites a webhook that read sent", async () => {
        const requestId = randomUUID();
        await deliveries.upsertWebhook(subject(requestId), { host: "hooks.example", outcome: "sent" });

        await deliveries.upsertWebhook(subject(requestId), { host: "hooks.example", outcome: "failed" });

        expect((await webhookRows())[0]?.outcome).toBe("sent");
      });

      it("keeps different requests apart, and leaves the address upsert as it was", async () => {
        await deliveries.upsertWebhook(subject(randomUUID()), { host: "hooks.example", outcome: "sent" });
        await deliveries.upsertWebhook(subject(randomUUID()), { host: "hooks.example", outcome: "sent" });
        expect(await webhookRows()).toHaveLength(2);

        const requestId = randomUUID();
        await deliveries.upsert(subject(requestId), [{ email: "a@example.com", outcome: "sent" }]);
        await deliveries.upsert(subject(requestId), [{ email: "a@example.com", outcome: "skipped_suppressed" }]);
        expect((await rows("request_id = $1", [requestId]))[0]?.outcome).toBe("sent");
      });

      it("writes nothing, and does not fail, for a conversation that no longer exists", async () => {
        await expect(deliveries.upsertWebhook(subject(randomUUID(), { conversationId: randomUUID() }), { host: "hooks.example", outcome: "sent" }))
          .resolves.toBeUndefined();

        expect(await webhookRows()).toEqual([]);
      });

      it("lists a webhook row with the address rows, newest first, and filters it by outcome", async () => {
        const reader = new NotificationDeliveryReader(deliveries);
        const requestId = randomUUID();
        await deliveries.upsert(subject(requestId), [{ email: "a@example.com", outcome: "not_dispatched" }]);
        await new Promise((resolve) => setTimeout(resolve, 5));
        await deliveries.upsertWebhook(subject(requestId), { host: "hooks.example", outcome: "sent" });

        const page = await reader.list(workspaceId, { limit: 10 });
        expect(page.items.map((item) => [item.channel, item.recipientEmail, item.webhookHost, item.outcome])).toEqual([
          ["webhook", null, "hooks.example", "sent"],
          ["email", "a@example.com", null, "not_dispatched"],
        ]);
        expect((await reader.list(workspaceId, { limit: 10, outcome: "sent" })).items).toHaveLength(1);
      });
    });

    it("rejects an outcome or kind the log does not know", async () => {
      await expect(database.query(
        `INSERT INTO notification_deliveries (workspace_id, conversation_id, request_id, kind, recipient_email, outcome)
         VALUES ($1, $2, $3, 'handoff', 'a@example.com', 'delivered')`,
        [workspaceId, conversationId, randomUUID()],
      )).rejects.toThrow();
      await expect(database.query(
        `INSERT INTO notification_deliveries (workspace_id, conversation_id, request_id, kind, recipient_email, outcome)
         VALUES ($1, $2, $3, 'newsletter', 'a@example.com', 'sent')`,
        [workspaceId, conversationId, randomUUID()],
      )).rejects.toThrow();
    });

    it("goes with its conversation and with its workspace, and outlives a deleted agent", async () => {
      const goneConversation = randomUUID();
      const goneAgent = randomUUID();
      const goneWorkspace = randomUUID();
      await database.query("INSERT INTO workspaces (id, account_id, name, public_route_key) VALUES ($1, $2, 'Gone', $3)", [goneWorkspace, accountId, `gone-${randomUUID()}`]);
      await database.query("INSERT INTO agents (id, workspace_id, name) VALUES ($1, $2, 'Short lived')", [goneAgent, goneWorkspace]);
      await database.query("INSERT INTO conversations (id, workspace_id, agent_id) VALUES ($1, $2, $3)", [goneConversation, goneWorkspace, goneAgent]);
      await deliveries.upsert(
        { workspaceId: goneWorkspace, agentId: goneAgent, conversationId: goneConversation, requestId: randomUUID(), kind: "approval" },
        [{ email: "a@example.com", outcome: "sent" }],
      );

      await database.query("DELETE FROM agents WHERE id = $1", [goneAgent]);
      expect((await rows("workspace_id = $1", [goneWorkspace]))[0]?.agent_id).toBeNull();

      await database.query("DELETE FROM conversations WHERE id = $1", [goneConversation]);
      expect(await rows("workspace_id = $1", [goneWorkspace])).toEqual([]);

      const secondConversation = randomUUID();
      await database.query("INSERT INTO conversations (id, workspace_id) VALUES ($1, $2)", [secondConversation, goneWorkspace]);
      await deliveries.upsert(
        { workspaceId: goneWorkspace, agentId: null, conversationId: secondConversation, requestId: randomUUID(), kind: "approval" },
        [{ email: "a@example.com", outcome: "sent" }],
      );
      await database.query("DELETE FROM workspaces WHERE id = $1", [goneWorkspace]);
      expect(await rows("workspace_id = $1", [goneWorkspace])).toEqual([]);
    });
  });

  describe("test notices (no conversation)", () => {
    const tests = () => new TestNoticeRepository(database.kysely);
    const testSubject = (requestId: string, overrides: Partial<Parameters<NotificationDeliveryRepository["upsert"]>[0]> = {}) => ({
      workspaceId,
      agentId,
      conversationId: null,
      requestId,
      kind: "test" as const,
      ...overrides,
    });
    const received = (id: string) => database.query<{ received_at: Date | null }>("SELECT received_at FROM notification_deliveries WHERE id = $1", [id]);

    it("writes an address row under the id its copy chose, with no conversation, and a webhook row with only its host", async () => {
      const requestId = randomUUID();
      const copyId = randomUUID();

      await deliveries.upsert(testSubject(requestId), [{ id: copyId, email: "maya@stillwater.example", outcome: "sent" }]);
      await deliveries.upsertWebhook(testSubject(requestId), { host: "hooks.example", outcome: "sent" });

      const written = await database.query<{ id: string; conversation_id: string | null; agent_id: string; kind: string; channel: string; webhook_host: string | null; recipient_email: string | null }>(
        "SELECT id, conversation_id, agent_id, kind, channel, webhook_host, recipient_email FROM notification_deliveries WHERE request_id = $1 ORDER BY channel",
        [requestId],
      );
      expect(written).toEqual([
        { id: copyId, conversation_id: null, agent_id: agentId, kind: "test", channel: "email", webhook_host: null, recipient_email: "maya@stillwater.example" },
        { id: expect.any(String), conversation_id: null, agent_id: agentId, kind: "test", channel: "webhook", webhook_host: "hooks.example", recipient_email: null },
      ]);
    });

    it("keeps a sent webhook row sent when a retry fails, on the partial index, and never leaves two rows", async () => {
      const requestId = randomUUID();
      await deliveries.upsertWebhook(testSubject(requestId), { host: "hooks.example", outcome: "failed" });
      await deliveries.upsertWebhook(testSubject(requestId), { host: "hooks.example", outcome: "sent" });
      await deliveries.upsertWebhook(testSubject(requestId), { host: "hooks.example", outcome: "failed" });

      const written = await database.query<{ outcome: string }>("SELECT outcome FROM notification_deliveries WHERE request_id = $1", [requestId]);
      expect(written).toEqual([{ outcome: "sent" }]);
    });

    it("records a test through the log without warning any administrator about an unconfirmed address", async () => {
      const recorder = buildNotificationDeliveryRecorder({
        database,
        env: { APP_BASE_URL: "https://app.example" },
        mailer: { send: async () => { throw new Error("no alert mail is sent for a test"); } },
        logger: createLogger("silent"),
        metrics: null,
      });
      const requestId = randomUUID();

      await recorder.record(testSubject(requestId), [{ email: "waiting@stillwater.example", outcome: "skipped_unconfirmed" }]);

      expect(await rows("request_id = $1", [requestId])).toMatchObject([{ outcome: "skipped_unconfirmed", kind: "test" }]);
    });

    it("records a receipt once: two concurrent confirmations record exactly one", async () => {
      const requestId = randomUUID();
      const copyId = randomUUID();
      await deliveries.upsert(testSubject(requestId), [{ id: copyId, email: "maya@stillwater.example", outcome: "sent" }]);

      const outcomes = await Promise.all(Array.from({ length: 8 }, () => tests().recordReceipt(copyId, new Date())));

      expect(outcomes.filter(({ status }) => status === "recorded")).toHaveLength(1);
      expect(outcomes.filter(({ status }) => status === "repeat")).toHaveLength(7);
      const [{ received_at: first }] = await received(copyId);
      expect(first).toBeInstanceOf(Date);
      await tests().recordReceipt(copyId, new Date(Date.now() + 60_000));
      expect((await received(copyId))[0].received_at?.getTime()).toBe(first?.getTime());
    });

    it("reports a recorded receipt's workspace, agent, request and send time for the audit", async () => {
      const requestId = randomUUID();
      const copyId = randomUUID();
      await deliveries.upsert(testSubject(requestId), [{ id: copyId, email: "maya@stillwater.example", outcome: "sent" }]);

      const result = await tests().recordReceipt(copyId, new Date());

      expect(result).toMatchObject({ status: "recorded", workspaceId, agentId, requestId, sentAt: expect.any(Date) });
    });

    it("finds no row for an unknown or erased copy, and refuses a copy that was never sent or is not a test", async () => {
      const requestId = randomUUID();
      const skippedId = randomUUID();
      const realId = randomUUID();
      await deliveries.upsert(testSubject(requestId), [{ id: skippedId, email: "waiting@stillwater.example", outcome: "skipped_unconfirmed" }]);
      await deliveries.upsert(subject(randomUUID()), [{ id: realId, email: "a@example.com", outcome: "sent" }]);

      expect(await tests().recordReceipt(randomUUID(), new Date())).toEqual({ status: "missing" });
      expect(await tests().recordReceipt(skippedId, new Date())).toEqual({ status: "unusable" });
      expect(await tests().recordReceipt(realId, new Date())).toEqual({ status: "unusable" });
      expect((await received(skippedId))[0].received_at).toBeNull();
      expect((await received(realId))[0].received_at).toBeNull();
    });

    it("counts a workspace's tests since a time by request, not by row, and only once a copy was attempted", async () => {
      const first = randomUUID();
      await deliveries.upsert(testSubject(first), [{ email: "a@stillwater.example", outcome: "sent" }, { email: "b@stillwater.example", outcome: "sent" }]);
      await deliveries.upsertWebhook(testSubject(first), { host: "hooks.example", outcome: "sent" });
      await deliveries.upsert(testSubject(randomUUID()), [{ email: "a@stillwater.example", outcome: "failed" }]);
      // Every copy skipped or only recorded as not dispatched: these use nothing.
      await deliveries.upsert(testSubject(randomUUID()), [{ email: "a@stillwater.example", outcome: "skipped_unconfirmed" }, { email: "b@stillwater.example", outcome: "not_dispatched" }]);
      await deliveries.upsert(testSubject(randomUUID(), { workspaceId: otherWorkspaceId, agentId: null }), [{ email: "a@stillwater.example", outcome: "sent" }]);
      await deliveries.upsert(subject(randomUUID()), [{ email: "a@example.com", outcome: "sent" }]);
      const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
      const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);

      expect(await tests().countSince({ workspaceId, since: hourAgo })).toBe(2);
      expect(await tests().countSince({ workspaceId, since: tomorrow })).toBe(0);
      expect(await tests().countSince({ workspaceId: otherWorkspaceId, since: hourAgo })).toBe(1);
    });

    it("records a receipt for a copy whose send was reported failed, since the click is proof it arrived", async () => {
      const copyId = randomUUID();
      await deliveries.upsert(testSubject(randomUUID()), [{ id: copyId, email: "maya@stillwater.example", outcome: "failed" }]);

      expect(await tests().recordReceipt(copyId, new Date())).toMatchObject({ status: "recorded" });
      expect(await tests().recordReceipt(copyId, new Date())).toEqual({ status: "repeat" });
    });

    describe("a real service over the real lock and log", () => {
      const build = (mailDelayMs: number) => new NoticeTestService({
        destinations: { resolveForAgent: async () => ({ emails: ["maya@stillwater.example"], webhook: null, via: "contact_human" as const }) },
        labels: { read: async () => ({ agentName: "Mira", workspaceName: "Stillwater" }) },
        recipientPolicy: {
          prepareDelivery: async ({ emails }) => ({ eligibleEmails: [...emails], eligibleRecipients: emails.map((email) => ({ email, listUnsubscribeUrl: "" })), skippedRecipients: [] }),
        },
        admission: new TestNoticeAdmission(tests()),
        lock: tests(),
        recorder: new NotificationDeliveryLog({ store: deliveries }),
        mailer: { send: async () => { await new Promise((resolve) => setTimeout(resolve, mailDelayMs)); return { dispatched: true }; } },
        webhooks: { post: async () => undefined },
        receiptUrl: (id) => `https://app.stillwater.example/r?t=${id}`,
      });
      const send = (service: NoticeTestService) => service.send({ workspaceId, agentId, skillName: null, actorUserId: null });

      it("lets one of two concurrent sends proceed and refuses the other as in progress", async () => {
        const service = build(150);

        const results = await Promise.all([send(service), send(service)]);

        expect(results.filter((result) => "deliveries" in result)).toHaveLength(1);
        expect(results).toContainEqual({ refused: "test_in_progress" });
        expect(await tests().countSince({ workspaceId, since: new Date(Date.now() - 60 * 60 * 1000) })).toBe(1);
        // The lock is released once the send is recorded.
        expect(await send(service)).toHaveProperty("deliveries");
      });

      it("allows three sequential tests and refuses the fourth as over the day's limit", async () => {
        const service = build(0);

        for (let sent = 0; sent < 3; sent += 1) expect(await send(service)).toHaveProperty("deliveries");

        expect(await send(service)).toMatchObject({ refused: "test_notice_limit", resetsAt: expect.stringMatching(/T00:00:00\.000Z$/u) });
      });
    });

    it("refuses the fourth test of the UTC day over the real log", async () => {
      const admission = new TestNoticeAdmission(tests());
      for (let sent = 0; sent < 3; sent += 1) {
        expect(await admission.admit({ workspaceId })).toEqual({ allowed: true });
        await deliveries.upsert(testSubject(randomUUID()), [{ email: "a@stillwater.example", outcome: "sent" }]);
      }

      const fourth = await admission.admit({ workspaceId });

      expect(fourth.allowed).toBe(false);
      expect(fourth.allowed === false && fourth.resetsAt.toISOString()).toMatch(/T00:00:00\.000Z$/u);
    });

    it("leaves a test row untouched when a conversation is erased, and removes it with its workspace", async () => {
      const requestId = randomUUID();
      const erasedConversation = randomUUID();
      await database.query("INSERT INTO conversations (id, workspace_id, agent_id) VALUES ($1, $2, $3)", [erasedConversation, workspaceId, agentId]);
      await deliveries.upsert(testSubject(requestId), [{ email: "maya@stillwater.example", outcome: "sent" }]);
      await deliveries.upsert(subject(randomUUID(), { conversationId: erasedConversation }), [{ email: "a@example.com", outcome: "sent" }]);

      await database.query("DELETE FROM conversations WHERE id = $1", [erasedConversation]);

      expect(await rows("request_id = $1", [requestId])).toHaveLength(1);
      expect(await rows("workspace_id = $1 AND recipient_email = 'a@example.com' AND conversation_id IS NOT NULL")).toEqual([]);

      const goneWorkspace = randomUUID();
      await database.query("INSERT INTO workspaces (id, account_id, name, public_route_key) VALUES ($1, $2, 'Gone', $3)", [goneWorkspace, accountId, `gone-${randomUUID()}`]);
      await deliveries.upsert(testSubject(randomUUID(), { workspaceId: goneWorkspace, agentId: null }), [{ email: "maya@stillwater.example", outcome: "sent" }]);
      await database.query("DELETE FROM workspaces WHERE id = $1", [goneWorkspace]);
      expect(await rows("workspace_id = $1", [goneWorkspace])).toEqual([]);
    });

    it("lists a test row with its receivedAt once confirmed", async () => {
      const reader = new NotificationDeliveryReader(deliveries);
      const copyId = randomUUID();
      await deliveries.upsert(testSubject(randomUUID()), [{ id: copyId, email: "maya@stillwater.example", outcome: "sent" }]);

      expect((await reader.list(workspaceId, { limit: 5 })).items[0]).toMatchObject({ kind: "test", conversationId: null, receivedAt: null });
      await tests().recordReceipt(copyId, new Date());

      expect((await reader.list(workspaceId, { limit: 5 })).items[0].receivedAt).toBeInstanceOf(Date);
    });
  });

  describe("NotificationDeliveryReader over the repository", () => {
    it("pages newest first without losing rows that were written together", async () => {
      const reader = new NotificationDeliveryReader(deliveries);
      // Three addresses written in one call share an instant; the next call is later.
      await deliveries.upsert(subject(randomUUID()), ["a", "b", "c"].map((name) => ({ email: `${name}@example.com`, outcome: "sent" as const })));
      await new Promise((resolve) => setTimeout(resolve, 5));
      await deliveries.upsert(subject(randomUUID()), ["d", "e"].map((name) => ({ email: `${name}@example.com`, outcome: "sent" as const })));

      const seen: string[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 5; page += 1) {
        const result = await reader.list(workspaceId, { limit: 2, cursor });
        seen.push(...result.items.map((item) => item.recipientEmail ?? ""));
        if (!result.nextCursor) break;
        cursor = result.nextCursor;
      }

      expect(seen).toHaveLength(5);
      expect(new Set(seen)).toEqual(new Set(["a", "b", "c", "d", "e"].map((name) => `${name}@example.com`)));
      expect(new Set(seen.slice(0, 2))).toEqual(new Set(["d@example.com", "e@example.com"]));
    });

    it("filters by agent and outcome and never shows another workspace's rows", async () => {
      const reader = new NotificationDeliveryReader(deliveries);
      await deliveries.upsert(subject(randomUUID(), { agentId }), [{ email: "a@example.com", outcome: "sent" }, { email: "b@example.com", outcome: "skipped_unconfirmed" }]);
      await deliveries.upsert(subject(randomUUID(), { agentId: otherAgentId }), [{ email: "c@example.com", outcome: "sent" }]);

      const forAgent = await reader.list(workspaceId, { limit: 10, agentId: otherAgentId });
      expect(forAgent.items.map((item) => item.recipientEmail)).toEqual(["c@example.com"]);

      const skipped = await reader.list(workspaceId, { limit: 10, outcome: "skipped_unconfirmed" });
      expect(skipped.items.map((item) => item.recipientEmail)).toEqual(["b@example.com"]);

      expect((await reader.list(otherWorkspaceId, { limit: 10 })).items).toEqual([]);
    });
  });

  describe("UndeliveredRecipientAlertRepository", () => {
    it("lets exactly one of several concurrent workers claim an address for the day", async () => {
      const now = new Date("2026-11-07T10:00:00.000Z");

      const claims = await Promise.all(Array.from({ length: 8 }, () =>
        alertStore.claim({ workspaceId, email: "contested@example.com", now, windowMs: UNDELIVERED_ALERT_WINDOW_MS })));

      expect(claims.filter(Boolean)).toHaveLength(1);
    });

    it("claims again only once the window has passed, and again after a release", async () => {
      const first = new Date("2026-11-08T10:00:00.000Z");
      const input = { workspaceId, email: "daily@example.com", windowMs: UNDELIVERED_ALERT_WINDOW_MS };

      const claim = await alertStore.claim({ ...input, now: first });
      expect(claim).not.toBeNull();
      expect(await alertStore.claim({ ...input, now: new Date(first.getTime() + UNDELIVERED_ALERT_WINDOW_MS - 1) })).toBeNull();

      await alertStore.release(claim!);
      expect(await alertStore.claim({ ...input, now: new Date(first.getTime() + 1_000) })).not.toBeNull();

      const later = new Date(first.getTime() + UNDELIVERED_ALERT_WINDOW_MS + 1_000);
      expect(await alertStore.claim({ ...input, now: later })).not.toBeNull();
    });

    it("throttles each workspace and address on its own", async () => {
      const now = new Date("2026-11-09T10:00:00.000Z");
      const input = { now, windowMs: UNDELIVERED_ALERT_WINDOW_MS };

      expect(await alertStore.claim({ ...input, workspaceId, email: "one@example.com" })).not.toBeNull();
      expect(await alertStore.claim({ ...input, workspaceId, email: "two@example.com" })).not.toBeNull();
      expect(await alertStore.claim({ ...input, workspaceId: otherWorkspaceId, email: "one@example.com" })).not.toBeNull();
    });

    it("lists only active, enabled, verified owners and admins", async () => {
      await addUser("owner@example.com", { role: "owner" });
      await addUser("Admin@Example.com", { role: "admin" });
      await addUser("unverified-admin@example.com", { role: "admin", verified: false });
      await addUser("disabled-admin@example.com", { role: "admin", disabled: true });
      await addUser("invited-admin@example.com", { role: "admin", status: "invited" });
      await addUser("member@example.com", { role: "member" });

      expect((await administrators.listAdministratorEmails(workspaceId)).sort())
        .toEqual(["admin@example.com", "owner@example.com"]);
    });

    it("leaves out an administrator whose address bounced or whose owner stopped notifications from this workspace", async () => {
      const unique = randomUUID();
      await addUser(`fine-${unique}@example.com`, { role: "admin" });
      await addUser(`bounced-${unique}@example.com`, { role: "admin" });
      await addUser(`stopped-${unique}@example.com`, { role: "admin" });
      await addUser(`stopped-elsewhere-${unique}@example.com`, { role: "admin" });
      await suppress(`bounced-${unique}@example.com`);
      const now = new Date("2026-11-12T10:00:00.000Z");
      await states.revoke((await states.ensure(workspaceId, `stopped-${unique}@example.com`)).recipientId, now);
      await states.revoke((await states.ensure(otherWorkspaceId, `stopped-elsewhere-${unique}@example.com`)).recipientId, now);

      expect((await administrators.listAdministratorEmails(workspaceId)).sort())
        .toEqual([`fine-${unique}@example.com`, `stopped-elsewhere-${unique}@example.com`]);
    });

    it("includes a member who is an admin of this workspace through a grant, for this workspace only", async () => {
      const unique = randomUUID();
      const granted = await addUser(`granted-${unique}@example.com`, { role: "member" });
      const elsewhere = await addUser(`elsewhere-${unique}@example.com`, { role: "member" });
      const plain = await addUser(`plain-${unique}@example.com`, { role: "member" });
      const unverified = await addUser(`unverified-${unique}@example.com`, { role: "member", verified: false });
      const disabled = await addUser(`disabled-${unique}@example.com`, { role: "member", disabled: true });
      await grantWorkspaceRole(workspaceId, granted, "admin");
      await grantWorkspaceRole(otherWorkspaceId, elsewhere, "admin");
      await grantWorkspaceRole(workspaceId, plain, "member");
      await grantWorkspaceRole(workspaceId, unverified, "admin");
      await grantWorkspaceRole(workspaceId, disabled, "admin");

      expect(await administrators.listAdministratorEmails(workspaceId)).toEqual([`granted-${unique}@example.com`]);
      expect(await administrators.listAdministratorEmails(otherWorkspaceId)).toEqual([`elsewhere-${unique}@example.com`]);
    });

    it("reaches exactly the teammates who hold the recipient-management permission, as the access rules decide it", async () => {
      const unique = randomUUID();
      await addUser(`owner-${unique}@example.com`, { role: "owner" });
      await addUser(`admin-${unique}@example.com`, { role: "admin" });
      await addUser(`member-${unique}@example.com`, { role: "member" });
      await grantWorkspaceRole(workspaceId, await addUser(`granted-${unique}@example.com`, { role: "member" }), "admin");
      await grantWorkspaceRole(workspaceId, await addUser(`granted-member-${unique}@example.com`, { role: "member" }), "member");
      await grantWorkspaceRole(otherWorkspaceId, await addUser(`other-${unique}@example.com`, { role: "member" }), "admin");
      const access = new AccountAccessService(
        new AccountMembershipRepository(database.kysely),
        { record: async () => undefined } as never,
        new WorkspaceGrantRepository(database.kysely),
      );
      const holders = (await access.listMembersWithWorkspacePermission({
        accountId,
        workspaceId,
        permission: "workspace.notification_recipients.manage",
      })).map((member) => member.email.toLowerCase()).filter((email) => email.includes(unique));

      expect((await administrators.listAdministratorEmails(workspaceId)).filter((email) => email.includes(unique)).sort())
        .toEqual(holders.sort());
      expect(holders).toHaveLength(3);
    });
  });

  describe("a skipped notice, end to end", () => {
    const sendThrough = async (options: {
      now: () => Date;
      sent: Array<{ to: string; kind: string; text: string }>;
      emails?: string[];
      capped?: boolean;
    }) => {
      const mailer = {
        send: async (message: { to: string; kind: string; text: string }) => { options.sent.push(message); return { dispatched: true }; },
      };
      const alerts = new UndeliveredRecipientAlerts({
        store: alertStore,
        administrators,
        mailer,
        identity: new NotificationRecipientIdentityRepository(database.kysely),
        dashboardUrl: async () => "https://app.example.com/w/acme/agents/front-desk",
        now: options.now,
      });
      const log = new NotificationDeliveryLog({ store: deliveries, alerts });
      const policy = new NotificationRecipientPolicyService({
        enabled: true,
        states,
        sendConfirmation: async () => ({ dispatched: false }),
        now: options.now,
      });
      const handler = new ContactSendActionHandler(
        mailer,
        { resolve: async () => ({ emails: options.emails ?? ["waiting@example.com"], webhook: null, agentId }) },
        undefined,
        undefined,
        undefined,
        options.capped ? { admit: async () => ({ dispatchAllowed: true, emailAllowed: false, reason: "workspace_daily_email_cap" as const }) } : undefined,
        policy,
        log,
      );
      const requestId = randomUUID();
      return handler.handle({
        payload: { message: "Please call me" },
        context: { requestId, workspaceId, accountId: null, conversationId, idempotencyKey: `key-${requestId}`, attempt: 1, skillName: null },
      }).catch((error: unknown) => error);
    };

    beforeEach(async () => {
      await removeTestUsers();
      await database.query("UPDATE notification_recipient_confirmations SET undelivered_alert_sent_at = NULL WHERE workspace_id = $1", [workspaceId]);
      await addUser("owner@example.com", { role: "owner" });
      await addUser("admin@example.com", { role: "admin" });
      await addUser("unverified@example.com", { role: "admin", verified: false });
      await addUser("member@example.com", { role: "member" });
    });

    it("records the address, alerts the verified owners and admins once a day, and again the next", async () => {
      const sent: Array<{ to: string; kind: string; text: string }> = [];
      let current = new Date("2026-11-10T10:00:00.000Z");
      const now = () => current;

      const first = await sendThrough({ now, sent });
      expect(first).toMatchObject({ name: "ActionDispatchSkippedError", reason: "notification_recipient_unconfirmed" });
      expect(await rows()).toMatchObject([{ recipient_email: "waiting@example.com", outcome: "skipped_unconfirmed", kind: "contact_request", agent_id: agentId }]);
      const alertMails = () => sent.filter((message) => message.kind === "notification_alert");
      expect(alertMails().map((message) => message.to).sort()).toEqual(["admin@example.com", "owner@example.com"]);
      expect(alertMails()[0]?.text).toContain("waiting@example.com");
      expect(alertMails()[0]?.text).toContain("Front desk");

      current = new Date(current.getTime() + 60 * 60 * 1000);
      await sendThrough({ now, sent });
      expect(alertMails()).toHaveLength(2);
      expect(await rows()).toHaveLength(2);

      current = new Date(current.getTime() + UNDELIVERED_ALERT_WINDOW_MS);
      await sendThrough({ now, sent });
      expect(alertMails()).toHaveLength(4);
    });

    it("holds no throttle when every administrator is one the policy refuses, so a later administrator is told at once", async () => {
      const sent: Array<{ to: string; kind: string; text: string }> = [];
      const now = () => new Date("2026-11-13T10:00:00.000Z");
      await removeTestUsers();
      const unique = randomUUID();
      await addUser(`bounced-${unique}@example.com`, { role: "owner" });
      await suppress(`bounced-${unique}@example.com`);

      await sendThrough({ now, sent });
      expect(sent.filter((message) => message.kind === "notification_alert")).toEqual([]);

      await addUser(`new-owner-${unique}@example.com`, { role: "admin" });
      await sendThrough({ now, sent });
      expect(sent.filter((message) => message.kind === "notification_alert").map((message) => message.to))
        .toEqual([`new-owner-${unique}@example.com`]);
    });

    it("records a cap against a confirmed address and alerts nobody", async () => {
      const sent: Array<{ to: string; kind: string; text: string }> = [];

      // A verified member of the account is confirmed by membership; only the daily cap stops the mail.
      const outcome = await sendThrough({ now: () => new Date("2026-11-11T10:00:00.000Z"), sent, capped: true, emails: ["member@example.com"] });

      expect(outcome).toMatchObject({ name: "ActionDispatchSkippedError", reason: "workspace_daily_email_cap" });
      expect((await rows()).map((row) => [row.recipient_email, row.outcome])).toEqual([["member@example.com", "skipped_cap"]]);
      expect(sent).toEqual([]);
    });
  });

  describe("a notice no configured address can receive, end to end", () => {
    const APP_BASE_URL = "https://app.example.com";
    const CONFIGURED = "reception@example.com";
    const VISITOR = "visitor@example.com";
    const ADMINISTRATORS = ["admin@example.com", "granted@example.com", "owner@example.com"];
    type Mail = {
      to: string;
      kind?: string;
      subject: string;
      text: string;
      replyTo?: string | null;
      idempotencyKey?: string | null;
      listUnsubscribeUrl?: string | null;
    };
    const stopLink = (recipientId: string) => `${APP_BASE_URL}/backend/api/v1/notification-recipient-confirmations/revoke?recipient=${recipientId}`;

    /** The senders as composition wires them, over this database, with a mailer that keeps what it was given. */
    const wire = (options: { sent: Mail[]; dailyEmailLimit?: number; configured?: string }) => {
      const configured = options.configured ?? CONFIGURED;
      const mailer = { send: async (message: Mail) => { options.sent.push(message); return { dispatched: true }; } };
      const env = { APP_BASE_URL };
      const recorder = buildNotificationDeliveryRecorder({ database, env, mailer, logger: createLogger("silent"), metrics: null });
      const usageLimits = { getNotificationEmailDailyLimit: async () => options.dailyEmailLimit ?? 100 } as unknown as UsageLimitPolicy;
      const admission = new NotificationDeliveryAdmissionService(new NotificationDeliveryOutcomeRepository(database.kysely), usageLimits);
      const policy = new NotificationRecipientPolicyService({
        enabled: true,
        states,
        sendConfirmation: async () => ({ dispatched: false }),
        revocationUrl: stopLink,
      });
      const fallback = buildNotificationAdministratorFallback({ database, env, recipientPolicy: policy });
      return {
        contact: new ContactSendActionHandler(
          mailer,
          { resolve: async () => ({ emails: [configured], webhook: null, agentId }) },
          undefined,
          undefined,
          undefined,
          admission,
          policy,
          recorder,
          fallback,
        ),
        notice: new EmailWebhookOperatorNotificationSink(
          mailer,
          { resolve: async () => ({ emails: [configured], webhook: null, agentId, via: "agent_setting", recipientsFromWorkspaceOwner: false }) },
          undefined,
          undefined,
          undefined,
          admission,
          policy,
          recorder,
          fallback,
        ),
      };
    };
    const contextFor = (requestId: string) => ({
      requestId, workspaceId, accountId, conversationId: noticeConversationId, idempotencyKey: `key-${requestId}`, attempt: 1, skillName: null,
    });
    const reservedEmails = async (requestId: string) => (await database.query<{ reserved_email_count: number }>(
      "SELECT reserved_email_count FROM notification_delivery_outcomes WHERE request_id = $1",
      [requestId],
    )).map((row) => row.reserved_email_count);

    // Each test runs in a conversation of its own, so the per-conversation dispatch cap is one test's.
    let noticeConversationId = conversationId;

    beforeEach(async () => {
      noticeConversationId = randomUUID();
      await database.query("INSERT INTO conversations (id, workspace_id, agent_id) VALUES ($1, $2, $3)", [noticeConversationId, workspaceId, agentId]);
      await removeTestUsers();
      await database.query("UPDATE notification_recipient_confirmations SET undelivered_alert_sent_at = NULL WHERE workspace_id = $1", [workspaceId]);
      await addUser("owner@example.com", { role: "owner" });
      await addUser("admin@example.com", { role: "admin" });
      await grantWorkspaceRole(workspaceId, await addUser("granted@example.com", { role: "member" }), "admin");
      await addUser("bounced-admin@example.com", { role: "admin" });
      await suppress("bounced-admin@example.com");
      await addUser("unverified@example.com", { role: "admin", verified: false });
      await addUser("member@example.com", { role: "member" });
    });

    it("sends a contact request to the verified owners and admins instead, and the log reads skipped then sent", async () => {
      const sent: Mail[] = [];
      const requestId = randomUUID();
      const routeKey = (await database.query<{ public_route_key: string }>(
        "SELECT public_route_key FROM workspaces WHERE id = $1",
        [workspaceId],
      ))[0]?.public_route_key;

      const outcome = await wire({ sent }).contact.handle({ payload: { message: "Please call me", email: VISITOR }, context: contextFor(requestId) });

      expect(outcome).toEqual({ disposition: "partial", reason: "notification_recipient_unconfirmed" });
      expect(sent.map((mail) => mail.to).sort()).toEqual(ADMINISTRATORS);
      expect(sent.every((mail) => mail.kind === "contact_notification" && mail.replyTo === VISITOR)).toBe(true);
      const opening = sent[0]?.text.split("\n")[0];
      expect(opening).toContain(CONFIGURED);
      expect(opening).toContain(`${APP_BASE_URL}/w/${routeKey}/agents/${agentId}`);
      expect((await rows()).map((row) => [row.recipient_email, row.outcome, row.kind])).toEqual([
        ["admin@example.com", "sent", "contact_request"],
        ["granted@example.com", "sent", "contact_request"],
        ["owner@example.com", "sent", "contact_request"],
        [CONFIGURED, "skipped_unconfirmed", "contact_request"],
      ]);
      expect(await reservedEmails(requestId)).toEqual([ADMINISTRATORS.length]);
    });

    it("sends an operator notice the same way", async () => {
      const sent: Mail[] = [];

      const outcome = await wire({ sent }).notice.deliver(
        { kind: "completion", workspaceId, conversationId: noticeConversationId, agentId, reason: "routine_complete", replyTo: VISITOR },
        contextFor(randomUUID()),
      );

      expect(outcome).toEqual({ disposition: "partial", reason: "notification_recipient_unconfirmed" });
      expect(sent.map((mail) => [mail.to, mail.kind]).sort()).toEqual(ADMINISTRATORS.map((to) => [to, "operator_notice"]));
      expect((await rows()).map((row) => [row.recipient_email, row.outcome, row.kind])).toEqual([
        ["admin@example.com", "sent", "completion"],
        ["granted@example.com", "sent", "completion"],
        ["owner@example.com", "sent", "completion"],
        [CONFIGURED, "skipped_unconfirmed", "completion"],
      ]);
    });

    it("gives each administrator's copy the one-click stop link for that administrator's own address", async () => {
      const sent: Mail[] = [];

      await wire({ sent }).contact.handle({ payload: { message: "Please call me" }, context: contextFor(randomUUID()) });

      expect(sent).toHaveLength(ADMINISTRATORS.length);
      for (const mail of sent) {
        const { recipientId } = await states.ensure(workspaceId, mail.to);
        expect(mail.listUnsubscribeUrl).toBe(stopLink(recipientId));
      }
    });

    it("sends the notice as usual when the configured address is an administrator's own login address", async () => {
      const sent: Mail[] = [];

      // A verified member's login address counts as confirmed, so it never needs the fallback.
      const outcome = await wire({ sent, configured: "owner@example.com" }).contact
        .handle({ payload: { message: "Please call me" }, context: contextFor(randomUUID()) });

      expect(outcome).toEqual({ disposition: "dispatched" });
      expect(sent.map((mail) => [mail.to, mail.kind])).toEqual([["owner@example.com", "contact_notification"]]);
      expect(sent[0]?.text.startsWith("This notification came to you")).toBe(false);
      expect((await rows()).map((row) => [row.recipient_email, row.outcome])).toEqual([["owner@example.com", "sent"]]);
    });

    it("sends no separate alert when the notice reached the administrators", async () => {
      const sent: Mail[] = [];

      await wire({ sent }).contact.handle({ payload: { message: "Please call me" }, context: contextFor(randomUUID()) });

      expect(sent.filter((mail) => mail.kind === "notification_alert")).toEqual([]);
    });

    it("repeats a retried request under the same keys, rows and reservation", async () => {
      const sent: Mail[] = [];
      const requestId = randomUUID();
      const senders = wire({ sent });

      await senders.contact.handle({ payload: { message: "Please call me" }, context: contextFor(requestId) });
      const firstKeys = sent.map((mail) => mail.idempotencyKey);
      await senders.contact.handle({ payload: { message: "Please call me" }, context: { ...contextFor(requestId), attempt: 2 } });

      expect(sent.slice(firstKeys.length).map((mail) => mail.idempotencyKey)).toEqual(firstKeys);
      expect(new Set(firstKeys).size).toBe(ADMINISTRATORS.length);
      expect(await rows()).toHaveLength(ADMINISTRATORS.length + 1);
      expect(await reservedEmails(requestId)).toEqual([ADMINISTRATORS.length]);
    });

    it("sends nothing to the administrators past the daily email cap, and alerts them as before", async () => {
      const sent: Mail[] = [];

      const outcome = await wire({ sent, dailyEmailLimit: 1 }).contact
        .handle({ payload: { message: "Please call me" }, context: contextFor(randomUUID()) })
        .catch((error: unknown) => error);

      expect(outcome).toMatchObject({ name: "ActionDispatchSkippedError", reason: "workspace_daily_email_cap" });
      expect(sent.filter((mail) => mail.kind === "contact_notification")).toEqual([]);
      expect(sent.filter((mail) => mail.kind === "notification_alert").map((mail) => mail.to).sort()).toEqual(ADMINISTRATORS);
      expect((await rows()).map((row) => [row.recipient_email, row.outcome])).toEqual([[CONFIGURED, "skipped_unconfirmed"]]);
    });
  });
});
