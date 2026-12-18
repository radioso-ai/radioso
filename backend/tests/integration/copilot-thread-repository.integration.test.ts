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

  it("reads the head the conversation ends on, and nothing for another operator", async () => {
    const conversation = await conversations.createConversation({ workspaceId, operatorUserId, title: "Head" });
    expect(await threads.head({ workspaceId, operatorUserId, conversationId: conversation.id })).toEqual({ latestMessageId: null, status: "idle" });
    await conversations.createMessage({ conversationId: conversation.id, role: "operator", content: "Parking." });
    const reply = await conversations.createMessage({ conversationId: conversation.id, role: "copilot", content: "Noted.", outcome: "completed" });
    await conversations.acquireTurn({ id: conversation.id, workspaceId, operatorUserId });

    expect(await threads.head({ workspaceId, operatorUserId, conversationId: conversation.id })).toEqual({ latestMessageId: reply.id, status: "running" });
    expect(await threads.head({ workspaceId, operatorUserId: randomUUID(), conversationId: conversation.id })).toBeNull();
  });

  it("keeps a card on the message that showed it, and answers it once", async () => {
    const conversation = await conversations.createConversation({ workspaceId, operatorUserId, title: "Cards" });
    const card = await threads.createCard({ workspaceId, conversationId: conversation.id, cardType: "question", cardRef: { briefId: randomUUID(), slot: "first_question" } });
    expect(card).toMatchObject({ messageId: null, answeredAt: null, answerMessageId: null, cardType: "question" });

    const reply = await conversations.createMessage({ conversationId: conversation.id, role: "copilot", content: "Which question comes up most?", outcome: "completed" });
    await threads.attachCardsToMessage({ workspaceId, conversationId: conversation.id, cardIds: [card.id], messageId: reply.id });
    const later = await conversations.createMessage({ conversationId: conversation.id, role: "copilot", content: "Later.", outcome: "completed" });
    await threads.attachCardsToMessage({ workspaceId, conversationId: conversation.id, cardIds: [card.id], messageId: later.id });
    expect((await threads.findCard({ workspaceId, conversationId: conversation.id, cardId: card.id }))?.messageId).toBe(reply.id);
    expect(await threads.findCard({ workspaceId: otherWorkspaceId, conversationId: conversation.id, cardId: card.id })).toBeNull();

    const firstAnswer = new Date("2026-12-18T10:00:00.000Z");
    await threads.markCardAnswered({ workspaceId: otherWorkspaceId, cardId: card.id, answeredAt: firstAnswer });
    expect((await threads.findCard({ workspaceId, conversationId: conversation.id, cardId: card.id }))?.answeredAt).toBeNull();
    await threads.markCardAnswered({ workspaceId, cardId: card.id, answeredAt: firstAnswer });
    await threads.markCardAnswered({ workspaceId, cardId: card.id, answeredAt: new Date("2026-12-18T11:00:00.000Z") });
    expect((await threads.findCard({ workspaceId, conversationId: conversation.id, cardId: card.id }))?.answeredAt).toEqual(firstAnswer);
    const receipt = await conversations.createMessage({ conversationId: conversation.id, role: "operator", content: "Parking" });
    await threads.recordCardAnswerMessage({ workspaceId, cardId: card.id, answerMessageId: receipt.id });

    expect(await threads.listCards({ workspaceId, conversationId: conversation.id })).toEqual([
      expect.objectContaining({ id: card.id, messageId: reply.id, answeredAt: expect.any(Date), answerMessageId: receipt.id, cardRef: card.cardRef }),
    ]);
  });

  it("goes with its conversation", async () => {
    const conversation = await conversations.createConversation({ workspaceId, operatorUserId, title: "Deleted" });
    await threads.createCard({ workspaceId, conversationId: conversation.id, cardType: "sources", cardRef: {} });
    await conversations.deleteConversation({ id: conversation.id, workspaceId, operatorUserId });
    expect(await threads.listCards({ workspaceId, conversationId: conversation.id })).toEqual([]);
  });

  it("posts a server-written message with its card once, however often the post runs", async () => {
    const conversation = await conversations.createConversation({ workspaceId, operatorUserId, title: "Posted" });
    const post = { workspaceId, conversationId: conversation.id, messageId: randomUUID(), content: "", whileTurnRuns: "wait" as const, attach: { card: { cardId: randomUUID(), cardType: "first_answer", cardRef: { briefId: randomUUID() } } } };

    expect(await threads.postState(post)).toBe("open");
    expect(await threads.postMessage(post)).toBe("posted");
    expect(await threads.postMessage(post)).toBe("duplicate");
    expect(await threads.postState(post)).toBe("posted");

    const messages = await conversations.listMessages({ conversationId: conversation.id });
    expect(messages).toEqual([expect.objectContaining({ id: post.messageId, role: "copilot", content: "", outcome: "completed" })]);
    expect(await threads.listCards({ workspaceId, conversationId: conversation.id })).toEqual([
      expect.objectContaining({ id: post.attach.card.cardId, messageId: post.messageId, cardType: "first_answer", cardRef: post.attach.card.cardRef }),
    ]);
  });

  it("puts a proposal the post carries on the posted message", async () => {
    const conversation = await conversations.createConversation({ workspaceId, operatorUserId, title: "Posted proposal" });
    const proposal = await conversations.createProposal({ workspaceId, operatorUserId, conversationId: conversation.id, targetType: "agent_setting", targetRef: { agentId: randomUUID(), settingKey: "retrievalEnabled" }, payload: { value: true }, versionToken: "v1", evidence: null });
    const messageId = randomUUID();

    expect(await threads.postMessage({ workspaceId, conversationId: conversation.id, messageId, content: "Ready for you to sign.", whileTurnRuns: "wait", attach: { proposal: { proposalId: proposal.id } } })).toBe("posted");

    const [message] = await conversations.listMessages({ conversationId: conversation.id });
    expect(message?.proposals).toEqual([expect.objectContaining({ id: proposal.id })]);
  });

  it("posts nothing for a proposal already on a message, so the card stays where it was shown", async () => {
    const conversation = await conversations.createConversation({ workspaceId, operatorUserId, title: "Shown proposal" });
    const proposal = await conversations.createProposal({ workspaceId, operatorUserId, conversationId: conversation.id, targetType: "agent_setting", targetRef: { agentId: randomUUID(), settingKey: "retrievalEnabled" }, payload: { value: true }, versionToken: "v1", evidence: null });
    const reply = await conversations.createMessage({ conversationId: conversation.id, role: "copilot", content: "Here it is." });
    await conversations.attachProposalsToMessage({ proposalIds: [proposal.id], messageId: reply.id, conversationId: conversation.id });

    expect(await threads.postMessage({ workspaceId, conversationId: conversation.id, messageId: randomUUID(), content: "Ready for you to sign.", whileTurnRuns: "wait", attach: { proposal: { proposalId: proposal.id } } })).toBe("duplicate");

    const messages = await conversations.listMessages({ conversationId: conversation.id });
    expect(messages.map((message) => message.id)).toEqual([reply.id]);
    expect(messages[0]?.proposals).toEqual([expect.objectContaining({ id: proposal.id })]);
  });

  it("finds no conversation of another workspace to post into", async () => {
    const conversation = await conversations.createConversation({ workspaceId: otherWorkspaceId, operatorUserId, title: "Elsewhere" });
    const post = { workspaceId, conversationId: conversation.id, messageId: randomUUID(), content: "No.", whileTurnRuns: "post" as const };
    expect(await threads.postState(post)).toBe("conversation_gone");
    expect(await threads.postMessage(post)).toBe("conversation_gone");
    expect(await conversations.listMessages({ conversationId: conversation.id })).toEqual([]);
  });

  it("waits for a running turn unless the post must not be lost, and never takes the thread", async () => {
    const conversation = await conversations.createConversation({ workspaceId, operatorUserId, title: "Busy" });
    await conversations.acquireTurn({ id: conversation.id, workspaceId, operatorUserId });
    const post = { workspaceId, conversationId: conversation.id, messageId: randomUUID(), content: "Ready.", whileTurnRuns: "wait" as const };

    expect(await threads.postState(post)).toBe("turn_running");
    expect(await threads.postMessage(post)).toBe("turn_running");
    expect(await conversations.listMessages({ conversationId: conversation.id })).toEqual([]);
    expect(await threads.postMessage({ ...post, whileTurnRuns: "post" })).toBe("posted");
    expect(await threads.head({ workspaceId, operatorUserId, conversationId: conversation.id })).toEqual({ latestMessageId: post.messageId, status: "running" });
  });
});
