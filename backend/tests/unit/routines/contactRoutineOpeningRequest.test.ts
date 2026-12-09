import { describe, expect, it, vi } from "vitest";

import type { ConversationModelGateway, ConversationModelRequest, RoutineState, TurnContext } from "@radioso/conversation-contract";
import type { RoutineRegistration } from "@radioso/conversation-defaults";

import { contactRoutineDefinition } from "../../../src/modules/chat/services/routines/contactRoutine.js";
import { compileRoutineDefinition } from "../../../src/modules/routines/public.js";
import { createRoutineTurnProvider } from "../../../src/modules/routines/turnProvider.js";
import { loadPromptTemplate } from "../../../src/shared/infra/prompts/promptLoader.js";

/**
 * The built-in contact routine through the pipeline a conversation runs: the real compiler, the
 * turn provider's selector with the shipped prompt templates, and the runner. Asked "Can I talk to
 * a human?" as the message that started the routine, the selector read it as a reply to the email
 * step, chose the step's cancel exit, and the visitor was told their contact request was cancelled
 * before anything was asked.
 */

const routine = compileRoutineDefinition(contactRoutineDefinition);
const openingMessageRule = loadPromptTemplate("chat/routine-next-step-opening-message.md");

const dependencies = () => ({
  agentSkillRepository: { listByAgent: vi.fn(async () => []) },
  capabilityPolicy: { can: vi.fn(async () => ({ allowed: true })) },
  clusteringEmbeddings: {},
  embeddingModelForWorkspace: vi.fn(async () => "unused"),
  logger: { debug: vi.fn(), warn: vi.fn() },
  metricsRegistry: { incrementCounter: vi.fn() },
  publishedRoutineSource: {
    load: vi.fn(async (): Promise<RoutineRegistration[]> => [{ routine, trigger: { description: "Contact a person", priority: 1 } }]),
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

/**
 * The model as it read the email step live: a message that gives no email gets the step's cancel
 * condition, told it started the routine or not. A decision prompt that asks whether the message
 * answers the step gets `false` too. Every other call is a step reply.
 */
const modelReadingTheEmailStep = () => {
  const decisions: ConversationModelRequest[] = [];
  const gateway: ConversationModelGateway = {
    complete: vi.fn(async (request: ConversationModelRequest) => {
      const systemPrompt = request.systemPrompt ?? "";
      if (!systemPrompt.includes('"claimsAuthority"')) {
        return { text: "A reply the model wrote." };
      }
      decisions.push(request);
      const condition = Number(/^(\d+)\. the user declined/mu.exec(systemPrompt)?.[1]);
      const answersStep = systemPrompt.includes(openingMessageRule) ? { answersStep: false } : {};
      return { text: JSON.stringify({ variables: {}, claimsAuthority: false, ...answersStep, condition, offTopic: false }) };
    }),
  };
  return { gateway, decisions };
};

const turnSaying = (content: string, history: TurnContext["history"] = []): TurnContext => ({
  agent: { id: "agent-1", name: "Front Desk" },
  sessionId: "conversation-1",
  inputEvent: { id: "message-1", kind: "message", content },
  history,
  stagedContext: [],
  steering: [],
});

const at = (path: string[]): RoutineState => ({ sessionId: "conversation-1", routineId: routine.id, path, variables: {}, status: "active" });

describe("the built-in contact routine on the message that started it", () => {
  it("asks for the email when the visitor asks for a person", async () => {
    const model = modelReadingTheEmailStep();
    const ports = await createRoutineTurnProvider(dependencies() as never).forTurn({ modelGateway: model.gateway, agentId: "agent-1", workspaceId: "workspace-1" });

    const result = await ports!.runner.resume({ turn: turnSaying("Can I talk to a human?"), state: at([]), activationTurn: true });

    expect(model.decisions).toHaveLength(1);
    expect(model.decisions[0]?.systemPrompt).toContain(openingMessageRule);
    expect(result.trace?.landedStepId).toBe("ask_email");
    expect(result.terminal).toBeUndefined();
    expect(result.nextState).toMatchObject({ routineId: routine.id, status: "active" });
  });

  it("reads the visitor's next message as the reply to the email step", async () => {
    const model = modelReadingTheEmailStep();
    const ports = await createRoutineTurnProvider(dependencies() as never).forTurn({ modelGateway: model.gateway, agentId: "agent-1", workspaceId: "workspace-1" });

    await ports!.runner.resume({
      turn: turnSaying("Actually, never mind.", [
        { role: "user", content: "Can I talk to a human?" },
        { role: "assistant", content: "Sure, what email address can we reach you at?" },
      ]),
      state: at(["ask_email"]),
    });

    expect(model.decisions).toHaveLength(1);
    expect(model.decisions[0]?.systemPrompt).not.toContain(openingMessageRule);
  });
});
