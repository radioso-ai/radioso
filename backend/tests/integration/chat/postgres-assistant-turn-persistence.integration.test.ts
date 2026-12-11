import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { AccountRepository } from "../../../src/db/repositories/accountRepository.js";
import { ConversationRepository, type ConversationRecord } from "../../../src/db/repositories/conversationRepository.js";
import { ConversationOwnershipRepository } from "../../../src/db/repositories/conversationOwnershipRepository.js";
import { RoutineStateRepository } from "../../../src/db/repositories/routineStateRepository.js";
import { WorkspaceRepository } from "../../../src/db/repositories/workspaceRepository.js";
import type { WorkspaceRecord } from "../../../src/modules/settings/contracts/workspaceRecord.js";
import { ConversationActivityRepository } from "../../../src/db/repositories/conversationActivityRepository.js";
import { MessageRepository } from "../../../src/db/repositories/messageRepository.js";
import { PostgresAssistantTurnPersistence } from "../../../src/modules/chat/infra/postgresAssistantTurnPersistence.js";
import { conversationSummaryRefreshRequest } from "../../../src/modules/chat/services/summary/conversationSummaryRefreshJob.js";
import { BackgroundJobRepository } from "../../../src/db/repositories/backgroundJobRepository.js";
import { DefaultBackgroundJobQueue, type BackgroundJobWakePort } from "../../../src/shared/background-jobs/index.js";
import { projectVisitorRequestFacts, resolveContextForTurn } from "../../../src/modules/context-variables/public.js";
import { Database } from "../../../src/shared/infra/database.js";
import { runAllTestMigrations } from "../../support/databaseMigrations.js";
import { postgresWorkspaceEventRecorder } from "../../../src/db/repositories/workspaceEventLogRepository.js";

const integrationDatabaseUrl = process.env.INTEGRATION_DATABASE_URL;

const canReachIntegrationDatabase = async (databaseUrl?: string): Promise<boolean> => {
  if (!databaseUrl) {
    return false;
  }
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

const hasReachableIntegrationDatabase = await canReachIntegrationDatabase(integrationDatabaseUrl);
const describeIfDatabase = hasReachableIntegrationDatabase ? describe : describe.skip;

describeIfDatabase("PostgresAssistantTurnPersistence Kysely integration", () => {
  let database: Database;
  let accounts: AccountRepository;
  let workspaces: WorkspaceRepository;
  let conversations: ConversationRepository;
  let persistence: PostgresAssistantTurnPersistence;
  const createdAccountIds = new Set<string>();
  const createdSessionIds = new Set<string>();

  const clearFixtures = async (): Promise<void> => {
    const sessionIds = [...createdSessionIds];
    if (sessionIds.length > 0) {
      await database.query("DELETE FROM background_jobs WHERE idempotency_key = ANY($1::text[])", [sessionIds]);
      await database.query("DELETE FROM clarification_states WHERE session_id = ANY($1::uuid[])", [sessionIds]);
      await database.query("DELETE FROM routine_states WHERE session_id = ANY($1::uuid[])", [sessionIds]);
    }

    const accountIds = [...createdAccountIds];
    if (accountIds.length > 0) {
      await database.query("DELETE FROM accounts WHERE id = ANY($1::uuid[])", [accountIds]);
    }

    createdAccountIds.clear();
    createdSessionIds.clear();
  };

  const seedConversation = async (): Promise<{
    accountId: string;
    workspace: WorkspaceRecord;
    conversation: ConversationRecord;
  }> => {
    const account = await accounts.create({
      name: "Turn Persistence Test",
      email: `turn-persistence-${randomUUID()}@example.com`,
      passwordHash: "hash",
    });
    const workspace = await workspaces.create(account.id, "Turn Persistence Workspace");
    const conversation = await conversations.create({ workspaceId: workspace.id });
    createdAccountIds.add(account.id);
    createdSessionIds.add(conversation.id);
    return { accountId: account.id, workspace, conversation };
  };

  beforeAll(async () => {
    database = new Database(integrationDatabaseUrl!);
    await runAllTestMigrations(database);
    accounts = new AccountRepository(database.kysely);
    workspaces = new WorkspaceRepository(database.kysely);
    conversations = new ConversationRepository(database.kysely, postgresWorkspaceEventRecorder);
    persistence = new PostgresAssistantTurnPersistence(database.kysely, new ConversationActivityRepository(database.kysely), postgresWorkspaceEventRecorder, 60_000);
  });

  afterAll(async () => {
    await clearFixtures();
    await database.close();
  });

  beforeEach(async () => {
    await clearFixtures();
  });

  afterEach(async () => {
    await clearFixtures();
  });

  it("persists routine attempts in the transactional routine state path", async () => {
    const { workspace, conversation } = await seedConversation();
    const sessionId = conversation.id;
    const assistantMessageId = randomUUID();
    const executionId = randomUUID();
    const startedMessageId = randomUUID();

    const { message } = await persistence.completeAssistantTurn({
      workspaceId: workspace.id,
      conversationId: conversation.id,
      assistantMessage: {
        id: assistantMessageId,
        conversationId: conversation.id,
        workspaceId: workspace.id,
        role: "assistant",
        content: "Saved.",
        grounding: {
          verdict: "degraded",
          claimCount: 2,
          sourcedClaimCount: 1,
          unsourcedClaimCount: 1,
          invalidSourceCount: 0,
        },
      },
      auditEvent: {
        eventType: "chat.answer",
        eventStatus: "success",
        workspaceId: workspace.id,
        metadata: {},
      },
      routineStateTransition: {
        kind: "save",
        state: {
          sessionId,
          routineId: "routine_1",
          executionId,
          startedMessageId,
          path: ["ask_email", "ask_message"],
          variables: { email: "alex@example.com" },
          attempts: { ask_email: 1, ask_message: 2 },
          reaskCount: 2,
          status: "active",
        },
      },
    });

    expect(message.id).toBe(assistantMessageId);
    expect(message.grounding).toEqual({
      verdict: "degraded",
      claimCount: 2,
      sourcedClaimCount: 1,
      unsourcedClaimCount: 1,
      invalidSourceCount: 0,
    });

    const savedState = await database.queryOne<{
      status: string;
      attempts: unknown;
      reask_count: number;
      path: string[];
      variables: unknown;
      expires_at: Date | null;
      execution_id: string | null;
      started_message_id: string | null;
      started_execution_id: string | null;
    }>(
      "SELECT status, attempts, reask_count, path, variables, expires_at, execution_id, started_message_id, started_execution_id FROM routine_states WHERE session_id = $1",
      [sessionId],
    );
    expect(savedState).toMatchObject({
      status: "active",
      attempts: { ask_email: 1, ask_message: 2 },
      reask_count: 2,
      path: ["ask_email", "ask_message"],
      variables: { email: "alex@example.com" },
      execution_id: executionId,
      started_message_id: startedMessageId,
      started_execution_id: executionId,
    });
    // active (not suspended) state gets a TTL-derived expiry, never null
    expect(savedState.expires_at).toBeInstanceOf(Date);
  });

  it("keeps an old-revision execution anchor unknown, then stores a new execution's anchor", async () => {
    const { conversation } = await seedConversation();
    const store = new RoutineStateRepository(database.kysely, 60_000);
    const previousExecutionId = randomUUID();
    const oldRevisionExecutionId = randomUUID();
    const nextExecutionId = randomUUID();
    const firstAnchor = randomUUID();
    const nextAnchor = randomUUID();
    await store.save({
      sessionId: conversation.id,
      routineId: "routine_1",
      executionId: previousExecutionId,
      startedMessageId: firstAnchor,
      path: ["ask_contact"],
      variables: {},
      status: "active",
    });
    await expect(store.loadActive({ sessionId: conversation.id })).resolves.toMatchObject({
      executionId: previousExecutionId,
      startedMessageId: firstAnchor,
    });

    await database.query(
      `INSERT INTO routine_states (session_id, routine_id, execution_id, path, variables, attempts, reask_count, status, expires_at, updated_at)
       VALUES ($1, 'routine_1', $2, ARRAY['ask_again'], '{}'::jsonb, '{}'::jsonb, 0, 'active', now() + interval '1 hour', now())
       ON CONFLICT (session_id) DO UPDATE SET execution_id = EXCLUDED.execution_id, path = EXCLUDED.path, updated_at = now()`,
      [conversation.id, oldRevisionExecutionId],
    );

    const oldRevisionState = await store.loadActive({ sessionId: conversation.id });
    expect(oldRevisionState?.executionId).toBe(oldRevisionExecutionId);
    expect(oldRevisionState).not.toHaveProperty("startedMessageId");

    await store.save({
      sessionId: conversation.id,
      routineId: "routine_1",
      executionId: nextExecutionId,
      startedMessageId: nextAnchor,
      path: ["ask_contact"],
      variables: {},
      status: "active",
    });

    await expect(store.loadActive({ sessionId: conversation.id })).resolves.toMatchObject({
      executionId: nextExecutionId,
      startedMessageId: nextAnchor,
    });
  });

  it("round-trips the re-ask count through the routine state repository", async () => {
    const { conversation } = await seedConversation();
    const store = new RoutineStateRepository(database.kysely, 60_000);
    const base = {
      sessionId: conversation.id,
      routineId: "routine_1",
      path: ["ask_contact"],
      variables: {},
      status: "active" as const,
    };

    await store.save({ ...base, reaskCount: 3 });
    await expect(store.loadActive({ sessionId: conversation.id })).resolves.toMatchObject({ reaskCount: 3 });

    await store.save(base);
    const reset = await store.loadActive({ sessionId: conversation.id });
    expect(reset).not.toHaveProperty("reaskCount");
  });

  it("applies clarification transitions inside the assistant turn transaction", async () => {
    const { workspace, conversation } = await seedConversation();
    const sessionId = conversation.id;
    const assistantMessageId = randomUUID();

    await persistence.completeAssistantTurn({
      workspaceId: workspace.id,
      conversationId: conversation.id,
      assistantMessage: {
        id: assistantMessageId,
        conversationId: conversation.id,
        workspaceId: workspace.id,
        role: "assistant",
        content: "Which one?",
      },
      auditEvent: {
        eventType: "chat.answer",
        eventStatus: "success",
        workspaceId: workspace.id,
        metadata: {},
      },
      clarificationTransition: {
        kind: "save",
        pending: {
          sessionId,
          source: "test_surface",
          originalQuery: "How do I upload a document via the REST API? Give me a curl example.",
          mode: "ask",
          candidates: [{ id: "a", label: "Alpha", confidence: 0.8, payload: { opaque: "a" } }],
          askedEventId: assistantMessageId,
          status: "pending",
          expiresAt: "2026-06-10T12:00:00.000Z",
        },
      },
    });

    const savedClarification = await database.queryOne<{
      source: string;
      original_query: string | null;
      mode: string;
      candidates: unknown;
      status: string;
    }>(
      "SELECT source, original_query, mode, candidates, status FROM clarification_states WHERE session_id = $1",
      [sessionId],
    );
    expect(savedClarification).toMatchObject({
      source: "test_surface",
      original_query: "How do I upload a document via the REST API? Give me a curl example.",
      mode: "ask",
      candidates: [{ id: "a", label: "Alpha", confidence: 0.8, payload: { opaque: "a" } }],
      status: "pending",
    });

    // The clarification row and the assistant message committed together (same turn txn).
    const savedMessage = await database.queryOne<{ id: string }>(
      "SELECT id FROM messages WHERE id = $1",
      [assistantMessageId],
    );
    expect(savedMessage.id).toBe(assistantMessageId);
  });

  // This transactional path — not `ClarificationStateRepository.clear` — is what
  // production runs, because the deferred store applies clarification transitions
  // inside the assistant-turn transaction. The two must agree on retention.
  it.each([
    { outcome: "declined" as const, retained: true },
    { outcome: "expired" as const, retained: true },
    { outcome: "resolved" as const, retained: false },
  ])("a $outcome clear leaves the original query retained=$retained", async ({ outcome, retained }) => {
    const { workspace, conversation } = await seedConversation();
    const sessionId = conversation.id;
    const originalQuery = "How do I upload a document via the REST API?";

    const completeTurn = (transition: unknown) =>
      persistence.completeAssistantTurn({
        workspaceId: workspace.id,
        conversationId: conversation.id,
        assistantMessage: {
          id: randomUUID(),
          conversationId: conversation.id,
          workspaceId: workspace.id,
          role: "assistant",
          content: "...",
        },
        auditEvent: {
          eventType: "chat.answer",
          eventStatus: "success",
          workspaceId: workspace.id,
          metadata: {},
        },
        clarificationTransition: transition as never,
      });

    await completeTurn({
      kind: "save",
      pending: {
        sessionId,
        source: "retrieval_sense",
        originalQuery,
        mode: "ask",
        candidates: [{ id: "a", label: "Alpha", confidence: 0.8, payload: {} }],
        askedEventId: randomUUID(),
        status: "pending",
        expiresAt: "2099-01-01T00:00:00.000Z",
      },
    });

    await completeTurn({ kind: "clear", sessionId, outcome });

    const row = await database.queryOne<{ status: string; original_query: string | null }>(
      "SELECT status, original_query FROM clarification_states WHERE session_id = $1",
      [sessionId],
    );
    expect(row.status).toBe(outcome);
    expect(row.original_query).toBe(retained ? originalQuery : null);
  });

  it("requests ownership handoff and records ownership audit inside the assistant turn transaction", async () => {
    const { workspace, conversation } = await seedConversation();
    const assistantMessageId = randomUUID();

    await persistence.completeAssistantTurn({
      workspaceId: workspace.id,
      conversationId: conversation.id,
      assistantMessage: {
        id: assistantMessageId,
        conversationId: conversation.id,
        workspaceId: workspace.id,
        role: "assistant",
        content: "A person will help you from here.",
      },
      auditEvent: {
        eventType: "chat.answer",
        eventStatus: "success",
        workspaceId: workspace.id,
        metadata: {},
      },
      ownershipHandoff: { reason: "routine_handoff", routineId: "routine_1", stepId: "handoff" },
      ownershipAuditEvent: {
        eventType: "hitl.ownership",
        eventStatus: "success",
        workspaceId: workspace.id,
        metadata: {
          action: "handoff_requested",
          conversationId: conversation.id,
          routineId: "routine_1",
          stepId: "handoff",
        },
      },
    });

    // Ownership handoff ran on the same transaction and committed.
    const ownership = new ConversationOwnershipRepository(database.kysely);
    const record = await ownership.load(conversation.id);
    expect(record).toMatchObject({
      conversationId: conversation.id,
      workspaceId: workspace.id,
      state: "human_owned",
      reason: "routine_handoff",
    });

    // Both the turn audit event and the ownership audit event were inserted.
    const auditCount = await database.queryOne<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM audit_events WHERE workspace_id = $1 AND event_type = ANY($2::text[])",
      [workspace.id, ["chat.answer", "hitl.ownership"]],
    );
    expect(Number(auditCount.count)).toBe(2);

    const ownershipAudit = await database.queryOne<{ event_type: string }>(
      "SELECT event_type FROM audit_events WHERE workspace_id = $1 AND event_type = 'hitl.ownership'",
      [workspace.id],
    );
    expect(ownershipAudit.event_type).toBe("hitl.ownership");
  });

  it("records the handoff a turn requests, dated after the reply that announced it, and none for a repeat", async () => {
    const { workspace, conversation } = await seedConversation();
    const handoffTurn = (content: string) => persistence.completeAssistantTurn({
      workspaceId: workspace.id,
      conversationId: conversation.id,
      assistantMessage: { conversationId: conversation.id, workspaceId: workspace.id, role: "assistant", content },
      auditEvent: { eventType: "chat.answer", eventStatus: "success", workspaceId: workspace.id, metadata: {} },
      ownershipHandoff: { reason: "retrieval_miss" },
    });

    const { message } = await handoffTurn("A person will help you from here.");
    await handoffTurn("Someone is on the way.");

    const activity = await database.query<{ kind: string; actor_user_id: string | null; detail: unknown; created_at: Date }>(
      "SELECT kind, actor_user_id, detail, created_at FROM conversation_activity WHERE conversation_id = $1",
      [conversation.id],
    );
    expect(activity).toEqual([{
      kind: "handoff_requested",
      actor_user_id: null,
      detail: { reason: "retrieval_miss" },
      created_at: expect.any(Date),
    }]);
    expect(activity[0].created_at.getTime()).toBeGreaterThanOrEqual(message.createdAt.getTime());
  });

  it("rolls the whole turn back, handoff included, when the handoff's activity cannot be recorded", async () => {
    const { workspace, conversation } = await seedConversation();
    const assistantMessageId = randomUUID();
    const failing = new PostgresAssistantTurnPersistence(database.kysely, {
      record: async () => { throw new Error("activity unavailable"); },
    }, postgresWorkspaceEventRecorder, 60_000);

    await expect(failing.completeAssistantTurn({
      workspaceId: workspace.id,
      conversationId: conversation.id,
      assistantMessage: {
        id: assistantMessageId,
        conversationId: conversation.id,
        workspaceId: workspace.id,
        role: "assistant",
        content: "A person will help you from here.",
      },
      auditEvent: { eventType: "chat.answer", eventStatus: "success", workspaceId: workspace.id, metadata: {} },
      ownershipHandoff: { reason: "routine_handoff" },
    })).rejects.toThrow("activity unavailable");

    await expect(new ConversationOwnershipRepository(database.kysely).load(conversation.id)).resolves.toBeNull();
    const messageCount = await database.queryOne<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM messages WHERE id = $1",
      [assistantMessageId],
    );
    expect(messageCount.count).toBe("0");
  });

  it("stores none of a turn, reply or audit event, whose commit fence refuses it", async () => {
    const { workspace, conversation } = await seedConversation();
    const assistantMessageId = randomUUID();

    await expect(persistence.completeAssistantTurn({
      workspaceId: workspace.id,
      conversationId: conversation.id,
      assistantMessage: {
        id: assistantMessageId,
        conversationId: conversation.id,
        workspaceId: workspace.id,
        role: "assistant",
        content: "A reply a newer input overtook.",
      },
      auditEvent: {
        eventType: "chat.answer",
        eventStatus: "success",
        workspaceId: workspace.id,
        metadata: { conversationId: conversation.id },
      },
      commitFence: () => {
        throw new Error("superseded while stored");
      },
    })).rejects.toThrow("superseded while stored");

    const stored = await database.queryOne<{ messages: string; audits: string }>(
      `SELECT
         (SELECT COUNT(*)::text FROM messages WHERE id = $1) AS messages,
         (SELECT COUNT(*)::text FROM audit_events WHERE metadata_json->>'conversationId' = $2) AS audits`,
      [assistantMessageId, conversation.id],
    );
    expect(stored).toEqual({ messages: "0", audits: "0" });
  });

  describe("discarding a replaced turn's user message", () => {
    const seedUserMessage = async () => {
      const seeded = await seedConversation();
      const userMessage = await new MessageRepository(database.kysely).create({
        conversationId: seeded.conversation.id,
        workspaceId: seeded.workspace.id,
        role: "user",
        content: "Do you have hatter?",
      });
      const cancelledEvent = (accountId: string) => ({
        accountId,
        workspaceId: seeded.workspace.id,
        eventType: "chat.answer",
        eventStatus: "cancelled" as const,
        metadata: { conversationId: seeded.conversation.id, userMessageId: userMessage.id, userMessageDiscarded: true },
      });
      return { ...seeded, userMessage, cancelledEvent };
    };

    const counts = async (messageId: string, conversationId: string) => database.queryOne<{ messages: string; audits: string }>(
      `SELECT
         (SELECT COUNT(*)::text FROM messages WHERE id = $1) AS messages,
         (SELECT COUNT(*)::text FROM audit_events
           WHERE metadata_json->>'conversationId' = $2 AND event_status = 'cancelled') AS audits`,
      [messageId, conversationId],
    );

    it("deletes the message and records the cancelled audit event together, once", async () => {
      const { accountId, workspace, conversation, userMessage, cancelledEvent } = await seedUserMessage();
      const discard = () => persistence.discardReplacedUserMessage({
        workspaceId: workspace.id,
        conversationId: conversation.id,
        messageId: userMessage.id,
        auditEvent: cancelledEvent(accountId),
      });

      await expect(discard()).resolves.toBe(true);
      await expect(counts(userMessage.id, conversation.id)).resolves.toEqual({ messages: "0", audits: "1" });
      // A message already gone records nothing more.
      await expect(discard()).resolves.toBe(false);
      await expect(counts(userMessage.id, conversation.id)).resolves.toEqual({ messages: "0", audits: "1" });
    });

    it("keeps the message when its cancelled audit event cannot be recorded", async () => {
      const { workspace, conversation, userMessage, cancelledEvent } = await seedUserMessage();

      // An account that does not exist fails the audit insert on its foreign key.
      await expect(persistence.discardReplacedUserMessage({
        workspaceId: workspace.id,
        conversationId: conversation.id,
        messageId: userMessage.id,
        auditEvent: cancelledEvent(randomUUID()),
      })).rejects.toThrow();

      await expect(counts(userMessage.id, conversation.id)).resolves.toEqual({ messages: "1", audits: "0" });
    });
  });

  describe("storing the heard part of a reply cut off mid-stream", () => {
    const seedCutTurn = async () => {
      const seeded = await seedConversation();
      const messages = new MessageRepository(database.kysely);
      await messages.create({ conversationId: seeded.conversation.id, workspaceId: seeded.workspace.id, role: "user", content: "When do you open?" });
      const assistantMessage = {
        id: randomUUID(),
        conversationId: seeded.conversation.id,
        workspaceId: seeded.workspace.id,
        role: "assistant" as const,
        content: "We open at **nine** on weekdays.",
        interruption: { heardCharacterCount: 30, spokenCharacterCount: 30, partial: true },
      };
      const cancelledEvent = (accountId: string) => ({
        accountId,
        workspaceId: seeded.workspace.id,
        eventType: "chat.answer",
        eventStatus: "cancelled" as const,
        metadata: { conversationId: seeded.conversation.id, assistantMessageId: assistantMessage.id, partialReplyStored: true },
      });
      return { ...seeded, messages, assistantMessage, cancelledEvent };
    };

    const cancelledAudits = async (conversationId: string) => (await database.queryOne<{ audits: string }>(
      `SELECT COUNT(*)::text AS audits FROM audit_events WHERE metadata_json->>'conversationId' = $1 AND event_status = 'cancelled'`,
      [conversationId],
    ))?.audits;

    it("stores the part marked cut short and its cancelled event together, after the caller's message", async () => {
      const { accountId, workspace, conversation, messages, assistantMessage, cancelledEvent } = await seedCutTurn();

      await persistence.storeCutReply({
        workspaceId: workspace.id,
        conversationId: conversation.id,
        assistantMessage,
        auditEvents: [cancelledEvent(accountId), { accountId, workspaceId: workspace.id, eventType: "voice.reply_interrupted", eventStatus: "success", metadata: { conversationId: conversation.id, assistantMessageId: assistantMessage.id } }],
      });

      const stored = await messages.listByConversationId(workspace.id, conversation.id);
      expect(stored.map((message) => [message.role, message.content])).toEqual([
        ["user", "When do you open?"],
        ["assistant", "We open at **nine** on weekdays."],
      ]);
      expect(stored[1]).toMatchObject({ id: assistantMessage.id, source: "ai_agent", interruption: { heardCharacterCount: 30, spokenCharacterCount: 30, partial: true } });
      await expect(cancelledAudits(conversation.id)).resolves.toBe("1");
      await expect(database.queryOne<{ audits: string }>(
        `SELECT COUNT(*)::text AS audits FROM audit_events WHERE metadata_json->>'assistantMessageId' = $1 AND event_type = 'voice.reply_interrupted'`,
        [assistantMessage.id],
      )).resolves.toEqual({ audits: "1" });
      // A later report that the caller heard less keeps the marker the part was stored with.
      await messages.markReplyInterrupted({ workspaceId: workspace.id, conversationId: conversation.id, messageId: assistantMessage.id, heardCharacterCount: 4, spokenCharacterCount: 30 });
      expect((await messages.findByIdAndWorkspaceId(workspace.id, assistantMessage.id))?.interruption).toEqual({ heardCharacterCount: 30, spokenCharacterCount: 30, partial: true });
    });

    it("stores no part when its cancelled event cannot be recorded", async () => {
      const { workspace, conversation, messages, assistantMessage, cancelledEvent } = await seedCutTurn();

      // An account that does not exist fails the audit insert on its foreign key.
      await expect(persistence.storeCutReply({
        workspaceId: workspace.id,
        conversationId: conversation.id,
        assistantMessage,
        auditEvents: [cancelledEvent(randomUUID())],
      })).rejects.toThrow();

      await expect(messages.findByIdAndWorkspaceId(workspace.id, assistantMessage.id)).resolves.toBeNull();
      await expect(cancelledAudits(conversation.id)).resolves.toBe("0");
    });
  });

  it("returns facts to a caller-owned transaction while leaving a later rollback silent and durable-state free", async () => {
    const { accountId, workspace, conversation } = await seedConversation();
    const assistantMessageId = randomUUID();
    let returnedFacts: Awaited<ReturnType<PostgresAssistantTurnPersistence["completeAssistantTurn"]>>["committedFacts"] | undefined;

    await expect(database.kysely.transaction().execute(async (transaction) => {
      const result = await persistence.completeAssistantTurn({
        workspaceId: workspace.id,
        accountId,
        conversationId: conversation.id,
        actions: [{ type: "contact.send", payload: { email: "visitor@example.com" } }],
        assistantMessage: {
          id: assistantMessageId,
          conversationId: conversation.id,
          workspaceId: workspace.id,
          role: "assistant",
          content: "This transaction will roll back.",
        },
        auditEvent: {
          eventType: "chat.answer",
          eventStatus: "success",
          workspaceId: workspace.id,
          metadata: {},
        },
        transaction,
      });
      returnedFacts = result.committedFacts;
      throw new Error("rollback requested");
    })).rejects.toThrow("rollback requested");

    expect(returnedFacts).toEqual({
      insertedActionTypes: ["contact.send"],
      decisionCreated: false,
      ownershipChanged: false,
    });
    const counts = await database.queryOne<{ messages: string; actions: string }>(
      `SELECT
         (SELECT COUNT(*)::text FROM messages WHERE id = $1) AS messages,
         (SELECT COUNT(*)::text FROM routine_action_requests WHERE conversation_id = $2) AS actions`,
      [assistantMessageId, conversation.id],
    );
    expect(counts).toEqual({ messages: "0", actions: "0" });
  });

  it("confirms only the exact request assessment with the assistant message in the committed turn transaction", async () => {
    const { workspace, conversation } = await seedConversation();
    const requestMessageId = randomUUID();
    const assistantMessageId = randomUUID();
    const laterAssistantMessageId = randomUUID();
    const assessmentId = randomUUID();
    await database.query("INSERT INTO messages(id, workspace_id, conversation_id, role, content) VALUES ($1, $2, $3, 'user', 'Question')", [requestMessageId, workspace.id, conversation.id]);
    await database.query(`INSERT INTO answer_coverage_assessments(id, workspace_id, conversation_id, request_message_id, originating_turn_id, contextualized_request, availability, coverage, reason, schema_version) VALUES ($1, $2, $3, $4, $4, 'Question', 'assessed', 'unanswered', 'insufficient_evidence', 1)`, [assessmentId, workspace.id, conversation.id, requestMessageId]);

    const complete = (assistantMessageId: string) => persistence.completeAssistantTurn({
      workspaceId: workspace.id,
      conversationId: conversation.id,
      answerCoverageRequestMessageId: requestMessageId,
      assistantMessage: { id: assistantMessageId, conversationId: conversation.id, workspaceId: workspace.id, role: "assistant", content: "The exact reply." },
      auditEvent: { eventType: "chat.answer", eventStatus: "success", workspaceId: workspace.id, metadata: {} },
    });
    await complete(assistantMessageId);
    await complete(laterAssistantMessageId);

    const row = await database.queryOne<{ assistant_message_id: string | null }>("SELECT assistant_message_id FROM answer_coverage_assessments WHERE id = $1", [assessmentId]);
    expect(row.assistant_message_id).toBe(assistantMessageId);
  });

  it("marks the visitor message of a turn whose routine holds a sensitive value, and drops a facet already extracted from it (#1543)", async () => {
    const { workspace, conversation } = await seedConversation();
    const visitorMessageId = randomUUID();
    const otherMessageId = randomUUID();
    await database.query(
      "INSERT INTO messages(id, workspace_id, conversation_id, role, content, metadata_json) VALUES ($1, $2, $3, 'user', 'I tore a ligament', '{\"channel\":\"web\"}'::jsonb), ($4, $2, $3, 'user', 'When do you open?', '{}'::jsonb)",
      [visitorMessageId, workspace.id, conversation.id, otherMessageId],
    );
    await database.query(
      "INSERT INTO message_facets(message_id, workspace_id, facet_text, prompt_version) VALUES ($1, $3, 'asks about an injury', 'v1'), ($2, $3, 'asks about opening hours', 'v1')",
      [visitorMessageId, otherMessageId, workspace.id],
    );

    await persistence.completeAssistantTurn({
      workspaceId: workspace.id,
      conversationId: conversation.id,
      sensitiveVisitorMessage: { id: visitorMessageId, sensitiveSlotKeys: ["injury"] },
      assistantMessage: { id: randomUUID(), conversationId: conversation.id, workspaceId: workspace.id, role: "assistant", content: "Noted." },
      auditEvent: { eventType: "chat.answer", eventStatus: "success", workspaceId: workspace.id, metadata: {} },
    });

    const messages = await database.query<{ id: string; metadata_json: Record<string, unknown> }>(
      "SELECT id, metadata_json FROM messages WHERE id = ANY($1::uuid[])",
      [[visitorMessageId, otherMessageId]],
    );
    expect(messages.find((row) => row.id === visitorMessageId)?.metadata_json).toEqual({ channel: "web", sensitiveSlotKeys: ["injury"] });
    expect(messages.find((row) => row.id === otherMessageId)?.metadata_json).toEqual({});
    const facets = await database.query<{ message_id: string }>("SELECT message_id FROM message_facets WHERE workspace_id = $1", [workspace.id]);
    expect(facets).toEqual([{ message_id: otherMessageId }]);
  });

  it("marks the visitor message a running routine took for its step, and drops a facet already extracted from it (#2029)", async () => {
    const { workspace, conversation } = await seedConversation();
    const stepReplyId = randomUUID();
    const questionId = randomUUID();
    await database.query(
      "INSERT INTO messages(id, workspace_id, conversation_id, role, content, metadata_json) VALUES ($1, $2, $3, 'user', 'sam@visitor.example', '{\"channel\":\"web\"}'::jsonb), ($4, $2, $3, 'user', 'Can I book a trial lesson?', '{}'::jsonb)",
      [stepReplyId, workspace.id, conversation.id, questionId],
    );
    await database.query(
      "INSERT INTO message_facets(message_id, workspace_id, facet_text, prompt_version) VALUES ($1, $3, 'gives an email address', 'v1'), ($2, $3, 'asks to book a trial lesson', 'v1')",
      [stepReplyId, questionId, workspace.id],
    );

    await persistence.completeAssistantTurn({
      workspaceId: workspace.id,
      conversationId: conversation.id,
      routineStepReplyMessageId: stepReplyId,
      assistantMessage: { id: randomUUID(), conversationId: conversation.id, workspaceId: workspace.id, role: "assistant", content: "Thanks. Which day suits you?" },
      auditEvent: { eventType: "chat.answer", eventStatus: "success", workspaceId: workspace.id, metadata: {} },
    });

    const messages = await database.query<{ id: string; metadata_json: Record<string, unknown> }>(
      "SELECT id, metadata_json FROM messages WHERE id = ANY($1::uuid[])",
      [[stepReplyId, questionId]],
    );
    expect(messages.find((row) => row.id === stepReplyId)?.metadata_json).toEqual({ channel: "web", routineStepReply: true });
    expect(messages.find((row) => row.id === questionId)?.metadata_json).toEqual({});
    const facets = await database.query<{ message_id: string }>("SELECT message_id FROM message_facets WHERE workspace_id = $1", [workspace.id]);
    expect(facets).toEqual([{ message_id: questionId }]);
  });

  it("rolls back assessment confirmation with the cancelled caller-owned assistant turn", async () => {
    const { workspace, conversation } = await seedConversation();
    const requestMessageId = randomUUID();
    const assistantMessageId = randomUUID();
    const assessmentId = randomUUID();
    await database.query("INSERT INTO messages(id, workspace_id, conversation_id, role, content) VALUES ($1, $2, $3, 'user', 'Question')", [requestMessageId, workspace.id, conversation.id]);
    await database.query(`INSERT INTO answer_coverage_assessments(id, workspace_id, conversation_id, request_message_id, originating_turn_id, contextualized_request, availability, coverage, reason, schema_version) VALUES ($1, $2, $3, $4, $4, 'Question', 'assessed', 'unanswered', 'insufficient_evidence', 1)`, [assessmentId, workspace.id, conversation.id, requestMessageId]);

    await expect(database.kysely.transaction().execute(async (transaction) => {
      await persistence.completeAssistantTurn({
        workspaceId: workspace.id,
        conversationId: conversation.id,
        answerCoverageRequestMessageId: requestMessageId,
        assistantMessage: { id: assistantMessageId, conversationId: conversation.id, workspaceId: workspace.id, role: "assistant", content: "Cancelled before commit." },
        auditEvent: { eventType: "chat.answer", eventStatus: "success", workspaceId: workspace.id, metadata: {} },
        transaction,
      });
      throw new Error("cancelled");
    })).rejects.toThrow("cancelled");

    const row = await database.queryOne<{ assistant_message_id: string | null }>("SELECT assistant_message_id FROM answer_coverage_assessments WHERE id = $1", [assessmentId]);
    expect(row.assistant_message_id).toBeNull();
    const messageCount = await database.queryOne<{ count: string }>("SELECT COUNT(*)::text AS count FROM messages WHERE id = $1", [assistantMessageId]);
    expect(messageCount.count).toBe("0");
  });

  it("returns exact committed facts without translating them into product invalidations", async () => {
    const { accountId, workspace, conversation } = await seedConversation();
    const assistantMessageId = randomUUID();
    const result = await persistence.completeAssistantTurn({
      workspaceId: workspace.id,
      accountId,
      conversationId: conversation.id,
      actions: [{ type: "contact.send", payload: { email: "visitor@example.com" } }],
      ownershipHandoff: { reason: "needs_operator" },
      pendingDecisionTransition: {
        handle: `decision_${randomUUID()}`,
        conversationId: conversation.id,
        sessionId: conversation.id,
        workspaceId: workspace.id,
        agentId: randomUUID(),
        routineId: "routine_1",
        stepId: "approval",
        reason: "Needs review",
        options: [{ id: "approve", label: "Approve" }],
        deciderScope: { kind: "workspace_member" },
        contentHash: `sha256:${randomUUID()}`,
        deadline: null,
      },
      assistantMessage: {
        id: assistantMessageId,
        conversationId: conversation.id,
        workspaceId: workspace.id,
        role: "assistant",
        content: "I have handed this to an operator.",
      },
      auditEvent: {
        eventType: "chat.answer",
        eventStatus: "success",
        workspaceId: workspace.id,
        metadata: {},
      },
    });

    expect(result.committedFacts).toEqual({
      insertedActionTypes: ["contact.send"],
      decisionCreated: true,
      ownershipChanged: true,
    });
    expect(result).not.toHaveProperty("postCommitReceipt");
  });

  it("queues a completion notice with the turn and leaves the conversation with the agent", async () => {
    const { workspace, conversation } = await seedConversation();

    const result = await persistence.completeAssistantTurn({
      workspaceId: workspace.id,
      conversationId: conversation.id,
      actions: [{
        type: "completion.notify",
        payload: {
          conversationId: conversation.id,
          workspaceId: workspace.id,
          reason: "routine_completed",
          routineId: "routine_1",
          stepId: "booked",
          collected: { name: "Ada" },
          notice: { subject: "New booking: {{slot.name}}" },
        },
        skillName: "notify_bookings",
      }],
      assistantMessage: {
        conversationId: conversation.id,
        workspaceId: workspace.id,
        role: "assistant",
        content: "Your request is in. Is there anything else I can help you with?",
      },
      auditEvent: { eventType: "chat.answer", eventStatus: "success", workspaceId: workspace.id, metadata: {} },
    });

    expect(result.committedFacts).toEqual({
      insertedActionTypes: ["completion.notify"],
      decisionCreated: false,
      ownershipChanged: false,
    });
    expect(await new ConversationOwnershipRepository(database.kysely).load(conversation.id)).toBeNull();
    const queued = await database.queryOne<{ type: string; payload: Record<string, unknown>; skill_name: string | null }>(
      "SELECT type, payload, skill_name FROM routine_action_requests WHERE conversation_id = $1",
      [conversation.id],
    );
    expect(queued).toMatchObject({
      type: "completion.notify",
      payload: { notice: { subject: "New booking: {{slot.name}}" } },
      skill_name: "notify_bookings",
    });
  });

  it("does not report a duplicate contact action as newly inserted", async () => {
    const { accountId, workspace, conversation } = await seedConversation();
    const action = { type: "contact.send", payload: { email: "visitor@example.com" } };
    const complete = (messageId: string) => persistence.completeAssistantTurn({
      workspaceId: workspace.id,
      accountId,
      conversationId: conversation.id,
      actions: [action],
      assistantMessage: {
        id: messageId,
        conversationId: conversation.id,
        workspaceId: workspace.id,
        role: "assistant",
        content: "Contact requested.",
      },
      auditEvent: {
        eventType: "chat.answer",
        eventStatus: "success",
        workspaceId: workspace.id,
        metadata: {},
      },
    });

    const first = await complete(randomUUID());
    const duplicate = await complete(randomUUID());

    expect(first.committedFacts.insertedActionTypes).toEqual(["contact.send"]);
    expect(duplicate.committedFacts.insertedActionTypes).toEqual([]);
  });

  // This transactional raw INSERT is the second write path for assistant turns
  // (MessageRepository.create is the other). A column wired on only one of them is
  // NULL for half the traffic, so the persister gets its own assertion.
  it("persists total_latency_ms from the assistant message payload", async () => {
    const { workspace, conversation } = await seedConversation();
    const assistantMessageId = randomUUID();

    await persistence.completeAssistantTurn({
      workspaceId: workspace.id,
      conversationId: conversation.id,
      assistantMessage: {
        id: assistantMessageId,
        conversationId: conversation.id,
        workspaceId: workspace.id,
        role: "assistant",
        content: "Timed answer.",
        totalLatencyMs: 2450,
      },
      auditEvent: {
        eventType: "chat.answer",
        eventStatus: "success",
        workspaceId: workspace.id,
        metadata: {},
      },
    });

    const stored = await database.queryOne<{ total_latency_ms: number | null }>(
      "SELECT total_latency_ms FROM messages WHERE id = $1",
      [assistantMessageId],
    );
    expect(stored.total_latency_ms).toBe(2450);
  });

  it("leaves total_latency_ms null when the turn payload carries no latency", async () => {
    const { workspace, conversation } = await seedConversation();
    const assistantMessageId = randomUUID();

    await persistence.completeAssistantTurn({
      workspaceId: workspace.id,
      conversationId: conversation.id,
      assistantMessage: {
        id: assistantMessageId,
        conversationId: conversation.id,
        workspaceId: workspace.id,
        role: "assistant",
        content: "Untimed answer.",
      },
      auditEvent: {
        eventType: "chat.answer",
        eventStatus: "success",
        workspaceId: workspace.id,
        metadata: {},
      },
    });

    const stored = await database.queryOne<{ total_latency_ms: number | null }>(
      "SELECT total_latency_ms FROM messages WHERE id = $1",
      [assistantMessageId],
    );
    expect(stored.total_latency_ms).toBeNull();
  });

  // The action-outbox drain push (contact-outbox fix): the push must fire only after
  // the turn's own transaction has actually committed, never before or instead of it.
  it("requests an action drain push only after the turn transaction that enqueued the action commits", async () => {
    const { workspace, conversation } = await seedConversation();
    const assistantMessageId = randomUUID();
    const calls: string[] = [];
    const actionDrainDispatcher = {
      requestDrain: async () => {
        // At push time the enqueued row must already be visible to a fresh read —
        // proof the push happened after commit, not merely after the in-process
        // await resolved.
        const row = await database.queryOne<{ status: string }>(
          "SELECT status FROM routine_action_requests WHERE conversation_id = $1",
          [conversation.id],
        );
        calls.push(`requestDrain:${row.status}`);
      },
    };
    const persistenceWithPush = new PostgresAssistantTurnPersistence(database.kysely, new ConversationActivityRepository(database.kysely), postgresWorkspaceEventRecorder, 60_000, undefined, actionDrainDispatcher);

    await persistenceWithPush.completeAssistantTurn({
      workspaceId: workspace.id,
      conversationId: conversation.id,
      actions: [{ type: "contact.send", payload: { email: "visitor@example.com", message: "hi" } }],
      assistantMessage: {
        id: assistantMessageId,
        conversationId: conversation.id,
        workspaceId: workspace.id,
        role: "assistant",
        content: "Sent.",
      },
      auditEvent: {
        eventType: "chat.answer",
        eventStatus: "success",
        workspaceId: workspace.id,
        metadata: {},
      },
    });

    expect(calls).toEqual(["requestDrain:pending"]);

    const enqueued = await database.queryOne<{ type: string; workspace_id: string }>(
      "SELECT type, workspace_id FROM routine_action_requests WHERE conversation_id = $1",
      [conversation.id],
    );
    expect(enqueued).toMatchObject({ type: "contact.send", workspace_id: workspace.id });
  });

  it("does not request an action drain push when the turn enqueued no actions", async () => {
    const { workspace, conversation } = await seedConversation();
    const assistantMessageId = randomUUID();
    const requestDrain = { called: 0 };
    const actionDrainDispatcher = { requestDrain: async () => { requestDrain.called += 1; } };
    const persistenceWithPush = new PostgresAssistantTurnPersistence(database.kysely, new ConversationActivityRepository(database.kysely), postgresWorkspaceEventRecorder, 60_000, undefined, actionDrainDispatcher);

    await persistenceWithPush.completeAssistantTurn({
      workspaceId: workspace.id,
      conversationId: conversation.id,
      assistantMessage: {
        id: assistantMessageId,
        conversationId: conversation.id,
        workspaceId: workspace.id,
        role: "assistant",
        content: "No action this turn.",
      },
      auditEvent: {
        eventType: "chat.answer",
        eventStatus: "success",
        workspaceId: workspace.id,
        metadata: {},
      },
    });

    expect(requestDrain.called).toBe(0);
  });

  it("still returns the completed turn when the push itself fails (best-effort, never fails the turn)", async () => {
    const { workspace, conversation } = await seedConversation();
    const assistantMessageId = randomUUID();
    const actionDrainDispatcher = {
      requestDrain: async () => {
        throw new Error("cloud tasks unreachable");
      },
    };
    const persistenceWithPush = new PostgresAssistantTurnPersistence(database.kysely, new ConversationActivityRepository(database.kysely), postgresWorkspaceEventRecorder, 60_000, undefined, actionDrainDispatcher);

    const { message } = await persistenceWithPush.completeAssistantTurn({
      workspaceId: workspace.id,
      conversationId: conversation.id,
      actions: [{ type: "contact.send", payload: { email: "visitor@example.com" } }],
      assistantMessage: {
        id: assistantMessageId,
        conversationId: conversation.id,
        workspaceId: workspace.id,
        role: "assistant",
        content: "Sent.",
      },
      auditEvent: {
        eventType: "chat.answer",
        eventStatus: "success",
        workspaceId: workspace.id,
        metadata: {},
      },
    });

    expect(message.id).toBe(assistantMessageId);
    // The row is still durable even though the push failed — the interval poller /
    // recovery sweep remain the safety net.
    const enqueued = await database.queryOne<{ status: string }>(
      "SELECT status FROM routine_action_requests WHERE conversation_id = $1",
      [conversation.id],
    );
    expect(enqueued.status).toBe("pending");
  });

  // FR-031: clientIp and userAgent must never reach messages.metadata_json, even though
  // they live on the conversation's persisted request_context. This exercises the same
  // narrowing (projectVisitorRequestFacts) and framing (resolveContextForTurn) the chat
  // turn lifecycle calls, then round-trips the resulting snapshot through the real
  // Postgres assistant-turn persistence path used in production.
  it("persists visitor_request in metadata_json without the conversation's clientIp or userAgent", async () => {
    const account = await accounts.create({
      name: "Visitor Request Persistence Test",
      email: `visitor-request-persistence-${randomUUID()}@example.com`,
      passwordHash: "hash",
    });
    const workspace = await workspaces.create(account.id, "Visitor Request Persistence Workspace");
    const fakeClientIp = "203.0.113.77";
    const fakeUserAgent = "IntegrationTestAgent/1.0 (do-not-leak-fingerprint)";
    const conversation = await conversations.create({
      workspaceId: workspace.id,
      requestContext: {
        clientIp: fakeClientIp,
        country: "DE",
        region: "BE",
        city: "Berlin",
        userAgent: fakeUserAgent,
        acceptLanguage: "de-DE,de;q=0.9",
        observedVia: "edge_proof",
      },
      entryPageUrl: "https://shop.example/checkout",
      entryReferrer: "https://partner.example",
    });
    createdAccountIds.add(account.id);
    createdSessionIds.add(conversation.id);
    const assistantMessageId = randomUUID();

    const facts = projectVisitorRequestFacts({
      requestContext: conversation.requestContext,
      entryPageUrl: conversation.entryPageUrl,
      entryReferrer: conversation.entryReferrer ?? null,
    });
    const resolvedContext = resolveContextForTurn(null, [], facts);

    await persistence.completeAssistantTurn({
      workspaceId: workspace.id,
      conversationId: conversation.id,
      assistantMessage: {
        id: assistantMessageId,
        conversationId: conversation.id,
        workspaceId: workspace.id,
        role: "assistant",
        content: "Shipping to the EU takes 3-5 days.",
        metadata: { contextVariables: resolvedContext.snapshot },
      },
      auditEvent: {
        eventType: "chat.answer",
        eventStatus: "success",
        workspaceId: workspace.id,
        metadata: {},
      },
    });

    const stored = await database.queryOne<{ metadata_json: Record<string, unknown> }>(
      "SELECT metadata_json FROM messages WHERE id = $1",
      [assistantMessageId],
    );
    const serialized = JSON.stringify(stored.metadata_json);

    expect((stored.metadata_json.contextVariables as Record<string, unknown>).visitor_request).toEqual({
      country: "DE",
      region: "BE",
      city: "Berlin",
      language: "de",
      referrer: "https://partner.example",
      entryPageUrl: "https://shop.example/checkout",
    });
    expect(serialized).not.toContain(fakeClientIp);
    expect(serialized).not.toContain(fakeUserAgent);
    expect(serialized).not.toContain("de-DE,de;q=0.9");
  });

  describe("background jobs the turn hands to the worker", () => {
    const turnWithJobs = (input: { workspaceId: string; conversationId: string; assistantMessageId: string }) => ({
      workspaceId: input.workspaceId,
      conversationId: input.conversationId,
      assistantMessage: {
        id: input.assistantMessageId,
        conversationId: input.conversationId,
        workspaceId: input.workspaceId,
        role: "assistant" as const,
        content: "Saved.",
      },
      auditEvent: { eventType: "chat.answer", eventStatus: "success" as const, workspaceId: input.workspaceId, metadata: {} },
      backgroundJobs: [conversationSummaryRefreshRequest({ workspaceId: input.workspaceId, conversationId: input.conversationId })],
    });

    const summaryJobsFor = (conversationId: string) =>
      database.query<{ kind: string; status: string; payload: unknown }>(
        "SELECT kind, status, payload FROM background_jobs WHERE idempotency_key = $1",
        [conversationId],
      );

    const persistenceWithQueue = (wake: BackgroundJobWakePort["requestDrain"]) =>
      new PostgresAssistantTurnPersistence(
        database.kysely,
        new ConversationActivityRepository(database.kysely),
        postgresWorkspaceEventRecorder, 60_000,
        undefined,
        undefined,
        undefined,
        new DefaultBackgroundJobQueue({
          writer: new BackgroundJobRepository(database.kysely),
          wake: { requestDrain: wake },
          logger: { warn: vi.fn() },
        }),
      );

    it("writes the jobs in the turn's commit and returns the wake for after that commit", async () => {
      const { workspace, conversation } = await seedConversation();
      const wake = vi.fn(async () => {});

      const receipt = await persistenceWithQueue(wake).completeAssistantTurn(
        turnWithJobs({ workspaceId: workspace.id, conversationId: conversation.id, assistantMessageId: randomUUID() }),
      );

      expect(await summaryJobsFor(conversation.id)).toEqual([{
        kind: "conversation.summary_refresh",
        status: "pending",
        payload: { workspaceId: workspace.id, conversationId: conversation.id },
      }]);
      expect(wake).not.toHaveBeenCalled();
      receipt.afterCommit?.();
      expect(wake).toHaveBeenCalledOnce();
    });

    it("leaves no job and no wake behind when the turn rolls back", async () => {
      const { workspace, conversation } = await seedConversation();
      const wake = vi.fn(async () => {});

      await expect(persistenceWithQueue(wake).completeAssistantTurn({
        ...turnWithJobs({ workspaceId: workspace.id, conversationId: conversation.id, assistantMessageId: randomUUID() }),
        commitFence: () => {
          throw new Error("superseded by a newer turn");
        },
      })).rejects.toThrow("superseded by a newer turn");

      expect(await summaryJobsFor(conversation.id)).toEqual([]);
      expect(wake).not.toHaveBeenCalled();
    });

    it("folds a second turn's refresh into the one still waiting, with no second wake", async () => {
      const { workspace, conversation } = await seedConversation();
      const persistenceWithJobs = persistenceWithQueue(vi.fn(async () => {}));

      const receipts = [];
      for (let turn = 0; turn < 2; turn += 1) {
        receipts.push(await persistenceWithJobs.completeAssistantTurn(
          turnWithJobs({ workspaceId: workspace.id, conversationId: conversation.id, assistantMessageId: randomUUID() }),
        ));
      }

      expect(await summaryJobsFor(conversation.id)).toHaveLength(1);
      expect(receipts.map((receipt) => receipt.afterCommit !== undefined)).toEqual([true, false]);
    });

    it("in a caller's transaction, leaves the wake to the caller, whose commit makes the job visible", async () => {
      const { workspace, conversation } = await seedConversation();
      const wake = vi.fn(async () => {});
      const persistenceWithJobs = persistenceWithQueue(wake);
      let visibleBeforeCommit: unknown[] = [];

      const receipt = await database.kysely.transaction().execute(async (trx) => {
        const inner = await persistenceWithJobs.completeAssistantTurn({
          ...turnWithJobs({ workspaceId: workspace.id, conversationId: conversation.id, assistantMessageId: randomUUID() }),
          transaction: trx,
        });
        visibleBeforeCommit = await summaryJobsFor(conversation.id);
        return inner;
      });

      expect(visibleBeforeCommit).toEqual([]);
      expect(wake).not.toHaveBeenCalled();
      expect(await summaryJobsFor(conversation.id)).toHaveLength(1);
      receipt.afterCommit?.();
      expect(wake).toHaveBeenCalledOnce();
    });
  });
});
