import { describe, expect, it } from "vitest";

import type { ChatGateway, ChatGatewayInput } from "../../../src/modules/chat/contracts/chatGateway.js";
import { AssistantSuggestionExpansionService } from "../../../src/modules/chat/services/assistantSuggestionExpansionService.js";
import { ChatAnswerPresenter } from "../../../src/modules/chat/services/chatAnswerPresenter.js";
import { ChatAnswerSupport } from "../../../src/modules/chat/services/chatAnswerSupport.js";
import type { PreparedSession } from "../../../src/modules/chat/services/chatSessionPreparer.js";
import type { FallbackReplyComposer } from "../../../src/modules/chat/services/fallbackReplyComposer.js";
import { composeGroundedAnswerSystemPrompt } from "../../../src/modules/chat/services/groundedAnswerPromptComposer.js";
import { RetrievalAnswerComposer } from "../../../src/modules/chat/services/retrievalTurnSkill.js";
import type { TurnStreamResult } from "../../../src/modules/chat/services/turnOutcome.js";
import { buildTurnPlanningPrompt, parseTurnPlan } from "../../../src/modules/chat/services/turnPlanService.js";
import { buildTurnPlanResponseFormat } from "../../../src/modules/chat/services/turnPlanWireFormat.js";
import { normalizeTurnRouting } from "../../../src/modules/chat/services/turnRouter.js";
import type { RetrievalPipelineResult } from "../../../src/modules/retrieval/public.js";
import { loadPromptTemplate } from "../../../src/shared/infra/prompts/promptLoader.js";

// #1963: a visitor who asks the agent to write their own message, or accepts an earlier offer
// to, is classified by the planner, and code answers that turn through a narrow decline.

const planJson = (overrides: Record<string, unknown> = {}): string =>
  JSON.stringify({
    intentTopic: "the email to the team",
    isIdentityQuestion: false,
    route: "retrieval",
    rewrite: {
      subjectMentions: [],
      resolutionNote: "asks what to put in the email to info@example.org",
      turnKind: "referential_followup",
      proposedActiveSubject: "book presentation proposal",
      relatedEntities: [],
      rewrittenQuery: "What should the proposal email say?",
      semanticQuery: "book presentation proposal email",
      lexicalQuery: "presentazione libro",
      queryShape: "general_grounding",
      temporalQueryMode: "none",
      requestedDateRange: null,
      retrievalSubqueries: [],
      unresolved: false,
      confidence: 0.9,
    },
    responseLanguage: "Italian",
    responseLanguageTag: "it",
    ...overrides,
  });

const noCandidates = { routineIds: [], directiveNames: new Set<string>() };

describe("the planner's classification of a request to write the user's own message", () => {
  it("asks for it as a required boolean right after the response language, so every field before it keeps its place", () => {
    const format = buildTurnPlanResponseFormat({ routineIds: [], directiveNames: [] });
    const keys = Object.keys(format.schema.properties as Record<string, unknown>);
    const required = format.schema.required as string[];

    expect((format.schema.properties as Record<string, unknown>).asksToWriteUserMessage).toEqual({ type: "boolean" });
    expect(keys.indexOf("asksToWriteUserMessage")).toBe(keys.indexOf("responseLanguageTag") + 1);
    expect(required.indexOf("asksToWriteUserMessage")).toBe(required.indexOf("responseLanguageTag") + 1);
    expect(keys.slice(0, keys.indexOf("asksToWriteUserMessage"))).toEqual([
      "intentTopic",
      "isIdentityQuestion",
      "route",
      "rewrite",
      "responseLanguage",
      "responseLanguageTag",
    ]);
  });

  it("defines it in the planning rules and asks for it in the schema-less output shape", () => {
    const { systemPrompt } = buildTurnPlanningPrompt({
      query: "e cosa ci scrivo nella mail?",
      history: [],
      routineCandidates: [],
      directiveCandidates: [],
      today: "2026-12-08 (Tuesday)",
    });

    expect(systemPrompt).toMatch(/^asksToWriteUserMessage: /m);
    expect(systemPrompt).toContain('"responseLanguage":"string|null","responseLanguageTag":"string|null","asksToWriteUserMessage":false');
  });

  it("carries the planner's answer into the turn framing, on either route", () => {
    expect(parseTurnPlan(planJson({ asksToWriteUserMessage: true }), noCandidates)?.framing.asksToWriteUserMessage).toBe(true);
    expect(parseTurnPlan(planJson({ asksToWriteUserMessage: false }), noCandidates)?.framing.asksToWriteUserMessage).toBe(false);
    expect(parseTurnPlan(planJson({ route: "direct", rewrite: null, asksToWriteUserMessage: true }), noCandidates)?.framing)
      .toMatchObject({ asksToWriteUserMessage: true });
  });

  it("leaves the framing unclassified when a schema-less plan gives no answer", () => {
    const plan = parseTurnPlan(planJson(), noCandidates);

    expect(plan).not.toBeNull();
    expect(plan?.framing).not.toHaveProperty("asksToWriteUserMessage");
  });

  it("keeps the plan and leaves the framing unclassified when the answer is not a boolean", () => {
    for (const unusable of ["yes", null, 1]) {
      const plan = parseTurnPlan(planJson({ asksToWriteUserMessage: unusable }), noCandidates);

      expect(plan?.route).toBe("retrieval");
      expect(plan?.framing).not.toHaveProperty("asksToWriteUserMessage");
    }
  });

  it("keeps the framing unclassified on a staged route that returns no answer", () => {
    expect(normalizeTurnRouting({ route: "retrieval", isIdentityQuestion: false })).toEqual({
      route: "retrieval",
      framing: { intentTopic: undefined, isIdentityQuestion: false },
    });
    expect(normalizeTurnRouting({ route: "retrieval", asksToWriteUserMessage: true }).framing.asksToWriteUserMessage).toBe(true);
  });
});

const conversationIntentSnapshot = { recentTurns: [], activeSubject: undefined, activeGoal: undefined, openQuestions: [] };

const groundedInput = {
  baseSystemPrompt: "BASE",
  suggestedQuestionsEnabled: true,
  suggestedQuestionsCount: 3,
  hasRetrievedContexts: true,
  conversationIntentSnapshot,
  retrievalSenseOfferAlternatives: [{ label: "Courses", description: "the course list" }],
};

const declineSection = () => loadPromptTemplate("chat/message-writing-decline.md");
const responseGuidance = () => loadPromptTemplate("chat/answer-coverage-response-guidance.md");
const declineExamples = () => loadPromptTemplate("chat/answer-envelope-decline-examples.md");

describe("the grounded answer prompt for a request to write the visitor's message", () => {
  it("renders the message-writing decline in place of the coverage response guidance and the envelope's decline examples", () => {
    const { systemPrompt } = composeGroundedAnswerSystemPrompt({ ...groundedInput, asksToWriteUserMessage: true });

    expect(systemPrompt).toContain(declineSection());
    expect(systemPrompt).not.toContain(responseGuidance());
    expect(systemPrompt).not.toContain(declineExamples());
    expect(systemPrompt).toContain(loadPromptTemplate("chat/answer-coverage-head.md"));
    expect(systemPrompt).toContain("Output envelope");
    expect(systemPrompt).toContain("Partial example:");
  });

  it("offers nothing in its place: no follow-up questions and no other sense of the request", () => {
    const declined = composeGroundedAnswerSystemPrompt({ ...groundedInput, asksToWriteUserMessage: true });

    expect(declined.suggestionsExpected).toBe(false);
    expect(declined.systemPrompt).not.toContain(loadPromptTemplate("chat/retrieval-sense-offer.md"));
    expect(declined.conversationContextPrompt).not.toContain("Courses");
  });

  it("commits the scope-boundary decline and points only to a contact path already given", () => {
    expect(declineSection()).toContain("`unanswered_intentional_scope_boundary`");
    expect(declineSection()).toContain("`out_of_scope`");
    expect(declineSection()).toMatch(/contact path/i);
    expect(declineSection()).not.toMatch(/I can help with/i);
    // An out-of-scope decline is presented without citation anchors, so the section asks for none.
    expect(declineSection()).not.toMatch(/Citations/);
  });

  it("leaves a routine's own questions standing: it overrides only offers about the message", () => {
    expect(declineSection()).not.toMatch(/ask the visitor a question/i);
  });

  it("renders the standing guidance and the decline examples on every other grounded turn", () => {
    const standard = composeGroundedAnswerSystemPrompt(groundedInput);

    expect(composeGroundedAnswerSystemPrompt({ ...groundedInput, asksToWriteUserMessage: false })).toEqual(standard);
    expect(standard.systemPrompt).toContain(responseGuidance());
    expect(standard.systemPrompt).toContain(`\n\n${declineExamples()}`);
    expect(standard.systemPrompt).not.toContain(declineSection());
    expect(standard.suggestionsExpected).toBe(true);
  });
});

const ENVELOPE = JSON.stringify({
  coverage: "unanswered_intentional_scope_boundary",
  requestFocus: "writing the visitor's email",
  outcome: "out_of_scope",
  answer: "Writing that email is not something I do; you can send it to info@example.org[[?]].",
  v: 2,
  claims: [[]],
  suggestions: [],
  grounding: "degraded",
});

const session = (framing: PreparedSession["turnFraming"]): PreparedSession => ({
  agent: { id: "agent-1", workspaceId: "workspace-1", chatModelOverride: null } as never,
  conversation: { id: "conversation-1", workspaceId: "workspace-1", sourceChannel: "widget" } as never,
  history: [],
  userMessage: { id: "message-1", content: "e cosa ci scrivo nella mail?" } as never,
  effectiveQuery: "e cosa ci scrivo nella mail?",
  turnRoute: "retrieval",
  turnFraming: framing,
  pageContext: null,
  resolvedContext: { fragments: [], renderFragments: [], staged: [], snapshot: {} },
  directiveSteering: { rules: [], matches: [], omissions: [] },
  retrieval: {
    systemPrompt: "system",
    prompt: "Result 1 (Events): Book presentations for members",
    responseIdentity: null,
    responseSettings: { suggestedQuestionsEnabled: true, suggestedQuestionsCount: 3 },
    diagnostics: {},
    contexts: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Events", content: "Book presentations for members", metadata: {} }],
  } as unknown as RetrievalPipelineResult,
}) as unknown as PreparedSession;

const recordingComposer = (prompts: string[]) => {
  const gateway: ChatGateway = {
    async answer(input: ChatGatewayInput) {
      prompts.push(input.systemPrompt ?? "");
      return ENVELOPE;
    },
    async *streamAnswer(input: ChatGatewayInput) {
      prompts.push(input.systemPrompt ?? "");
      yield ENVELOPE;
    },
  };
  const fallback: FallbackReplyComposer = { composeNoContext: async () => ({ text: "decline", declineReason: "content_gap" }) };
  return new RetrievalAnswerComposer(
    new ChatAnswerSupport(),
    gateway,
    new ChatAnswerPresenter(new AssistantSuggestionExpansionService(), undefined, { supportsGroundedAnswer: () => true }),
    fallback,
    null,
  );
};

const drain = async (generator: AsyncGenerator<string, TurnStreamResult>): Promise<TurnStreamResult> => {
  let step = await generator.next();
  while (!step.done) {
    step = await generator.next();
  }
  return step.value;
};

describe("RetrievalAnswerComposer on a request to write the visitor's message", () => {
  it("answers through the message-writing decline, streamed or not, when the turn's framing asks for it", async () => {
    const prompts: string[] = [];
    const composer = recordingComposer(prompts);
    const asked = session({ isIdentityQuestion: false, asksToWriteUserMessage: true });

    const answered = await composer.composeAnswer(asked, "e cosa ci scrivo nella mail?", "it", undefined);
    await drain(composer.streamAnswer(session({ isIdentityQuestion: false, asksToWriteUserMessage: true }), "e cosa ci scrivo nella mail?", "it", undefined));

    expect(prompts).toHaveLength(2);
    for (const prompt of prompts) {
      expect(prompt).toContain(declineSection());
      expect(prompt).not.toContain(responseGuidance());
    }
    expect(answered.skillOutcome).toBe("out_of_scope");
    expect(answered.suggestions ?? []).toEqual([]);
    expect(asked.directiveSteering?.suggestionBlockRendered).toBe(false);
  });

  it("keeps the standard grounded prompt when the planner said no or gave no answer", async () => {
    const prompts: string[] = [];
    const composer = recordingComposer(prompts);

    await composer.composeAnswer(session({ isIdentityQuestion: false, asksToWriteUserMessage: false }), "q", "it", undefined);
    await composer.composeAnswer(session({ isIdentityQuestion: false }), "q", "it", undefined);

    expect(prompts[0]).toBe(prompts[1]);
    expect(prompts[0]).toContain(responseGuidance());
    expect(prompts[0]).not.toContain(declineSection());
  });

  // A contact routine asks the visitor for the message it will pass on ("just tell them I want to
  // move to Wednesday"); the routine's step, or the lead-back to a parked one, governs that reply.
  it("follows the routine on a turn a routine shapes, whatever the planner said", async () => {
    const prompts: string[] = [];
    const composer = recordingComposer(prompts);
    const asked = { isIdentityQuestion: false, asksToWriteUserMessage: true };
    const stepAction = "Ask what message they want to pass on to the team.";
    const routineStep: PreparedSession = {
      ...session(asked),
      directiveSteering: { rules: [{ action: stepAction, source: "routine", lifespan: "response" }], matches: [], omissions: [] },
    };
    const parkedRoutine: PreparedSession = {
      ...session(asked),
      routineYield: {
        sessionId: "conversation-1",
        routineId: "contact-team",
        pendingStep: { stepId: "ask_message", instruction: stepAction, missingSlotKeys: ["message"] },
      },
    };

    await composer.composeAnswer(routineStep, "just tell them I want to move to Wednesday", "en", undefined);
    await composer.composeAnswer(parkedRoutine, "just tell them I want to move to Wednesday", "en", undefined);

    expect(prompts).toHaveLength(2);
    for (const prompt of prompts) {
      expect(prompt).not.toContain(declineSection());
      expect(prompt).toContain(responseGuidance());
    }
  });
});
