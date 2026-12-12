import type { AnswerCoverageAssessment } from "@radioso/conversation-contract";
import { afterAll, beforeAll, expect, it } from "vitest";

import type { ChatGateway } from "../../src/modules/chat/services/chatService.js";
import type { TurnSkill } from "../../src/modules/chat/services/turnOutcome.js";
import type { RoutineDefinition } from "../../src/modules/routines/public.js";
import { Database } from "../../src/shared/infra/database.js";
import { runAllTestMigrations } from "../support/databaseMigrations.js";
import { resolveIntegrationDatabase } from "./support/integrationDatabase.js";
import { createRoutineConsentChatHarness } from "./support/routineConsentChatHarness.js";

const { describeIntegration, integrationDatabaseUrl } = await resolveIntegrationDatabase();

const ROUTINE_ID = "routine-callback";
const TOOL_NAME = "request_callback";

/** A callback request: the visitor's name, then the ending. */
const callback = (activation: { coverageCriteria?: RoutineDefinition["activation"]["coverageCriteria"] } = {}): RoutineDefinition => ({
  id: ROUTINE_ID,
  agentId: "agent",
  lineageId: ROUTINE_ID,
  name: "Request a callback",
  version: 1,
  enabled: true,
  activation: { triggerDescription: "The visitor wants a callback.", gateRef: null, priority: 0, reentryMode: "once_per_conversation", ...activation },
  exposure: { enabled: true, toolName: TOOL_NAME, description: "Ask the team to call the visitor back." },
  slots: [{ stableSlotId: "slot_name", key: "name", type: "text", required: true, description: "The visitor's name", ordinal: 0 }],
  steps: [{ stableStepId: "ask_name", kind: "chat", instruction: "Ask for {{slot.name}}.", toolRef: null, ordinal: 0, metadata: {} }],
  transitions: [{ fromStep: "ask_name", toRef: "done", guardKind: "default", guardText: null, ordinal: 0 }],
  terminals: [{ stableStepId: "done", kind: "complete", instruction: "Confirm the callback.", ordinal: 0 }],
  createdAt: new Date("2026-12-01T00:00:00.000Z"),
  updatedAt: new Date("2026-12-01T00:00:00.000Z"),
});

const slotValues: Record<string, Record<string, unknown>> = { "My name is Ada": { name: "Ada" } };

/** The model, scripted by the system prompt each routine call sends. */
const scriptedModel: ChatGateway = {
  async answer(input) {
    const prompt = input.systemPrompt ?? "";
    // The routine pass's activation prompt, and the coverage pass's.
    if (prompt.includes("wants to start any registered routine") || prompt.includes("made the following routines eligible")) {
      return JSON.stringify({ matches: [{ routineId: ROUTINE_ID, confidence: 0.95, variables: {} }] });
    }
    if (prompt.includes("claimsAuthority") || prompt.includes("Declared slots")) {
      return JSON.stringify({ variables: slotValues[input.query] ?? {}, claimsAuthority: false, condition: null, offTopic: false });
    }
    return `[step reply to: ${input.query}]`;
  },
  async *streamAnswer() {
    throw new Error("these turns run the non-streaming path");
  },
};

const unanswered: AnswerCoverageAssessment = {
  availability: "assessed",
  coverage: "unanswered",
  reason: "insufficient_evidence",
  schemaVersion: 1,
  producer: "answer_head",
};

/** The terminal answer of a turn no routine takes, reporting that it could not answer, as a grounded answer does. */
const noAnswerSkill: TurnSkill = {
  definition: { name: "answer", outcomeKinds: ["generic"] },
  selects: () => true,
  dispatch: () => ({
    kind: "generic",
    skillName: "answer",
    outcome: { status: "completed", answer: "I could not find that." },
    stagedContext: [],
    steering: [],
    trace: { traceId: "answer", startedAt: new Date(0).toISOString(), stages: [] },
  }),
  renderer: {
    supports: (outcome) => outcome.kind === "generic",
    async render(outcome, ctx) {
      const verdict = await ctx.coverageVerdict?.report({ assessment: unanswered });
      return verdict?.decision === "yield_turn"
        ? { answer: "", yielded: true, skillName: "answer", skillOutcome: "yielded", skillStatus: "completed" }
        : { answer: outcome.outcome.answer ?? "", skillName: "answer", skillOutcome: "completed", skillStatus: "completed" };
    },
    async *stream() {
      throw new Error("these turns run the non-streaming path");
    },
  },
};

describeIntegration("how a routine run started, through chat turns (Postgres, #2031)", () => {
  const database = new Database(integrationDatabaseUrl);
  const harness = createRoutineConsentChatHarness(database, scriptedModel);

  beforeAll(async () => {
    await runAllTestMigrations(database);
  });

  afterAll(async () => {
    await harness.cleanup();
    await database.close().catch(() => undefined);
  });

  const runsOf = (conversationId: string) => database.query<{ routine_id: string; start_source: string; outcome: string | null; last_step_id: string | null }>(
    "SELECT routine_id, start_source, outcome, last_step_id FROM routine_runs WHERE conversation_id = $1 ORDER BY started_at",
    [conversationId],
  );

  it("records a run the coverage pass starts after a no-answer, and closes it with its ending", async () => {
    const conversation = await harness.startConversation({
      definition: callback({ coverageCriteria: { coverage: ["unanswered"] } }),
      answeringSkill: noAnswerSkill,
    });

    await conversation.send("Do you repair vintage radios?");
    expect(await runsOf(conversation.conversationId)).toEqual([{ routine_id: ROUTINE_ID, start_source: "no_answer", outcome: null, last_step_id: null }]);

    await conversation.send("My name is Ada");
    expect(await runsOf(conversation.conversationId)).toEqual([{ routine_id: ROUTINE_ID, start_source: "no_answer", outcome: "complete", last_step_id: "done" }]);
  });

  it("records a run a routine invocation starts as a direct invocation", async () => {
    const conversation = await harness.startConversation({ definition: callback() });

    await conversation.chat.answer({
      workspaceId: conversation.workspaceId,
      agentId: conversation.agentId,
      conversationId: conversation.conversationId,
      query: "Call me back",
      stream: false,
      routineInvocation: { toolName: TOOL_NAME, input: {} },
    });

    expect(await runsOf(conversation.conversationId)).toEqual([{ routine_id: ROUTINE_ID, start_source: "direct_invocation", outcome: null, last_step_id: null }]);
  });

  it("records a run the visitor's message starts as a visitor request", async () => {
    const conversation = await harness.startConversation({ definition: callback() });

    await conversation.send("Can someone call me back?");

    expect(await runsOf(conversation.conversationId)).toEqual([{ routine_id: ROUTINE_ID, start_source: "visitor_request", outcome: null, last_step_id: null }]);
  });

  it("records no run a safe-test turn starts, while the run itself goes on", async () => {
    const conversation = await harness.startConversation({ definition: callback() });

    await conversation.send("Can someone call me back?", undefined, { executionMode: "safe_test" });
    expect(await conversation.routineState()).toMatchObject({ status: "active" });

    await conversation.send("My name is Ada", undefined, { executionMode: "safe_test" });
    expect(await conversation.routineState()).toMatchObject({ status: "completed", variables: { name: "Ada" } });
    expect(await runsOf(conversation.conversationId)).toEqual([]);
  });
});
