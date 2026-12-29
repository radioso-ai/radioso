import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

import type { ChatGateway, ChatGatewayInput } from "../../src/modules/chat/contracts/chatGateway.js";
import type { RoutineDefinition } from "../../src/modules/routines/public.js";
import { Database } from "../../src/shared/infra/database.js";
import { GETTING_STARTED_DOC_ID } from "../fixtures/conversation-quality/corpus.js";
import { runAllTestMigrations } from "../support/databaseMigrations.js";
import { resolveIntegrationDatabase } from "./support/integrationDatabase.js";
import { createRoutineConsentChatHarness } from "./support/routineConsentChatHarness.js";

const { describeIntegration, integrationDatabaseUrl } = await resolveIntegrationDatabase();

const ROUTINE_ID = "routine-room-request";
const SEND_REQUEST_SKILL = "request_room";
const QUESTION = "what was my reference number again?";

/** Asks which room, sends the request to reception through a skill, and ends on a reply. */
const roomRequest: RoutineDefinition = {
  id: ROUTINE_ID,
  agentId: "agent",
  lineageId: ROUTINE_ID,
  name: "Request a room",
  version: 1,
  enabled: true,
  activation: { triggerDescription: "The visitor wants a room.", gateRef: null, priority: 0, reentryMode: "once_per_conversation" },
  slots: [{ stableSlotId: "slot_room", key: "room", type: "text", required: true, description: "The room they want", ordinal: 0 }],
  steps: [
    { stableStepId: "ask_room", kind: "chat", instruction: "Ask for {{slot.room}}.", toolRef: null, ordinal: 0, metadata: {} },
    { stableStepId: "send", kind: "tool", instruction: "Send the request.", toolRef: SEND_REQUEST_SKILL, ordinal: 1, metadata: {} },
  ],
  transitions: [
    { fromStep: "ask_room", toRef: "send", guardKind: "default", guardText: null, ordinal: 0 },
    { fromStep: "send", toRef: "done", guardKind: "default", guardText: null, ordinal: 1 },
  ],
  terminals: [{ stableStepId: "done", kind: "complete", instruction: "Give them their reference.", ordinal: 0 }],
  createdAt: new Date("2026-12-20T00:00:00.000Z"),
  updatedAt: new Date("2026-12-20T00:00:00.000Z"),
};

/**
 * What the visitor was told once by a routine's skill stays answerable: the production chat
 * service, routine provider, turn persistence and answer composer on Postgres. The model is
 * scripted, so this proves what the answer is given and what ships, not that a live model uses it.
 */
describeIntegration("a skill's result a later turn asks for again (Postgres, #2045)", () => {
  const database = new Database(integrationDatabaseUrl);
  let confirmation = "";
  let groundedCalls: ChatGatewayInput[] = [];

  const model: ChatGateway = {
    async answer(input) {
      const prompt = input.systemPrompt ?? "";
      if (input.query === QUESTION && prompt.includes("Coverage verdict")) {
        groundedCalls.push(input);
        // Cites the recorded result by the number the prompt gives it, and nothing when it gives none.
        const recorded = Number(input.prompt.match(/^Result (\d+) \(recorded action result\)/mu)?.[1] ?? 0);
        return JSON.stringify({
          v: 2, coverage: "answered_sufficient_evidence", requestFocus: "the reference number", outcome: "answer",
          answer: `Your reference is VLM-4821${recorded ? `[[${recorded}]]` : ""}.`, claims: recorded ? [[recorded]] : [], suggestions: [], grounding: "degraded",
        });
      }
      if (prompt.includes("wants to start any registered routine")) {
        return JSON.stringify({ matches: input.query === QUESTION ? [] : [{ routineId: ROUTINE_ID, confidence: 0.95, variables: {} }] });
      }
      if (prompt.includes("claimsAuthority") || prompt.includes("Declared slots")) {
        return JSON.stringify({ variables: input.query === "A single room" ? { room: "single" } : {}, claimsAuthority: false, condition: null, offTopic: false });
      }
      return input.query === "A single room" ? confirmation : "Which room would you like?";
    },
    async *streamAnswer() {
      throw new Error("these turns run the non-streaming path");
    },
  };
  const harness = createRoutineConsentChatHarness(database, model);

  beforeAll(async () => {
    await runAllTestMigrations(database);
  });

  beforeEach(() => {
    groundedCalls = [];
  });

  afterAll(async () => {
    await harness.cleanup();
    await database.close().catch(() => undefined);
  });

  /** The visitor requests a room, the reply says `told`, and they then ask for the reference. */
  const askAgainAfter = async (told: string, returned: Record<string, unknown> = { reference: "VLM-4821" }) => {
    confirmation = told;
    const conversation = await harness.startConversation({
      definition: roomRequest,
      skillOutputs: { [SEND_REQUEST_SKILL]: { ...returned, ledgerId: "INT-7777", status: "sent" } },
      groundedOn: [GETTING_STARTED_DOC_ID],
    });
    await conversation.send("I need a room in January");
    const confirmed = await conversation.send("A single room");
    expect(confirmed.answer).toBe(told);
    const stored = await database.query<{ action_results: unknown }>(
      "SELECT action_results FROM messages WHERE conversation_id = $1 AND action_results IS NOT NULL", [conversation.conversationId],
    );
    return { stored: stored.map((row) => row.action_results), answer: await conversation.send(QUESTION), conversation };
  };

  it("answers with the value the routine's skill returned and its reply told", async () => {
    const { stored, answer, conversation } = await askAgainAfter("Sent to our reception. Your reference is VLM-4821.");

    expect(stored).toEqual([[{ skillName: SEND_REQUEST_SKILL, output: "reference", value: "VLM-4821" }]]);
    expect(groundedCalls).toHaveLength(1);
    expect(groundedCalls[0].prompt).toContain('(recorded action result): {"skill":"request_room","output":"reference","value":"VLM-4821"}');
    expect(answer.answer).toBe("Your reference is VLM-4821.");
    expect(answer.citations ?? []).toEqual([]);
    const [reply] = await database.query<{ content: string; metadata: unknown }>(
      "SELECT content, metadata_json AS metadata FROM messages WHERE conversation_id = $1 AND role = 'assistant' ORDER BY created_at DESC LIMIT 1", [conversation.conversationId],
    );
    expect(reply.content).toBe("Your reference is VLM-4821.");
    expect(JSON.stringify(reply)).not.toContain("[[");
    // The history API reads the replies, and never what was recorded beside them.
    expect(JSON.stringify(await conversation.reloaded())).not.toMatch(/action_?results/iu);
  });

  it("answers with a value whose name is no identifier, and leaves that name out", async () => {
    const { stored, answer } = await askAgainAfter("Sent to our reception. Your reference is VLM-4821.", { "Booking Reference": "VLM-4821" });

    expect(stored).toEqual([[{ skillName: SEND_REQUEST_SKILL, value: "VLM-4821" }]]);
    expect(groundedCalls[0].prompt).toContain('(recorded action result): {"skill":"request_room","value":"VLM-4821"}');
    expect(answer.answer).toBe("Your reference is VLM-4821.");
  });

  it("gives a later answer nothing the reply kept to itself, and declines a value nothing recorded", async () => {
    const { stored, answer } = await askAgainAfter("Sent to our reception. They will reply by email.");

    expect(stored).toEqual([]);
    expect(groundedCalls[0].prompt).not.toMatch(/VLM-4821|INT-7777|recorded action result/iu);
    expect(answer.answer).not.toContain("VLM-4821");
  });
});
