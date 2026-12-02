import { describe, expect, it, vi } from "vitest";

import type {
  ConversationEvent,
  ConversationSkillDispatcher,
  ConversationSkillSelector,
  ConversationTurnComposer,
  DirectiveMatch,
} from "@radioso/conversation-contract";
import type { ConversationRecord } from "../../src/db/repositories/conversationRepository.js";
import type { MessageRecord } from "../../src/db/repositories/messageRepository.js";
import type { AgentRecord } from "../../src/modules/agents/public.js";
import {
  createAttemptRoutineInput,
  createChatProcessTurnInput,
} from "../../src/modules/chat/services/conversationProcessTurnInput.js";
import type { PreparedSession } from "../../src/modules/chat/services/chatSessionPreparer.js";
import { buildChatTurnContext } from "../../src/modules/chat/services/conversationContractMappers.js";
import {
  createRouteScopedDirectiveSteering,
  type RouteScopedDirectiveRuntime,
} from "../../src/modules/chat/services/routeScopedDirectiveSteering.js";
import { DefaultAllowCapabilityPolicy } from "../../src/shared/domain/capabilityPolicy.js";
import type { RetrievalPipelineResult } from "../../src/modules/retrieval/public.js";
import type {
  Directive,
  DirectiveFiringState,
  DirectiveStateStore,
  DirectiveSteerInput,
  DirectiveSteeringResult,
} from "../../src/modules/directives/public.js";
import { defaultAgentVoiceSettings, unpublishedAgentPublicIdentity } from "../../src/modules/agents/public.js";
import { websiteEmbedFixture } from "../support/websiteEmbedFixture.js";

const inMemoryDirectiveStateStore = (): DirectiveStateStore => {
  const rows = new Map<string, DirectiveFiringState>();
  return {
    async load({ sessionId }) {
      const state = rows.get(sessionId);
      return state ? { turnSeq: state.turnSeq, firings: { ...state.firings } } : null;
    },
    async save({ sessionId, state }) {
      rows.set(sessionId, { turnSeq: state.turnSeq, firings: { ...state.firings } });
    },
  };
};

const conversation = (): ConversationRecord => ({
  id: "conv_1",
  workspaceId: "workspace_1",
  agentId: "agent_1",
  purpose: "production",
  agentName: "Support",
  agentInternalName: null,
  sourceChannel: null,
  callerKind: "human" as const,
  anonymousSessionId: null,
  sourceOrigin: null,
  channelContext: null,
  verifiedCustomerId: null,
  entryPageUrl: null,
  title: null,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
});

const message = (overrides: Partial<MessageRecord> = {}): MessageRecord => ({
  id: "msg_1",
  conversationId: "conv_1",
  workspaceId: "workspace_1",
  role: "user",
  content: "Where is my order?",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  ...overrides,
});

const agent = (): AgentRecord => ({
  ...unpublishedAgentPublicIdentity(),
  voice: defaultAgentVoiceSettings(),
  id: "agent_1",
  workspaceId: "workspace_1",
  name: "Support",
  customInstruction: "Be specific.",
  suggestedQuestionsEnabled: true,
  assistantLinkUtmEnabled: true,
  citationDisplayEnabled: true,
  contactRequestsEnabled: false,
  webhookExportsEnabled: false,
  contactRequestDelivery: { recipientEmails: [], webhook: null },
  retrievalEnabled: true,
  sourceScope: { mode: "all" },
  skillSettings: {},
  logo: null,
  theme: {
    brand: "#000000",
    brandText: "#ffffff",
    surface: "#ffffff",
    text: "#000000",
  },
  branding: {
    hidePoweredBy: false,
    privacyPolicyUrl: null,
    privacyNotice: {},
  },
  greetingInstruction: "",
  assistantDefaultLocale: "en",
  proactiveGreetingEnabled: false,
  mechanicsReplies: {},
  chatModelOverride: null,
  surfaceSettings: {
    authenticatedChat: { enabled: true },
    anonymousChat: { enabled: false, token: null },
    websiteEmbed: websiteEmbedFixture({
      enabled: false,
      token: null,
      allowedOrigins: [],
      launcherLabel: "Chat",
      launcherPosition: "bottom-right",
      theme: {
        brand: "#000000",
        brandText: "#ffffff",
        surface: "#ffffff",
        text: "#000000",
      },
      copy: {},
      expertOverrides: {},
    }),
    extensions: {},
  },
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
});

const preparedSession = (): PreparedSession => ({
  agent: agent(),
  conversation: conversation(),
  history: [message({ id: "history_1", content: "Earlier question" })],
  retrieval: {
    contexts: [],
    diagnostics: {},
    trace: {
      traceId: "trace_1",
      startedAt: "2026-01-01T00:00:00.000Z",
      stages: [],
      links: [],
    },
  } as unknown as RetrievalPipelineResult,
  turnRoute: "direct",
  userMessage: message({
    inputMetadata: { method: "intent_click", intent: { skillName: "order.status" } },
  }),
  effectiveQuery: "Where is my order?",
  directiveSteering: {
    rules: [],
    matches: [{
      directive: {
        name: "brief",
        condition: { kind: "always" },
        action: "Keep it brief.",
      },
      selectionMode: "deterministic",
      selectionReason: "always",
    }],
    omissions: [],
  },
  stagedContext: [],
  resolvedContext: { fragments: [], renderFragments: [], staged: [], snapshot: {} },
  turnTrace: { traceId: "trace_1", startedAt: "2026-01-01T00:00:00.000Z", stages: [] },
});

const dispatcher: ConversationSkillDispatcher = {
  dispatch: vi.fn(),
};

const selector: ConversationSkillSelector = {
  select: vi.fn(),
};

const composer: ConversationTurnComposer = {
  compose: vi.fn(),
};

const routeScopedDirectiveRuntime = (directives: Directive[]): {
  runtime: RouteScopedDirectiveRuntime;
  matchedTurnContexts: Record<string, unknown>[];
  directiveInputs: DirectiveSteerInput[];
} => {
  const matchedTurnContexts: Record<string, unknown>[] = [];
  const directiveInputs: DirectiveSteerInput[] = [];
  return {
    matchedTurnContexts,
    directiveInputs,
    runtime: {
      grantedDirectives: async () => [],
      directivesFor(input) {
        directiveInputs.push(input);
        return [...directives, ...(input.additionalDirectives ?? [])];
      },
      matcher: {
        async match(input: { turnContext: Record<string, unknown>; directives: Directive[] }): Promise<DirectiveMatch[]> {
          matchedTurnContexts.push(input.turnContext);
          return input.directives.map((directive) => ({
            directive,
            selectionMode: "deterministic",
            selectionReason: "test matcher",
          }));
        },
      },
      async resolveMatches(_input: DirectiveSteerInput, matches: DirectiveMatch[]): Promise<DirectiveSteeringResult> {
        return {
          rules: matches.map((match) => ({
            directiveName: match.directive.name,
            action: match.directive.action,
            source: "directive",
            lifespan: "response",
            ...(match.directive.surfaces?.length ? { surfaces: match.directive.surfaces } : {}),
          })),
          matches,
          omissions: [],
        };
      },
      async matchAndResolve(): Promise<DirectiveSteeringResult> {
        throw new Error("chat turn adapter should use matchCandidates");
      },
      async matchAndResolveWithClassifications(): Promise<DirectiveSteeringResult> {
        throw new Error("matchAndResolveWithClassifications not used in this test");
      },
      async matchCandidates(input: DirectiveSteerInput, directives: Directive[]): Promise<DirectiveMatch[]> {
        matchedTurnContexts.push(input.turnContext ?? {});
        return directives.map((directive) => ({
          directive,
          selectionMode: "deterministic" as const,
          selectionReason: "test matcher",
        }));
      },
      async steer(): Promise<DirectiveSteeringResult> {
        throw new Error("steer should not pre-resolve chat engine directives");
      },
    },
  };
};
describe("createChatProcessTurnInput", () => {
  it("projects a prepared chat session into reusable conversation engine input", async () => {
    const appended: ConversationEvent[] = [];
    const input = createChatProcessTurnInput({
      session: preparedSession(),
      skills: [{ name: "order.status" }],
      dispatcher,
      selector,
      composer,
      appendEvent: async (event) => {
        appended.push(event);
      },
    });

    expect(input.agent).toMatchObject({
      id: "agent_1",
      name: "Support",
      instructions: ["Be specific."],
      metadata: { workspaceId: "workspace_1", retrievalEnabled: true },
    });
    expect(input.sessionId).toBe("conv_1");
    expect(input.inputEvent).toEqual({
      id: "msg_1",
      kind: "message",
      content: "Where is my order?",
      metadata: {
        method: "intent_click",
        intent: { skillName: "order.status" },
      },
    });
    await expect(input.stores.loadHistory({ sessionId: "conv_1" })).resolves.toEqual([
      expect.objectContaining({
        id: "history_1",
        role: "user",
        content: "Earlier question",
      }),
    ]);
    await expect(input.directiveMatcher.match({
      turn: {
        agent: input.agent,
        sessionId: input.sessionId,
        inputEvent: input.inputEvent,
        history: [],
        stagedContext: [],
        steering: [],
      },
      directives: [],
    })).resolves.toEqual([
      expect.objectContaining({
        directive: expect.objectContaining({ name: "brief" }),
        selectionReason: "always",
      }),
    ]);
    await input.stores.appendEvent({
      sessionId: "conv_1",
      kind: "assistant.response",
      content: "Done",
    });
    expect(appended).toEqual([
      expect.objectContaining({ kind: "assistant.response", content: "Done" }),
    ]);
  });

  it("lets the engine invoke the route-scoped directive matcher with the candidate catalog", async () => {
    const directive: Directive = {
      name: "brief",
      condition: { kind: "always" },
      action: "Keep it brief.",
    };
    const session = preparedSession();
    session.directiveSteering = undefined;
    session.usageAttribution = { surface: "eval", requestId: "run-123" };
    const { runtime, matchedTurnContexts, directiveInputs } = routeScopedDirectiveRuntime([directive]);
    const input = createChatProcessTurnInput({
      session,
      directiveRuntime: runtime,
      dispatcher,
      selector,
      composer,
    });

    expect(input.directives).toEqual([directive]);
    await expect(input.directiveMatcher.match({
      turn: {
        agent: input.agent,
        sessionId: input.sessionId,
        inputEvent: input.inputEvent,
        history: [],
        stagedContext: [],
        steering: [],
      },
      directives: input.directives,
    })).resolves.toEqual([
      expect.objectContaining({
        directive,
        selectionReason: "test matcher",
      }),
    ]);
    // Caller kind is stated on every turn, including a turn with no context variables at all:
    // an operator cannot write a condition against a key that is only sometimes there.
    expect(matchedTurnContexts).toEqual([{ query: "Where is my order?", route: "direct", visitorContext: { radioso_caller_kind: "human" } }]);
    expect(directiveInputs[0]?.usageContext).toMatchObject({
      surface: "eval",
      requestId: "run-123",
      operation: "directive_match",
    });
    expect(session.directiveSteering).toMatchObject({
      rules: [{ action: "Keep it brief.", source: "directive", lifespan: "response" }],
      matches: [expect.objectContaining({ directive })],
      omissions: [],
    });
  });

  it("carries the turn's resolved visitor context into directive matching", async () => {
    const directive: Directive = {
      name: "high-value-cart",
      condition: { kind: "contextual", description: "the visitor's cart is worth more than 100" },
      action: "Offer the concierge checkout.",
    };
    const session = preparedSession();
    session.directiveSteering = undefined;
    session.resolvedContext = {
      fragments: [],
      renderFragments: [],
      staged: [],
      snapshot: {
        cart_value: 120,
        page_context: { kind: "page_context", pageUrl: "https://shop.example/cart" },
      },
    };
    const { runtime, matchedTurnContexts } = routeScopedDirectiveRuntime([directive]);
    const input = createChatProcessTurnInput({
      session,
      directiveRuntime: runtime,
      dispatcher,
      selector,
      composer,
    });

    await input.directiveMatcher.match({
      turn: {
        agent: input.agent,
        sessionId: input.sessionId,
        inputEvent: input.inputEvent,
        history: [],
        stagedContext: [],
        steering: [],
      },
      directives: input.directives,
    });

    expect(matchedTurnContexts).toEqual([{
      query: "Where is my order?",
      route: "direct",
      visitorContext: {
        cart_value: 120,
        page_context: { pageUrl: "https://shop.example/cart" },
        // Radioso's own fact about the turn, always present so a directive can be scoped to it.
        radioso_caller_kind: "human",
      },
    }]);
  });

  it("passes directive match usage context with the chat turn identifiers", async () => {
    const directive: Directive = {
      name: "brief",
      condition: { kind: "always" },
      action: "Keep it brief.",
    };
    const session = preparedSession();
    session.directiveSteering = undefined;
    const directiveInputs: DirectiveSteerInput[] = [];
    const runtime: RouteScopedDirectiveRuntime = {
      grantedDirectives: async () => [],
      matcher: {
        async match(): Promise<DirectiveMatch[]> {
          throw new Error("chat turn adapter should use matchCandidates");
        },
      },
      directivesFor(input) {
        directiveInputs.push(input);
        return [directive];
      },
      async resolveMatches(_input, matches): Promise<DirectiveSteeringResult> {
        return {
          rules: matches.map((match) => ({
            action: match.directive.action,
            source: "directive",
            lifespan: "response",
          })),
          matches,
          omissions: [],
        };
      },
      async matchAndResolve(): Promise<DirectiveSteeringResult> {
        throw new Error("chat turn adapter should use matchCandidates");
      },
      async matchAndResolveWithClassifications(): Promise<DirectiveSteeringResult> {
        throw new Error("matchAndResolveWithClassifications not used in this test");
      },
      async matchCandidates(input, directives): Promise<DirectiveMatch[]> {
        directiveInputs.push(input);
        return directives.map((candidate) => ({
          directive: candidate,
          selectionMode: "deterministic",
          selectionReason: "test matcher",
        }));
      },
      async steer(): Promise<DirectiveSteeringResult> {
        throw new Error("steer should not pre-resolve chat engine directives");
      },
    };
    const input = createChatProcessTurnInput({
      session,
      directiveRuntime: runtime,
      dispatcher,
      selector,
      composer,
    });

    await input.directiveMatcher.match({
      turn: {
        agent: input.agent,
        sessionId: input.sessionId,
        inputEvent: input.inputEvent,
        history: [],
        stagedContext: [],
        steering: [],
      },
      directives: input.directives,
    });

    expect(directiveInputs.at(-1)).toMatchObject({
      workspaceId: "workspace_1",
      usageContext: {
        workspaceId: "workspace_1",
        conversationId: "conv_1",
        messageId: "msg_1",
        surface: "chat",
        operation: "directive_match",
        attemptKey: "msg_1:directive_match",
      },
    });
  });

  it("keeps route-scoped retrieval directives eligible before the engine resolves the turn route", async () => {
    const directDirective: Directive = {
      name: "direct-tone",
      condition: { kind: "always" },
      action: "Answer conversationally.",
    };
    const retrievalDirective: Directive = {
      name: "retrieval-grounding",
      condition: { kind: "always" },
      action: "Use retrieved context.",
    };
    const session = preparedSession();
    session.directiveSteering = undefined;
    const sessionRef = { current: session };
    const matchedDirectiveNames: string[][] = [];
    const runtime: RouteScopedDirectiveRuntime = {
      grantedDirectives: async () => [],
      directivesFor(input) {
        const route = input.turnContext?.route;
        return [
          ...(route === "direct" ? [directDirective] : []),
          ...(route === "retrieval" ? [retrievalDirective] : []),
          ...(input.additionalDirectives ?? []),
        ];
      },
      matcher: {
        async match(): Promise<DirectiveMatch[]> {
          throw new Error("chat turn adapter should use matchCandidates");
        },
      },
      async resolveMatches(_input, matches): Promise<DirectiveSteeringResult> {
        return {
          rules: matches.map((match) => ({
            action: match.directive.action,
            source: "directive",
            lifespan: "response",
          })),
          matches,
          omissions: [],
        };
      },
      async matchAndResolve(): Promise<DirectiveSteeringResult> {
        throw new Error("chat turn adapter should use matchCandidates");
      },
      async matchAndResolveWithClassifications(): Promise<DirectiveSteeringResult> {
        throw new Error("matchAndResolveWithClassifications not used in this test");
      },
      async matchCandidates(_input, directives): Promise<DirectiveMatch[]> {
        matchedDirectiveNames.push(directives.map((directive) => directive.name));
        return directives.map((directive) => ({
          directive,
          selectionMode: "deterministic" as const,
          selectionReason: "test matcher",
        }));
      },
      async steer(): Promise<DirectiveSteeringResult> {
        throw new Error("steer should not pre-resolve chat engine directives");
      },
    };
    const input = createChatProcessTurnInput({
      session,
      getSession: () => sessionRef.current,
      directiveRuntime: runtime,
      dispatcher,
      selector,
      composer,
    });

    expect(input.directives.map((directive) => directive.name)).toEqual(["direct-tone", "retrieval-grounding"]);

    sessionRef.current = { ...sessionRef.current, turnRoute: "retrieval" };
    await expect(input.directiveMatcher.match({
      turn: {
        agent: input.agent,
        sessionId: input.sessionId,
        inputEvent: input.inputEvent,
        history: [],
        stagedContext: [],
        steering: [],
      },
      directives: input.directives,
    })).resolves.toEqual([
      expect.objectContaining({
        directive: retrievalDirective,
        selectionReason: "test matcher",
      }),
    ]);

    expect(matchedDirectiveNames).toEqual([["retrieval-grounding"]]);
    expect(sessionRef.current.directiveSteering).toMatchObject({
      rules: [{ action: "Use retrieved context.", source: "directive", lifespan: "response" }],
      matches: [expect.objectContaining({ directive: retrievalDirective })],
      omissions: [],
    });
  });

  it("stores directive steering on the latest prepared session when matching spans session replacement", async () => {
    const directive: Directive = {
      name: "retrieval-grounding",
      condition: { kind: "always" },
      action: "Use retrieved context.",
    };
    const session = preparedSession();
    session.directiveSteering = undefined;
    const sessionRef = { current: session };
    let resolveMatch: (() => void) | undefined;
    const matchingStarted = new Promise<void>((resolve) => {
      resolveMatch = resolve;
    });
    const runtime: RouteScopedDirectiveRuntime = {
      grantedDirectives: async () => [],
      directivesFor(input) {
        return input.turnContext?.route === "retrieval" ? [directive] : [];
      },
      matcher: {
        async match(): Promise<DirectiveMatch[]> {
          throw new Error("chat turn adapter should use matchCandidates");
        },
      },
      async resolveMatches(_input, matches): Promise<DirectiveSteeringResult> {
        return {
          rules: matches.map((match) => ({
            action: match.directive.action,
            source: "directive",
            lifespan: "response",
          })),
          matches,
          omissions: [],
        };
      },
      async matchAndResolve(): Promise<DirectiveSteeringResult> {
        throw new Error("chat turn adapter should use matchCandidates");
      },
      async matchAndResolveWithClassifications(): Promise<DirectiveSteeringResult> {
        throw new Error("matchAndResolveWithClassifications not used in this test");
      },
      async matchCandidates(_input, directives): Promise<DirectiveMatch[]> {
        await matchingStarted;
        return directives.map((candidate) => ({
          directive: candidate,
          selectionMode: "deterministic" as const,
          selectionReason: "test matcher",
        }));
      },
      async steer(): Promise<DirectiveSteeringResult> {
        throw new Error("steer should not pre-resolve chat engine directives");
      },
    };
    const input = createChatProcessTurnInput({
      session,
      getSession: () => sessionRef.current,
      directiveRuntime: runtime,
      dispatcher,
      selector,
      composer,
    });
    sessionRef.current = { ...sessionRef.current, turnRoute: "retrieval" };

    const matchPromise = input.directiveMatcher.match({
      turn: {
        agent: input.agent,
        sessionId: input.sessionId,
        inputEvent: input.inputEvent,
        history: [],
        stagedContext: [],
        steering: [],
      },
      directives: input.directives,
    });
    const replacedSession = { ...sessionRef.current, directiveSteering: undefined };
    sessionRef.current = replacedSession;
    resolveMatch?.();

    await expect(matchPromise).resolves.toEqual([
      expect.objectContaining({
        directive,
        selectionReason: "test matcher",
      }),
    ]);
    expect(session.directiveSteering).toBeUndefined();
    expect(replacedSession.directiveSteering).toMatchObject({
      rules: [{ action: "Use retrieved context.", source: "directive", lifespan: "response" }],
      matches: [expect.objectContaining({ directive })],
      omissions: [],
    });
  });

  it("adds the resolved agent's authored directives to the engine candidate catalog", () => {
    const builtIn: Directive = {
      name: "brief",
      condition: { kind: "always" },
      action: "Keep it brief.",
      priority: 60,
    };
    const session = preparedSession();
    session.directiveSteering = undefined;
    session.agent = {
      ...session.agent,
      authoredDirectives: [{
        id: "directive_1",
        agentId: "agent_1",
        name: "agent-tone",
        condition: { kind: "always" },
        action: "Use the saved agent tone.",
        priority: null,
        binding: null,
        lifecycle: null,
        requiredCapabilities: [],
        dependsOn: [],
        excludes: [],
        routes: [],
        surfaces: [],
        tags: [],
        description: null,
        enabled: true,
        metadata: {},
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
        updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      }],
    };
    const { runtime, directiveInputs } = routeScopedDirectiveRuntime([builtIn]);

    const input = createChatProcessTurnInput({
      session,
      directiveRuntime: runtime,
      dispatcher,
      selector,
      composer,
    });

    expect(input.directives.map((directive) => ({
      name: directive.name,
      action: directive.action,
      priority: directive.priority,
    }))).toEqual([
      { name: "brief", action: "Keep it brief.", priority: 60 },
      { name: "agent-tone", action: "Use the saved agent tone.", priority: 50 },
    ]);
    expect(directiveInputs[0]?.additionalDirectives?.map((directive) => directive.name)).toEqual(["agent-tone"]);
  });

  it("excludes a disabled authored directive from the engine candidate catalog (#1111)", () => {
    const session = preparedSession();
    session.directiveSteering = undefined;
    session.agent = {
      ...session.agent,
      authoredDirectives: [{
        id: "directive_1",
        agentId: "agent_1",
        name: "agent-tone",
        condition: { kind: "always" },
        action: "Use the saved agent tone.",
        priority: null,
        binding: null,
        lifecycle: null,
        requiredCapabilities: [],
        dependsOn: [],
        excludes: [],
        routes: [],
        surfaces: [],
        tags: [],
        description: null,
        enabled: false,
        metadata: {},
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
        updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      }],
    };
    const { runtime, directiveInputs } = routeScopedDirectiveRuntime([]);

    const input = createChatProcessTurnInput({
      session,
      directiveRuntime: runtime,
      dispatcher,
      selector,
      composer,
    });

    expect(input.directives).toEqual([]);
    expect(directiveInputs[0]?.additionalDirectives).toEqual([]);
  });

  it("hands the engine the yield the routine attempt already took this turn (#1377)", () => {
    const session = preparedSession();
    const routineYield = {
      sessionId: "conv_1",
      inputEventId: "msg_1",
      routineId: "booking",
      executionId: "run_1",
      pendingStep: { stepId: "ask_dates", instruction: "Ask for the dates.", missingSlotKeys: ["arrival"] },
    };

    expect(createChatProcessTurnInput({ session, dispatcher, selector, composer }).routineYield).toBeUndefined();
    session.routineYield = routineYield;
    expect(createChatProcessTurnInput({ session, dispatcher, selector, composer }).routineYield).toEqual(routineYield);
  });

  it("hands the engine the zone the chat turn resolved, so routines and skills read the same today", () => {
    const session = preparedSession();

    expect(createChatProcessTurnInput({ session, dispatcher, selector, composer })).not.toHaveProperty("referenceTimeZone");
    session.referenceTimeZone = { timeZone: "America/Los_Angeles", source: "visitor" };
    expect(createChatProcessTurnInput({ session, dispatcher, selector, composer }).referenceTimeZone)
      .toEqual({ timeZone: "America/Los_Angeles", source: "visitor" });
    expect(buildChatTurnContext(session).referenceTimeZone).toEqual({ timeZone: "America/Los_Angeles", source: "visitor" });
  });

  it("gives the turn's routine passes no way to overwrite the yield the answer leads back to (#1377)", () => {
    // The coverage-gated pass that runs after the evidence reuses this input. Only the
    // pre-evidence attempt (`createAttemptRoutineInput`) records a yield on the session.
    const input = createChatProcessTurnInput({ session: preparedSession(), dispatcher, selector, composer });

    expect(input).not.toHaveProperty("routineYieldSink");
  });

  it("fails closed when a caller tries to use the placeholder model gateway", async () => {
    const input = createChatProcessTurnInput({
      session: preparedSession(),
      dispatcher,
      selector,
      composer,
    });

    await expect(input.modelGateway.complete({ messages: [] })).rejects.toThrow(
      "conversation_model_gateway_not_configured",
    );
  });
});

describe("createAttemptRoutineInput", () => {
  it("records a routine yield on the session, where the grounded turn that follows reads it (#1377)", () => {
    const session = preparedSession();
    const routineYield = {
      sessionId: "conv_1",
      inputEventId: "msg_1",
      routineId: "booking",
      pendingStep: { stepId: "ask_dates", instruction: "Ask for the dates.", missingSlotKeys: [] },
    };

    createAttemptRoutineInput({ session }).routineYieldSink?.yielded(routineYield);

    expect(session.routineYield).toEqual(routineYield);
    expect(createChatProcessTurnInput({ session, dispatcher, selector, composer }).routineYield).toEqual(routineYield);
  });

  it("hands the answer the routine activation declined this turn, so its trace says which routine and why (#1927)", () => {
    const session = preparedSession();
    const routineDecline = {
      sessionId: "conv_1",
      inputEventId: "msg_1",
      decisionMetadata: {
        consideredCandidates: [{ id: "book-course", label: "Book a course", confidence: 0.87, payload: {} }],
        decision: { kind: "none" as const },
        reason: "information_ask" as const,
      },
    };

    expect(createChatProcessTurnInput({ session, dispatcher, selector, composer })).not.toHaveProperty("routineDecline");
    createAttemptRoutineInput({ session }).routineYieldSink?.declined?.(routineDecline);

    expect(createChatProcessTurnInput({ session, dispatcher, selector, composer }).routineDecline).toEqual(routineDecline);
  });

  it("hands the routine a pick of one of its step's cards as a structured fact, and no other pick (#1763)", () => {
    const session = preparedSession();
    session.itemSelection = {
      messageId: "msg_cards",
      blockId: "b1",
      key: "/results/1",
      title: "Villa Rosa",
      link: "https://homes.example/villa-rosa",
      routineStep: { routineId: "homes", stepId: "choose", slot: "chosen_home" },
      fields: { id: "h-2" },
    };

    expect(createAttemptRoutineInput({ session }).inputEvent.itemSelection).toEqual({
      routineId: "homes",
      stepId: "choose",
      messageId: "msg_cards",
      slot: "chosen_home",
      item: { key: "/results/1", title: "Villa Rosa", link: "https://homes.example/villa-rosa", fields: { id: "h-2" } },
    });

    session.itemSelection = { messageId: "msg_cards", blockId: "b1", key: "image-1", title: "Garden room" };
    expect(createAttemptRoutineInput({ session }).inputEvent).not.toHaveProperty("itemSelection");
  });

  it("hands the routine the items its latest presentation showed, as cards or listed in text (#1763)", () => {
    const session = preparedSession();
    const block = (origin: Record<string, unknown>, selection: "single" | "none") => ({
      type: "item_list", id: "b1", layout: "list", selection, caption: "Homes",
      items: [{ key: "/results/1", title: "Villa Rosa", actions: [{ type: "open", url: "https://homes.example/villa-rosa" }], fields: { id: "h-2" } }],
      origin: { kind: "routine_step", skillName: "search_homes", routineId: "homes", ...origin },
    });
    const message = (id: string, metadata: Record<string, unknown>) =>
      ({ id, conversationId: "conv_1", workspaceId: "ws_1", role: "assistant", content: "Homes", metadata, createdAt: new Date() }) as never;
    session.history = [
      message("msg_old", { blocks: [block({ stepId: "choose", executionId: "run-1", slot: "chosen_home" }, "single")] }),
      message("msg_listed", { listedItems: [block({ stepId: "choose", executionId: "run-1", slot: "chosen_home" }, "none")] }),
      message("msg_plain", {}),
    ];

    expect(createAttemptRoutineInput({ session }).inputEvent.shownItems).toEqual({
      routineId: "homes",
      stepId: "choose",
      executionId: "run-1",
      messageId: "msg_listed",
      items: [{ key: "/results/1", title: "Villa Rosa", link: "https://homes.example/villa-rosa", fields: { id: "h-2" } }],
    });
    session.history = [message("msg_plain", {})];
    expect(createAttemptRoutineInput({ session }).inputEvent).not.toHaveProperty("shownItems");
  });

  it("hands the routine attempt the zone the chat turn resolved", () => {
    const session = preparedSession();
    session.referenceTimeZone = { timeZone: "America/Los_Angeles", source: "visitor" };

    expect(createAttemptRoutineInput({ session }).referenceTimeZone)
      .toEqual({ timeZone: "America/Los_Angeles", source: "visitor" });
  });

  it("wires directive candidates and matcher through the routine turn input", async () => {
    const directive: Directive = {
      name: "routine-tone",
      condition: { kind: "always" },
      action: "Keep the routine answer precise.",
      priority: 60,
    };
    const session = preparedSession();
    session.directiveSteering = undefined;
    const { runtime, matchedTurnContexts } = routeScopedDirectiveRuntime([directive]);

    const input = createAttemptRoutineInput({
      session,
      accountId: "account_1",
      directiveRuntime: runtime,
    });

    expect(input.directives).toEqual([directive]);
    expect(input.directiveMatcher).toBeDefined();
    const directiveMatcher = input.directiveMatcher;
    const directives = input.directives;
    if (!directiveMatcher || !directives) {
      throw new Error("routine directive wiring missing");
    }
    await expect(directiveMatcher.match({
      turn: {
        agent: input.agent,
        sessionId: input.sessionId,
        inputEvent: input.inputEvent,
        history: [],
        stagedContext: [],
        steering: [],
      },
      directives,
    })).resolves.toEqual([
      expect.objectContaining({
        directive,
        selectionReason: "test matcher",
      }),
    ]);
    // Caller kind is stated on every turn, including a turn with no context variables at all:
    // an operator cannot write a condition against a key that is only sometimes there.
    expect(matchedTurnContexts).toEqual([{ query: "Where is my order?", route: "direct", visitorContext: { radioso_caller_kind: "human" } }]);
    expect(session.directiveSteering).toMatchObject({
      rules: [{ action: "Keep the routine answer precise.", source: "directive", lifespan: "response" }],
      matches: [expect.objectContaining({ directive })],
      omissions: [],
    });
  });
});

describe("directive lifecycle memory (#865)", () => {
  const onceDirective: Directive = {
    name: "intro",
    condition: { kind: "always" },
    action: "Introduce yourself.",
    lifecycle: { kind: "once_per_conversation" },
  };

  const matchOnce = async (session: PreparedSession, store: DirectiveStateStore) => {
    const { runtime } = routeScopedDirectiveRuntime([onceDirective]);
    const input = createChatProcessTurnInput({
      session,
      directiveRuntime: runtime,
      directiveStateStore: store,
      dispatcher,
      selector,
      composer,
      getSession: () => session,
    });
    return input.directiveMatcher.match({
      turn: {
        agent: input.agent,
        sessionId: input.sessionId,
        inputEvent: input.inputEvent,
        history: [],
        stagedContext: [],
        steering: [],
      },
      directives: [onceDirective],
    });
  };

  it("fires a once_per_conversation directive on the first turn, then suppresses it after commit", async () => {
    const store = inMemoryDirectiveStateStore();

    const firstTurn = preparedSession();
    const firstMatches = await matchOnce(firstTurn, store);
    expect(firstMatches.map((m) => m.directive.name)).toEqual(["intro"]);
    // The lifecycle commit runs at turn completion; flush the per-turn deferred store.
    await firstTurn.directiveStateStore?.commit();

    const secondTurn = preparedSession();
    const secondMatches = await matchOnce(secondTurn, store);
    expect(secondMatches).toEqual([]);
    expect(secondTurn.directiveSteering?.lifecycleSuppressed).toEqual([
      { directiveName: "intro", lifecycle: { kind: "once_per_conversation" } },
    ]);
  });

  it("captures and suppresses once_per_conversation firing on the fused-plan fast path with zero gateway calls", async () => {
    const store = inMemoryDirectiveStateStore();
    const contextualOnce: Directive = {
      name: "refund-intro",
      condition: { kind: "contextual", description: "when the customer first asks about refunds" },
      action: "Introduce the refund policy.",
      lifecycle: { kind: "once_per_conversation" },
    };
    const throwingGatewayFactory = {
      create: vi.fn(async () => {
        throw new Error("directive gateway must not be created on the fused fast path");
      }),
    };
    const runtime = createRouteScopedDirectiveSteering({
      capabilityPolicy: new DefaultAllowCapabilityPolicy(),
      registrations: [{ directive: contextualOnce }],
      directiveMatchGatewayFactory: throwingGatewayFactory,
    });
    const plannedHandle: NonNullable<PreparedSession["turnPlan"]> = {
      resolve: async () => ({
        status: "planned",
        plan: {
          route: "direct",
          framing: { isIdentityQuestion: false },
          routineRankings: [],
          directiveClassifications: [{ name: "refund-intro", matched: true, confidence: 0.9 }],
          requestPresent: false,
          openQuestion: false,
          rewritePresent: false,
          quickReply: { kind: "none", text: "" },
        },
        prepared: null,
      }),
      bypass: () => {},
    };
    const matchPlanned = async (session: PreparedSession) => {
      session.turnPlan = plannedHandle;
      const input = createChatProcessTurnInput({
        session,
        directiveRuntime: runtime,
        directiveStateStore: store,
        dispatcher,
        selector,
        composer,
        getSession: () => session,
      });
      return input.directiveMatcher.match({
        turn: {
          agent: input.agent,
          sessionId: input.sessionId,
          inputEvent: input.inputEvent,
          history: [],
          stagedContext: [],
          steering: [],
        },
        directives: [contextualOnce],
      });
    };

    const firstTurn = preparedSession();
    const firstMatches = await matchPlanned(firstTurn);
    expect(firstMatches.map((m) => m.directive.name)).toEqual(["refund-intro"]);
    await firstTurn.directiveStateStore?.commit();

    const secondTurn = preparedSession();
    const secondMatches = await matchPlanned(secondTurn);
    expect(secondMatches).toEqual([]);
    expect(secondTurn.directiveSteering?.lifecycleSuppressed).toEqual([
      { directiveName: "refund-intro", lifecycle: { kind: "once_per_conversation" } },
    ]);
    expect(throwingGatewayFactory.create).not.toHaveBeenCalled();
  });

  it("applies a same-named contextual classification only to its current route", async () => {
    const directDirective: Directive = {
      name: "shared-name",
      condition: { kind: "contextual", description: "when the user acknowledges the answer" },
      action: "Use the direct-route response style.",
    };
    const retrievalDirective: Directive = {
      name: "shared-name",
      condition: { kind: "contextual", description: "when the user asks for account records" },
      action: "Use the retrieval-route response style.",
    };
    const throwingGatewayFactory = {
      create: vi.fn(async () => {
        throw new Error("directive gateway must not be created on the fused fast path");
      }),
    };
    const runtime = createRouteScopedDirectiveSteering({
      capabilityPolicy: new DefaultAllowCapabilityPolicy(),
      registrations: [
        { directive: directDirective, routes: ["direct"] },
        { directive: retrievalDirective, routes: ["retrieval"] },
      ],
      directiveMatchGatewayFactory: throwingGatewayFactory,
    });
    const session = preparedSession();
    session.turnRoute = "direct";
    session.turnPlan = {
      resolve: async () => ({
        status: "planned",
        plan: {
          route: "direct",
          framing: { isIdentityQuestion: false },
          routineRankings: [],
          directiveClassifications: [
            { name: 'route:["direct","shared-name"]', matched: true, confidence: 0.9 },
            { name: 'route:["retrieval","shared-name"]', matched: false, confidence: 0.9 },
          ],
          requestPresent: false,
          openQuestion: false,
          rewritePresent: false,
          quickReply: { kind: "none", text: "" },
        },
        prepared: null,
      }),
      bypass: () => {},
    };
    const input = createChatProcessTurnInput({
      session,
      directiveRuntime: runtime,
      dispatcher,
      selector,
      composer,
    });

    const matches = await input.directiveMatcher.match({
      turn: {
        agent: input.agent,
        sessionId: input.sessionId,
        inputEvent: input.inputEvent,
        history: [],
        stagedContext: [],
        steering: [],
      },
      directives: input.directives,
    });

    expect(matches.map((match) => match.directive.action)).toEqual([
      "Use the direct-route response style.",
    ]);
    expect(throwingGatewayFactory.create).not.toHaveBeenCalled();
  });

  it("does not persist firing memory for conversations without a tracked-lifecycle directive", async () => {
    const store = inMemoryDirectiveStateStore();
    const loadSpy = vi.spyOn(store, "save");
    const repeatable: Directive = { name: "brief", condition: { kind: "always" }, action: "Be brief." };
    const { runtime } = routeScopedDirectiveRuntime([repeatable]);
    const session = preparedSession();
    const input = createChatProcessTurnInput({
      session,
      directiveRuntime: runtime,
      directiveStateStore: store,
      dispatcher,
      selector,
      composer,
      getSession: () => session,
    });
    await input.directiveMatcher.match({
      turn: {
        agent: input.agent,
        sessionId: input.sessionId,
        inputEvent: input.inputEvent,
        history: [],
        stagedContext: [],
        steering: [],
      },
      directives: [repeatable],
    });
    await session.directiveStateStore?.commit();
    expect(loadSpy).not.toHaveBeenCalled();
  });

  it("advances an existing lifecycle turn sequence on an intervening repeatable-only route", async () => {
    const store = inMemoryDirectiveStateStore();
    await store.save({
      sessionId: "conv_1",
      state: { turnSeq: 1, firings: { nudge: { lastFiredTurn: 0, count: 1 } } },
    });
    const repeatable: Directive = { name: "brief", condition: { kind: "always" }, action: "Be brief." };
    const { runtime } = routeScopedDirectiveRuntime([repeatable]);
    const session = preparedSession();
    const input = createChatProcessTurnInput({
      session,
      directiveRuntime: runtime,
      directiveStateStore: store,
      dispatcher,
      selector,
      composer,
      getSession: () => session,
    });

    await input.directiveMatcher.match({
      turn: {
        agent: input.agent,
        sessionId: input.sessionId,
        inputEvent: input.inputEvent,
        history: [],
        stagedContext: [],
        steering: [],
      },
      directives: [repeatable],
    });
    await session.directiveStateStore?.commit();

    expect(await store.load({ sessionId: "conv_1" })).toEqual({
      turnSeq: 2,
      firings: { nudge: { lastFiredTurn: 0, count: 1 } },
    });
  });
});
