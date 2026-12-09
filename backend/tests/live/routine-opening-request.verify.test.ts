/**
 * LIVE verification (not part of CI): the message that starts the built-in contact routine is the
 * visitor's request, not a reply to its email step. Read as a reply, "Can I talk to a human?" took
 * the email step's cancel exit, and the visitor was told their contact request was cancelled
 * before anything was asked. Everything but the model is production code: the compiled contact
 * routine, the turn provider's selector and step renderer with the shipped prompts, and the runner.
 *
 * A request for a person, in English and Italian, must land on the email step; one that already
 * gives the email must move past it. A booking routine whose first step asks whether to make or
 * cancel a booking, beside a cancel exit of its own, must take the branch "I want to cancel my
 * booking" chooses. Three samples each.
 *
 * Run with:
 *   cd backend && pnpm exec vitest run tests/live/routine-opening-request.verify.test.ts --disableConsoleIntercept
 *
 * Reads OPENAI_API_KEY from the environment, else from the nearest `.env` above this file. Skips
 * itself when absent.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import type { RoutineState, TurnContext } from "@radioso/conversation-contract";
import type { RoutineRegistration } from "@radioso/conversation-defaults";

import type { ChatGateway, ChatGatewayInput } from "../../src/modules/chat/contracts/chatGateway.js";
import { contactRoutineDefinition } from "../../src/modules/chat/services/routines/contactRoutine.js";
import { RoutineChatModelGateway } from "../../src/modules/chat/services/routines/routineChatModelGateway.js";
import { compileRoutineDefinition, type RoutineDefinition } from "../../src/modules/routines/public.js";
import { createRoutineTurnProvider } from "../../src/modules/routines/turnProvider.js";

/** The key from the environment, else from the nearest `.env` above this file that has one (a worktree's checkout has none of its own). */
const apiKey = process.env.OPENAI_API_KEY ?? (() => {
  for (let dir = path.dirname(fileURLToPath(import.meta.url)); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    try {
      const key = /^OPENAI_API_KEY=(\S+)/m.exec(readFileSync(path.join(dir, ".env"), "utf8"))?.[1];
      if (key) return key;
    } catch {
      continue;
    }
  }
  return undefined;
})();

const MODEL = "gpt-5.4-mini";
const SAMPLES = 3;

/** The production gateway's call on the chat completions API: the system prompt and the prompt. */
const liveGateway: ChatGateway = {
  async answer(input: ChatGatewayInput) {
    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: MODEL,
        reasoning_effort: "none",
        messages: [
          ...(input.systemPrompt ? [{ role: "system", content: input.systemPrompt }] : []),
          { role: "user", content: input.prompt },
        ],
      }),
    });
    const json = (await response.json()) as { choices?: Array<{ message: { content: string } }>; error?: { message?: string } };
    if (!json.choices) {
      throw new Error(`model call failed: ${json.error?.message ?? response.status}`);
    }
    return json.choices[0].message.content;
  },
  async *streamAnswer(input: ChatGatewayInput) {
    yield await liveGateway.answer(input);
  },
};

const contact = compileRoutineDefinition(contactRoutineDefinition);

const llmExit = (fromStep: string, toRef: string, guardText: string, ordinal: number): RoutineDefinition["transitions"][number] =>
  ({ fromStep, toRef, guardKind: "llm", guardText, ordinal });

/** Make or cancel a booking: the first step's answer chooses the branch, and it has a cancel exit too. */
const booking = compileRoutineDefinition({
  id: "routine-booking",
  agentId: "agent-1",
  lineageId: "lineage-booking",
  name: "manage-booking",
  version: 1,
  enabled: true,
  activation: { triggerDescription: "The user wants to make or cancel a table booking.", gateRef: null, priority: 10, reentryMode: "once_per_conversation" },
  slots: [],
  steps: [
    { stableStepId: "ask_intent", kind: "chat", instruction: "Ask whether they want to make a new booking or cancel an existing one.", toolRef: null, ordinal: 0, metadata: {} },
    { stableStepId: "ask_dates", kind: "chat", instruction: "Ask for the date and time of the new booking.", toolRef: null, ordinal: 1, metadata: {} },
    { stableStepId: "ask_reference", kind: "chat", instruction: "Ask for the reference of the booking to cancel.", toolRef: null, ordinal: 2, metadata: {} },
  ],
  transitions: [
    llmExit("ask_intent", "ended", "the user declined, cancelled, or said they no longer want help with a booking", 0),
    llmExit("ask_intent", "ask_dates", "the user wants to make a new booking", 1),
    llmExit("ask_intent", "ask_reference", "the user wants to cancel an existing booking", 2),
    llmExit("ask_dates", "done", "the user gave a date and time", 3),
    llmExit("ask_reference", "done", "the user gave a booking reference", 4),
  ],
  terminals: [
    { stableStepId: "done", kind: "complete", instruction: "Confirm the request.", ordinal: 0 },
    { stableStepId: "ended", kind: "complete", instruction: "Say goodbye.", ordinal: 1 },
  ],
  createdAt: new Date("2026-12-09T00:00:00.000Z"),
  updatedAt: new Date("2026-12-09T00:00:00.000Z"),
});

const dependencies = () => ({
  agentSkillRepository: { listByAgent: vi.fn(async () => []) },
  capabilityPolicy: { can: vi.fn(async () => ({ allowed: true })) },
  clusteringEmbeddings: {},
  embeddingModelForWorkspace: vi.fn(async () => "unused"),
  logger: { debug: vi.fn(), warn: vi.fn() },
  metricsRegistry: { incrementCounter: vi.fn() },
  publishedRoutineSource: {
    load: vi.fn(async (): Promise<RoutineRegistration[]> => [contact, booking].map((routine) => ({ routine, trigger: { description: routine.id, priority: 1 } }))),
    loadPinned: vi.fn(async (): Promise<RoutineRegistration[]> => []),
    loadPreview: vi.fn(async (): Promise<RoutineRegistration[]> => []),
  },
  routineDefinitionRepository: {},
  routineRegistrations: [],
  routineTriggerEmbeddingService: { persistPublished: vi.fn() },
  skillExecutorRegistry: {},
  turnPlanAdapters: {
    activator: ({ fallback }: { fallback: unknown }) => fallback,
    reentryGate: ({ fallback }: { fallback: unknown }) => fallback,
    slotCorrection: ({ fallback }: { fallback: unknown }) => fallback,
  },
});

const turnSaying = (content: string): TurnContext => ({
  agent: { id: "agent-1", name: "Front Desk" },
  sessionId: "conversation-1",
  inputEvent: { id: "message-1", kind: "message", content },
  history: [],
  stagedContext: [],
  steering: [],
});

const started = (routineId: string): RoutineState => ({ sessionId: "conversation-1", routineId, path: [], variables: {}, status: "active" });

const landings = async (message: string, routineId = contact.id): Promise<string[]> => {
  const landed: string[] = [];
  for (let sample = 0; sample < SAMPLES; sample += 1) {
    const modelGateway = new RoutineChatModelGateway(liveGateway, {
      workspaceContext: { workspaceId: "workspace-1" },
      usageContext: { accountId: null, workspaceId: "workspace-1", conversationId: "conversation-1", messageId: "message-1", surface: "assistant", operation: "answer", attemptKey: "routine_turn" },
    });
    const ports = await createRoutineTurnProvider(dependencies() as never).forTurn({ modelGateway, agentId: "agent-1", workspaceId: "workspace-1" });
    const result = await ports!.runner.resume({ turn: turnSaying(message), state: started(routineId), activationTurn: true });
    const stepId = result.trace?.landedStepId ?? "none";
    const selection = result.trace?.steps[0]?.selection;
    console.info(`[${sample + 1}/${SAMPLES}] ${JSON.stringify(message)} -> ${stepId} (chose ${selection?.outcome}, answersStep ${selection?.answersStep}): ${result.response.answer}`);
    landed.push(stepId);
  }
  return landed;
};

describe.skipIf(!apiKey)("LIVE: the message that starts a routine", () => {
  it.each([
    "I would like to speak to a person, please.",
    "Can I talk to a human?",
    "Posso parlare con una persona, per favore?",
  ])("asks for the email when the visitor writes %j", async (message) => {
    expect(await landings(message)).toEqual(Array(SAMPLES).fill("ask_email"));
  }, 180_000);

  it("moves past the email step when the request already gives the email", async () => {
    expect(await landings("Please have someone contact me, my email is sam@visitor.example")).toEqual(Array(SAMPLES).fill("ask_message"));
  }, 180_000);

  it("takes the branch the opening message chooses on a booking routine's first step", async () => {
    expect(await landings("I want to cancel my booking", booking.id)).toEqual(Array(SAMPLES).fill("ask_reference"));
  }, 180_000);
});
