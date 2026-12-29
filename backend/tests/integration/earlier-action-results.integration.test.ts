import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

import { AccountRepository } from "../../src/db/repositories/accountRepository.js";
import { ConversationActivityRepository } from "../../src/db/repositories/conversationActivityRepository.js";
import { ConversationRepository } from "../../src/db/repositories/conversationRepository.js";
import { EarlierActionResultRepository } from "../../src/db/repositories/earlierActionResultRepository.js";
import { MessageRepository } from "../../src/db/repositories/messageRepository.js";
import { postgresWorkspaceEventRecorder } from "../../src/db/repositories/workspaceEventLogRepository.js";
import { WorkspaceRepository } from "../../src/db/repositories/workspaceRepository.js";
import { PostgresAssistantTurnPersistence } from "../../src/modules/chat/infra/postgresAssistantTurnPersistence.js";
import type { RecordedActionResult } from "../../src/shared/domain/recordedActionResult.js";
import { Database } from "../../src/shared/infra/database.js";
import { runAllTestMigrations } from "../support/databaseMigrations.js";
import { resolveIntegrationDatabase } from "./support/integrationDatabase.js";

const { describeIntegration, integrationDatabaseUrl } = await resolveIntegrationDatabase();

const reference = (value: string): RecordedActionResult => ({ skillName: "request_room", output: "reference", value });

describeIntegration("action results kept with the reply that told them (Postgres, #2045)", () => {
  const database = new Database(integrationDatabaseUrl);
  const messages = new MessageRepository(database.kysely);
  const store = new EarlierActionResultRepository(database.kysely);
  const persistence = new PostgresAssistantTurnPersistence(
    database.kysely, new ConversationActivityRepository(database.kysely), postgresWorkspaceEventRecorder, 60_000,
  );
  let accountId: string;
  let workspaceId: string;
  let conversationId: string;

  beforeAll(async () => {
    await runAllTestMigrations(database);
    const account = await new AccountRepository(database.kysely).create({
      name: "Action results", email: `results-${randomUUID()}@centre.example`, passwordHash: "hash",
    });
    accountId = account.id;
    workspaceId = (await new WorkspaceRepository(database.kysely).create(account.id, "Action results")).id;
  });

  beforeEach(async () => {
    conversationId = (await new ConversationRepository(database.kysely, postgresWorkspaceEventRecorder).create({ workspaceId })).id;
  });

  afterAll(async () => {
    await database.query("DELETE FROM accounts WHERE id = $1", [accountId]).catch(() => undefined);
    await database.close().catch(() => undefined);
  });

  const ask = async (content: string) => (await messages.create({ conversationId, workspaceId, role: "user", content })).id;

  const reply = (content: string, actionResults?: RecordedActionResult[], commitFence?: () => void) =>
    persistence.completeAssistantTurn({
      workspaceId,
      conversationId,
      assistantMessage: { id: randomUUID(), conversationId, workspaceId, role: "assistant", content, ...(actionResults ? { actionResults } : {}) },
      auditEvent: { eventType: "chat.answer", eventStatus: "success", workspaceId, metadata: {} },
      ...(commitFence ? { commitFence } : {}),
    });

  const before = (beforeMessageId: string, limit = 10) => store.listBefore({ workspaceId, conversationId, beforeMessageId, limit });

  it("commits them with the reply and reads them back newest reply first", async () => {
    await ask("A single room in January, please");
    await reply("Sent. Your reference is VLM-4821.", [reference("VLM-4821")]);
    await ask("And one in March");
    await reply("Sent as well: VLM-5003.", [reference("VLM-5003")]);
    await reply("Anything else?");
    const question = await ask("what was my reference number again?");

    expect(await before(question)).toEqual([reference("VLM-5003"), reference("VLM-4821")]);
    expect(await before(question, 1)).toEqual([reference("VLM-5003")]);
  });

  it("keeps none of them when the turn's transaction rolls back", async () => {
    await ask("A single room in January, please");
    await expect(reply("Your reference is VLM-4821.", [reference("VLM-4821")], () => { throw new Error("superseded"); })).rejects.toThrow("superseded");

    expect(await before(await ask("what was my reference number again?"))).toEqual([]);
  });

  it("reads only what was told before the message being answered, in its own conversation", async () => {
    const question = await ask("what was my reference number again?");
    await reply("Your reference is VLM-4821.", [reference("VLM-4821")]);
    const later = await ask("thanks");

    expect(await before(question)).toEqual([]);
    expect(await before(later)).toEqual([reference("VLM-4821")]);
    expect(await before(randomUUID())).toEqual([]);
    expect(await store.listBefore({ workspaceId, conversationId: randomUUID(), beforeMessageId: later, limit: 10 })).toEqual([]);
    expect(await store.listBefore({ workspaceId: randomUUID(), conversationId, beforeMessageId: later, limit: 10 })).toEqual([]);
  });

  it("writes them on the path without a turn transaction too, and hands them to no reader of messages", async () => {
    const stored = await messages.create({
      conversationId, workspaceId, role: "assistant", content: "Your reference is VLM-4821.", actionResults: [reference("VLM-4821")],
    });

    expect(await before(await ask("again?"))).toEqual([reference("VLM-4821")]);
    const read = [stored, ...await messages.listByConversationId(workspaceId, conversationId)];
    expect(JSON.stringify(read)).not.toContain("request_room");
  });

  it("goes with the conversation", async () => {
    await reply("Your reference is VLM-4821.", [reference("VLM-4821")]);
    await database.query("DELETE FROM conversations WHERE id = $1", [conversationId]);

    expect(await database.query("SELECT id FROM messages WHERE conversation_id = $1", [conversationId])).toEqual([]);
  });
});
