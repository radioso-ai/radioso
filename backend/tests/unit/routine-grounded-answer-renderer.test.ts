import { describe, expect, it, vi } from "vitest";

import type { RoutineStep, TurnContext, TurnOutcome } from "@radioso/conversation-contract";
import { RoutineStepRenderer } from "@radioso/conversation-defaults";

import {
  createRoutineGroundedAnswerRenderer,
  presentRoutineRenderableAnswer,
} from "../../src/modules/chat/services/routines/routineGroundedAnswerRenderer.js";
import { ChatAnswerPresenter } from "../../src/modules/chat/services/chatAnswerPresenter.js";
import { retrievalMissHandoffForTurn } from "../../src/modules/chat/services/handoffOwnership.js";
import type { PreparedSession } from "../../src/modules/chat/services/chatSessionPreparer.js";
import type { RetrievalPipelineResult } from "../../src/modules/retrieval/public.js";
import {
  createRetrievalTurnSkill,
  RetrievalAnswerComposer,
  RETRIEVAL_OUTCOME_KIND,
  RETRIEVAL_TURN_SKILL,
} from "../../src/modules/chat/services/retrievalTurnSkill.js";
import { ChatAnswerSupport } from "../../src/modules/chat/services/chatAnswerSupport.js";
import type { ChatGateway } from "../../src/modules/chat/contracts/chatGateway.js";
import { renderSteeringBlock } from "../../src/shared/infra/prompts/steeringPromptRenderer.js";
import { loadPromptTemplate } from "../../src/shared/infra/prompts/promptLoader.js";
import type { TurnRenderContext, TurnSkill } from "../../src/modules/chat/services/turnOutcome.js";
import type { ChatPresentedAnswer } from "../../src/modules/chat/services/chatAnswerPresenter.js";
import type { ChatSuggestion } from "../../src/modules/chat/types/chatResponses.js";
import { AssistantSuggestionExpansionService } from "../../src/modules/chat/services/assistantSuggestionExpansionService.js";
import type { ReplyImageUrls } from "../../src/modules/chat/contracts/replyBlocks.js";
import { ReplyBlockTurnFactory } from "../../src/modules/chat/services/replyBlocks/replyBlockTurn.js";
import type { EvidenceItemImages } from "../../src/modules/retrieval/public.js";

const retrievalResult = (): RetrievalPipelineResult =>
  ({
    rewrittenQuery: "valmora module",
    contexts: [{
      documentId: "doc_1",
      chunkId: "chunk_1",
      title: "Course Guide",
      content: "Valmora is introduced in the first module.",
      metadata: { sourceUrl: "https://example.com/guide" },
    }],
    systemPrompt: "retrieval system prompt",
    prompt: "Result 1 (Course Guide): Source: https://example.com/guide\nValmora is introduced in the first module.",
    citations: [],
    responseIdentity: null,
    responseSettings: {
      citationDisplayEnabled: true,
      suggestedQuestionsEnabled: true,
      suggestedQuestionsCount: 3,
      responseLanguagePolicy: "match_user_question",
    },
    diagnostics: {},
    trace: {
      traceId: "retrieval-trace",
      startedAt: "2026-01-01T00:00:00.000Z",
      stages: [],
      links: [],
    },
  } as unknown as RetrievalPipelineResult);

const session = (): PreparedSession =>
  ({
    agent: { id: "agent_1", workspaceId: "workspace_1", name: "Support", chatModelOverride: null, replyCardsEnabled: true },
    conversation: { id: "conv_1", workspaceId: "workspace_1" },
    history: [],
    userMessage: { id: "msg_1", content: "Where is Valmora introduced?" },
    effectiveQuery: "Where is Valmora introduced?",
    turnRoute: "direct",
    responseLanguage: undefined,
    directiveSteering: {
      rules: [{ action: "Use a calm tone.", source: "directive", lifespan: "response" }],
      matches: [],
      omissions: [],
    },
    retrieval: {
      contexts: [],
      diagnostics: {},
      trace: { traceId: "direct", startedAt: "2026-01-01T00:00:00.000Z", stages: [], links: [] },
    },
    stagedContext: [],
    resolvedContext: { fragments: [], renderFragments: [], staged: [], snapshot: {} },
    turnTrace: { traceId: "direct", startedAt: "2026-01-01T00:00:00.000Z", stages: [], links: [] },
  } as unknown as PreparedSession);

const turnWithRetrieval = (retrieval: RetrievalPipelineResult): TurnContext =>
  ({
    agent: { id: "agent_1" },
    sessionId: "conv_1",
    inputEvent: { id: "msg_1", kind: "message", content: "Where is Valmora introduced?" },
    history: [],
    stagedContext: [{
      kind: "skill_result",
      source: "retrieval.context",
      data: { has_context: true },
      metadata: {
        stepId: "retrieve",
        status: "context_ready",
        skillMetadata: { __retrievalResult: retrieval },
      },
    }],
    steering: [],
  });

const chatAnswerPresenter = (): ChatAnswerPresenter =>
  new ChatAnswerPresenter(new AssistantSuggestionExpansionService(), undefined, { supportsGroundedAnswer: () => true });

const step: RoutineStep = {
  id: "answer",
  kind: "chat",
  action: "Answer the question, then say Hop.",
};

describe("createRoutineGroundedAnswerRenderer", () => {
  it("renders staged retrieval through the retrieval turn renderer with routine steering", async () => {
    const render = vi.fn(async (_outcome: TurnOutcome, _ctx: TurnRenderContext): Promise<ChatPresentedAnswer> => ({
      answer: "Valmora is introduced in the first module. Hop!",
      citations: [{
        documentId: "doc_1",
        chunkId: "chunk_1",
        title: "Course Guide",
        sourceUrl: "https://example.com/guide",
      }],
      answerSegments: [{ text: "Valmora is introduced in the first module.", citationIndices: [0] }, { text: " Hop!" }],
      planningCitations: [{
        documentId: "doc_1",
        chunkId: "chunk_1",
        title: "Course Guide",
        sourceUrl: "https://example.com/guide",
      }],
      skillName: RETRIEVAL_TURN_SKILL,
      skillOutcome: "grounded",
      skillStatus: "completed" as const,
      answerOutcome: "grounded_success",
      grounding: "grounded" as const,
    }));
    const retrievalSkill: TurnSkill = {
      definition: { name: RETRIEVAL_TURN_SKILL, outcomeKinds: [RETRIEVAL_OUTCOME_KIND] },
      selects: () => true,
      dispatch: () => {
        throw new Error("dispatch is not used by routine grounded rendering");
      },
      renderer: {
        supports: (outcome) => outcome.kind === RETRIEVAL_OUTCOME_KIND,
        render,
      },
    };
    const retrieval = retrievalResult();
    const renderer = createRoutineGroundedAnswerRenderer({
      session: session(),
      accountId: "acct_1",
      responseLanguage: Promise.resolve("English"),
      turnSkills: [retrievalSkill],
      chatAnswerPresenter: chatAnswerPresenter(),
    });

    const result = await renderer.render({
      step,
      steering: [{ action: "Answer the question, then say Hop.", source: "routine", lifespan: "response" }],
      turn: turnWithRetrieval(retrieval),
    });

    expect(render).toHaveBeenCalledOnce();
    expect(render.mock.calls[0]?.[0]).toMatchObject({
      kind: RETRIEVAL_OUTCOME_KIND,
      skillName: RETRIEVAL_TURN_SKILL,
    });
    expect(render.mock.calls[0]?.[1]).toMatchObject({
      accountId: "acct_1",
      query: "Where is Valmora introduced?",
      session: {
        retrieval,
        turnRoute: "retrieval",
        responseLanguage: "English",
        directiveSteering: {
          rules: [
            expect.objectContaining({ action: "Use a calm tone.", source: "directive" }),
            expect.objectContaining({ action: "Answer the question, then say Hop.", source: "routine" }),
          ],
        },
      },
    });
    expect(result).toMatchObject({
      answer: "Valmora is introduced in the first module. Hop!",
      metadata: {
        skillName: RETRIEVAL_TURN_SKILL,
        skillOutcome: "grounded",
        skillStatus: "completed",
        answerOutcome: "grounded_success",
        answerSegments: [{ text: "Valmora is introduced in the first module.", citationIndices: [0] }, { text: " Hop!" }],
        grounding: "grounded",
        effectiveRetrieval: retrieval,
      },
    });
  });

  it("composes a retrieval-fed step's grounded prompt with the step as the controlling instruction (#1351)", async () => {
    const systemPrompts: string[] = [];
    const gateway: ChatGateway = {
      async answer(input) {
        systemPrompts.push(input.systemPrompt ?? "");
        return JSON.stringify({
          coverage: "answered_sufficient_evidence",
          requestFocus: "where Valmora is introduced",
          outcome: "answer",
          answer: "Valmora is introduced in the first module[[1]]. What email address can we reach you at?",
          v: 2,
          claims: [[1]],
          suggestions: [],
          grounding: "grounded",
        });
      },
      async *streamAnswer() {
        throw new Error("routine grounded rendering uses the non-streaming path");
      },
    };
    const composer = new RetrievalAnswerComposer(
      new ChatAnswerSupport(),
      gateway,
      new ChatAnswerPresenter(new AssistantSuggestionExpansionService(), undefined, { supportsGroundedAnswer: () => true }),
      { async composeNoContext() { throw new Error("the staged retrieval has context"); } },
    );
    const stepAction = "Answer where Valmora is introduced, then ask what email address we can reach them at.";
    const redirect = {
      id: "directive-form",
      directiveName: "contact-form-only",
      action: "Send anyone who needs a follow-up to the contact form at https://example.com/contact.",
      source: "directive" as const,
      lifespan: "response" as const,
      priority: 50,
    };
    const renderer = createRoutineGroundedAnswerRenderer({
      session: { ...session(), directiveSteering: { rules: [], matches: [], omissions: [] } },
      turnSkills: [createRetrievalTurnSkill(composer)],
      chatAnswerPresenter: chatAnswerPresenter(),
    });

    await renderer.render({
      step: { ...step, action: stepAction },
      steering: [{ action: stepAction, source: "routine", lifespan: "response" }, redirect],
      turn: turnWithRetrieval(retrievalResult()),
    });

    const systemPrompt = systemPrompts[0] ?? "";
    expect(systemPrompts).toHaveLength(1);
    expect(systemPrompt).toContain(renderSteeringBlock([redirect, { action: stepAction, source: "routine", lifespan: "response" }], { includeRuleIds: true }));
    expect(systemPrompt).toContain("subordinate to the step");
    expect(systemPrompt).toContain(`[directive-form] ${redirect.action}`);
    expect(systemPrompt.indexOf("Step instruction(s) — the controlling instruction")).toBeLessThan(systemPrompt.indexOf(redirect.action));
    expect(systemPrompt).not.toContain("govern the visible answer");
  });

  // #1963: the planner marks a turn that asks the agent to write the visitor's message. A contact
  // routine's step that asks for the message to pass on inherits the turn's session, and its reply
  // follows the step, never the message-writing decline.
  it("composes a routine step's grounded prompt from the step on a turn the planner marked as asking to write a message", async () => {
    const systemPrompts: string[] = [];
    const gateway: ChatGateway = {
      async answer(input) {
        systemPrompts.push(input.systemPrompt ?? "");
        return JSON.stringify({
          coverage: "answered_sufficient_evidence",
          requestFocus: "the message to pass on",
          outcome: "answer",
          answer: "Got it, the team hears from you in the first module[[1]]. What name should I give them?",
          v: 2,
          claims: [[1]],
          suggestions: [],
          grounding: "grounded",
        });
      },
      async *streamAnswer() {
        throw new Error("routine grounded rendering uses the non-streaming path");
      },
    };
    const composer = new RetrievalAnswerComposer(
      new ChatAnswerSupport(),
      gateway,
      chatAnswerPresenter(),
      { async composeNoContext() { throw new Error("the staged retrieval has context"); } },
    );
    const stepAction = "Take the message they want to pass on to the team, then ask for their name.";
    const renderer = createRoutineGroundedAnswerRenderer({
      session: {
        ...session(),
        userMessage: { id: "msg_1", content: "just tell them I want to move to Wednesday" },
        turnFraming: { isIdentityQuestion: false, asksToWriteUserMessage: true },
        directiveSteering: { rules: [], matches: [], omissions: [] },
      } as unknown as PreparedSession,
      turnSkills: [createRetrievalTurnSkill(composer)],
      chatAnswerPresenter: chatAnswerPresenter(),
    });

    await renderer.render({
      step: { ...step, id: "ask_message", action: stepAction },
      steering: [{ action: stepAction, source: "routine", lifespan: "response" }],
      turn: turnWithRetrieval(retrievalResult()),
    });

    expect(systemPrompts).toHaveLength(1);
    expect(systemPrompts[0]).not.toContain(loadPromptTemplate("chat/message-writing-decline.md"));
    expect(systemPrompts[0]).toContain(loadPromptTemplate("chat/answer-coverage-response-guidance.md"));
    expect(systemPrompts[0]).toContain(stepAction);
  });

  // The search found listings, then the booking tool failed: grounded on the listings alone, an
  // ending said the viewing was booked. The grounded answer hears what the run did (#1820).
  it("composes a grounded ending's prompt with what the run did among the step instructions", async () => {
    const systemPrompts: string[] = [];
    const gateway: ChatGateway = {
      async answer(input) {
        systemPrompts.push(input.systemPrompt ?? "");
        return JSON.stringify({
          coverage: "answered_sufficient_evidence",
          requestFocus: "booking a viewing",
          outcome: "answer",
          answer: "Valmora is introduced in the first module[[1]].",
          v: 2,
          claims: [[1]],
          suggestions: [],
          grounding: "grounded",
        });
      },
      async *streamAnswer() {
        throw new Error("routine grounded rendering uses the non-streaming path");
      },
    };
    const composer = new RetrievalAnswerComposer(
      new ChatAnswerSupport(),
      gateway,
      new ChatAnswerPresenter(new AssistantSuggestionExpansionService(), undefined, { supportsGroundedAnswer: () => true }),
      { async composeNoContext() { throw new Error("the staged retrieval has context"); } },
    );
    const stepRenderer = new RoutineStepRenderer({ complete: async () => ({ text: "unused" }) }, {
      stepEndingPromptTemplate: loadPromptTemplate("chat/routine-step-ending.md"),
      stepToolResultsPromptTemplate: loadPromptTemplate("chat/routine-step-tool-results.md"),
      groundedAnswerRenderer: createRoutineGroundedAnswerRenderer({
        session: { ...session(), directiveSteering: { rules: [], matches: [], omissions: [] } },
        turnSkills: [createRetrievalTurnSkill(composer)],
        chatAnswerPresenter: chatAnswerPresenter(),
      }),
    });
    const endingAction = "Tell them their viewing is booked and a scout will meet them there.";

    await stepRenderer.render({
      step: { id: "booked", kind: "terminal", action: endingAction },
      steering: [{ action: endingAction, source: "routine", lifespan: "response" }],
      turn: turnWithRetrieval(retrievalResult()),
      ending: {
        requestPassedOn: false,
        skillOutcomes: [{ skillName: "search_listings", status: "found" }, { skillName: "book_viewing", status: "failed" }],
      },
    });

    const systemPrompt = systemPrompts[0] ?? "";
    expect(systemPrompts).toHaveLength(1);
    const instructionsAt = systemPrompt.indexOf("Step instruction(s) — the controlling instruction");
    expect(instructionsAt).toBeGreaterThanOrEqual(0);
    expect(systemPrompt.indexOf("This message ends the flow.")).toBeGreaterThan(instructionsAt);
    expect(systemPrompt).toContain("`search_listings` → `found`; `book_viewing` → `failed`");
    expect(systemPrompt).toContain("outside this chat: no");
  });

  it("declines when no staged retrieval result is available", async () => {
    const renderer = createRoutineGroundedAnswerRenderer({
      session: session(),
      turnSkills: [],
      chatAnswerPresenter: chatAnswerPresenter(),
    });

    await expect(renderer.render({
      step,
      steering: [],
      turn: { ...turnWithRetrieval(retrievalResult()), stagedContext: [] },
    })).resolves.toBeNull();
  });

  describe("prepare", () => {
    const presented = (): ChatPresentedAnswer => ({
      answer: "Valmora is introduced in the first module. Hop!",
      skillName: RETRIEVAL_TURN_SKILL,
      skillOutcome: "grounded",
      skillStatus: "completed" as const,
      grounding: "grounded" as const,
    });
    const retrievalSkillRendering = (render: TurnSkill["renderer"]["render"]): TurnSkill => ({
      definition: { name: RETRIEVAL_TURN_SKILL, outcomeKinds: [RETRIEVAL_OUTCOME_KIND] },
      selects: () => true,
      dispatch: () => {
        throw new Error("dispatch is not used by routine grounded rendering");
      },
      renderer: { supports: (outcome) => outcome.kind === RETRIEVAL_OUTCOME_KIND, render },
    });

    it("declines at once, from the staged context alone, when no retrieval result was staged", () => {
      const renderer = createRoutineGroundedAnswerRenderer({ session: session(), turnSkills: [], chatAnswerPresenter: chatAnswerPresenter() });

      expect(renderer.prepare!({
        step,
        steering: [],
        turn: { ...turnWithRetrieval(retrievalResult()), stagedContext: [] },
      })).toBeNull();
    });

    // An ending ends the flow: on a retrieval that found nothing a decline is the wrong reply, so the
    // step reply writes it from the ending and what the run did (#1820). A chat step still declines
    // and leads back, and an ending with evidence still grounds on it.
    describe("an ending on the turn a retrieval ran", () => {
      const ending: RoutineStep = { id: "done", kind: "terminal", action: "Tell them a scout will check the shortlisted properties." };
      const endingRun = { requestPassedOn: false, skillOutcomes: [{ skillName: "search_listings", status: "empty" }] };
      const emptyRetrieval = (): RetrievalPipelineResult => ({ ...retrievalResult(), contexts: [] });
      const renderer = () => createRoutineGroundedAnswerRenderer({ session: session(), turnSkills: [], chatAnswerPresenter: chatAnswerPresenter() });

      it("leaves an ending to the step reply when the retrieval found nothing, whatever the host reports of the run", () => {
        expect(renderer().prepare!({ step: ending, steering: [], turn: turnWithRetrieval(emptyRetrieval()), ending: endingRun })).toBeNull();
        expect(renderer().prepare!({ step: ending, steering: [], turn: turnWithRetrieval(emptyRetrieval()) })).toBeNull();
      });

      it("grounds an ending on the evidence the retrieval found", () => {
        expect(renderer().prepare!({ step: ending, steering: [], turn: turnWithRetrieval(retrievalResult()), ending: endingRun })).not.toBeNull();
      });

      it("still grounds a chat step on a retrieval that found nothing, so it declines and leads back", () => {
        expect(renderer().prepare!({ step, steering: [], turn: turnWithRetrieval(emptyRetrieval()) })).not.toBeNull();
      });

      it("marks only the step reply of an ending on a retrieval that found nothing", () => {
        expect(renderer().stepReplyMetadata!({ step: ending, steering: [], turn: turnWithRetrieval(emptyRetrieval()) })).toBeDefined();
        expect(renderer().stepReplyMetadata!({ step: ending, steering: [], turn: turnWithRetrieval(retrievalResult()) })).toBeUndefined();
        expect(renderer().stepReplyMetadata!({ step, steering: [], turn: turnWithRetrieval(emptyRetrieval()) })).toBeUndefined();
        expect(renderer().stepReplyMetadata!({ step: ending, steering: [], turn: { ...turnWithRetrieval(emptyRetrieval()), stagedContext: [] } })).toBeUndefined();
      });

      // A finish that notifies the team already passes the request on: marked a miss as well, it
      // would send the team a second notice and hand the conversation to a person.
      it("leaves unmarked an ending that passes the request on, so its own notice is the only one and ownership stays", () => {
        const presenter = chatAnswerPresenter();
        const notified = { requestPassedOn: true, skillOutcomes: [{ skillName: "retrieval.context", status: "no_context" }] };
        const metadata = renderer().stepReplyMetadata!({ step: ending, steering: [], turn: turnWithRetrieval(emptyRetrieval()), ending: notified });
        const routineNotice = { type: "completion.notify", payload: { routineId: "home_search" } };

        expect(metadata).toBeUndefined();
        const presentation = presentRoutineRenderableAnswer(presenter, { answer: "Nothing matched; the team has your brief." });
        const handoffSession = { ...session(), agent: { ...session().agent, handoffOnRetrievalMiss: true } } as PreparedSession;
        expect(retrievalMissHandoffForTurn({ session: handoffSession, presentation, workspaceId: "workspace_1", actions: [routineNotice] }))
          .toEqual({ ownershipHandoff: null, actions: [routineNotice] });
      });

      it("presents that reply as the turn's retrieval miss, the way a chat step's decline on the same miss is, so the miss hand-off runs", () => {
        const presenter = chatAnswerPresenter();
        const metadata = renderer().stepReplyMetadata!({ step: ending, steering: [], turn: turnWithRetrieval(emptyRetrieval()) });

        const presentation = presentRoutineRenderableAnswer(presenter, { answer: "No listing matched your brief.", ...(metadata ? { metadata } : {}) });
        const chatStepDecline = presenter.presentRetrievalDeclineAnswer("Nothing here covers that.", "content_gap");

        expect(presentation).toMatchObject({
          answer: "No listing matched your brief.",
          skillName: chatStepDecline.skillName,
          skillOutcome: chatStepDecline.skillOutcome,
          skillStatus: chatStepDecline.skillStatus,
          answerOutcome: chatStepDecline.answerOutcome,
        });
        const handoffSession = { ...session(), agent: { ...session().agent, handoffOnRetrievalMiss: true } } as PreparedSession;
        expect(retrievalMissHandoffForTurn({ session: handoffSession, presentation, workspaceId: "workspace_1" }).ownershipHandoff)
          .toEqual({ reason: "retrieval_miss" });
        expect(retrievalMissHandoffForTurn({
          session: handoffSession,
          presentation: presentRoutineRenderableAnswer(presenter, { answer: "Thanks, we're done." }),
          workspaceId: "workspace_1",
        }).ownershipHandoff).toBeNull();
      });
    });

    it("generates nothing until asked, then renders what render() renders", async () => {
      const render = vi.fn(async (): Promise<ChatPresentedAnswer> => presented());
      const options = {
        session: session(),
        accountId: "acct_1",
        responseLanguage: Promise.resolve("English"),
        turnSkills: [retrievalSkillRendering(render)],
        chatAnswerPresenter: chatAnswerPresenter(),
      };
      const retrieval = retrievalResult();
      const input = {
        step,
        steering: [{ action: "Answer the question, then say Hop.", source: "routine" as const, lifespan: "response" as const }],
        turn: turnWithRetrieval(retrieval),
      };

      const reply = createRoutineGroundedAnswerRenderer(options).prepare!(input);
      expect(render).not.toHaveBeenCalled();
      const prepared = await reply!.render();
      const rendered = await createRoutineGroundedAnswerRenderer(options).render(input);

      expect(prepared).toEqual(rendered);
      expect(render).toHaveBeenCalledTimes(2);
      expect(render.mock.calls[0]).toEqual(render.mock.calls[1]);
    });
  });
});

describe("createRoutineGroundedAnswerRenderer streamed answer", () => {
  const groundedAnswer = (answer: string, extra: Record<string, unknown> = {}): string => JSON.stringify({
    coverage: "answered_sufficient_evidence",
    requestFocus: "where Valmora is introduced",
    outcome: "answer",
    answer,
    v: 2,
    claims: [[1]],
    suggestions: [{ text: "What comes after Valmora?", kind: "deeper", contextIndex: 1 }],
    grounding: "grounded",
    ...extra,
  });

  /** Splits a model output into deltas at the given offsets. */
  const split = (text: string, offsets: number[]): string[] =>
    [0, ...offsets].map((start, index) => text.slice(start, [...offsets, text.length][index]));

  /**
   * The real retrieval skill over a gateway that completes with `output` and streams the
   * same output as `deltas`, recording how many deltas the model had produced whenever the
   * routine's stream yields.
   */
  const groundedStack = (output: string, deltas: string[], decline = "I can't confirm that here. What email can we reach you at?") => {
    const streamCalls: Array<{ signal?: AbortSignal }> = [];
    let modelDeltasProduced = 0;
    const gateway: ChatGateway = {
      async answer() {
        return output;
      },
      async *streamAnswer(input) {
        streamCalls.push({ signal: input.signal });
        for (const delta of deltas) {
          modelDeltasProduced += 1;
          yield delta;
        }
      },
    };
    const presenter = new ChatAnswerPresenter(new AssistantSuggestionExpansionService(), undefined, { supportsGroundedAnswer: () => true });
    const composer = new RetrievalAnswerComposer(
      new ChatAnswerSupport(),
      gateway,
      presenter,
      { async composeNoContext() { return { text: decline, declineReason: "content_gap" as const }; } },
    );
    const controller = new AbortController();
    const options = {
      session: session(),
      accountId: "acct_1",
      responseLanguage: Promise.resolve("English"),
      turnSkills: [createRetrievalTurnSkill(composer)],
      chatAnswerPresenter: presenter,
      signal: controller.signal,
    };
    const input = {
      step,
      steering: [{ action: "Answer the question, then say Hop.", source: "routine" as const, lifespan: "response" as const }],
      turn: turnWithRetrieval(retrievalResult()),
    };
    const drain = async () => {
      const reply = createRoutineGroundedAnswerRenderer(options).prepare!(input)!;
      const stream = reply.stream!();
      const shown: Array<{ text: string; modelDeltasProduced: number }> = [];
      let next = await stream.next();
      while (!next.done) {
        shown.push({ text: next.value, modelDeltasProduced });
        next = await stream.next();
      }
      return { shown, turn: next.value };
    };
    const rendered = () => createRoutineGroundedAnswerRenderer(options).render(input);
    return { drain, rendered, streamCalls, controller };
  };

  it("holds unanchored text until the model writes a valid citation, and never shows the envelope head", async () => {
    const output = groundedAnswer("Valmora is introduced in the first module[[1]]. Hop!");
    const anchorAt = output.indexOf("[[1]]");
    const stack = groundedStack(output, split(output, [40, anchorAt - 10, anchorAt + 2, anchorAt + 12]));

    const { shown } = await stack.drain();

    expect(shown.length).toBeGreaterThan(0);
    // Nothing reaches the visitor before the delta that completes the `[[1]]` anchor.
    expect(Math.min(...shown.map((entry) => entry.modelDeltasProduced))).toBeGreaterThanOrEqual(4);
    const visible = shown.map((entry) => entry.text).join("");
    expect(visible).toBe("Valmora is introduced in the first module. Hop!");
    for (const headField of ["coverage", "requestFocus", "outcome", "{", "\"answer\""]) {
      expect(visible).not.toContain(headField);
    }
  });

  it("finishes with the turn render() writes, planned suggestions expanded the same way", async () => {
    const output = groundedAnswer("Valmora is introduced in the first module[[1]]. Hop!");
    const stack = groundedStack(output, split(output, [30, 120, 160]));

    const { turn } = await stack.drain();
    const rendered = await stack.rendered();

    expect(turn).toEqual(rendered);
    expect(turn.suggestions).toEqual(rendered?.suggestions);
    expect(turn.suggestions?.length ?? 0).toBeGreaterThan(0);
  });

  it("shows the bounded decline when the model never cites, as render() does", async () => {
    const unanchored = "Valmora is introduced somewhere. ".repeat(160);
    const output = groundedAnswer(unanchored, { claims: [] });
    const deltas = split(output, Array.from({ length: Math.floor(output.length / 200) }, (_, index) => (index + 1) * 200));
    const stack = groundedStack(output, deltas);

    const { shown, turn } = await stack.drain();
    const rendered = await stack.rendered();

    expect(shown.map((entry) => entry.text).join("")).toBe("I can't confirm that here. What email can we reach you at?");
    expect(turn.answer).toBe("I can't confirm that here. What email can we reach you at?");
    expect(turn.answer).toBe(rendered?.answer);
    expect(turn.metadata).toMatchObject({ answerOutcome: rendered?.metadata?.answerOutcome, skillOutcome: rendered?.metadata?.skillOutcome });
  });

  it("generates under the turn's signal, so cancelling the turn stops the model", async () => {
    const output = groundedAnswer("Valmora is introduced in the first module[[1]]. Hop!");
    const stack = groundedStack(output, [output]);

    await stack.drain();
    expect(stack.streamCalls).toHaveLength(1);
    expect(stack.streamCalls[0]?.signal?.aborted).toBe(false);
    stack.controller.abort(new Error("turn cancelled"));

    expect(stack.streamCalls[0]?.signal?.aborted).toBe(true);
  });
});

describe("presentRoutineRenderableAnswer", () => {
  it("uses pre-presented grounded metadata instead of recomputing routine citations", () => {
    const presenter = new ChatAnswerPresenter({
      apply() {
        return { suggestions: [] as ChatSuggestion[] };
      },
    } as unknown as AssistantSuggestionExpansionService);

    const result = presentRoutineRenderableAnswer(presenter, {
      answer: "Valmora is introduced in the first module.",
      citations: [{ documentId: "doc_1", chunkId: "chunk_1", title: "Course Guide" }],
      metadata: {
        skillName: RETRIEVAL_TURN_SKILL,
        skillOutcome: "grounded",
        skillStatus: "completed",
        answerOutcome: "grounded_success",
        answerSegments: [{ text: "Valmora is introduced in the first module.", citationIndices: [0] }],
        effectiveRetrieval: retrievalResult(),
      },
    });

    expect(result).toMatchObject({
      skillName: RETRIEVAL_TURN_SKILL,
      skillOutcome: "grounded",
      answerOutcome: "grounded_success",
      answerSegments: [{ text: "Valmora is introduced in the first module.", citationIndices: [0] }],
      effectiveRetrieval: expect.objectContaining({
        rewrittenQuery: "valmora module",
        systemPrompt: "retrieval system prompt",
      }),
    });
  });

  it("restores a grounded turn's reply blocks in both forms: as presented, and as the message row stores them", () => {
    const card = { type: "item_list" as const, id: "b1", layout: "carousel" as const, selection: "none" as const, caption: "The course guide" };
    const presented = [{ ...card, items: [{ key: "doc_1", title: "Course Guide", image: { src: "https://app.example/i/cover-1/640", alt: "", width: 1280, height: 960 }, actions: [] }] }];
    const stored = [{ ...card, items: [{ key: "doc_1", title: "Course Guide", image: { imageId: "cover-1", alt: "", width: 1280, height: 960 }, actions: [] }] }];

    const result = presentRoutineRenderableAnswer(chatAnswerPresenter(), {
      answer: "Here is the guide that introduces Valmora.",
      blocks: presented,
      metadata: {
        skillName: RETRIEVAL_TURN_SKILL,
        skillOutcome: "grounded",
        skillStatus: "completed",
        storedReplyBlocks: stored,
      },
    });

    expect(result.replyBlocks).toEqual({ presented, stored });
  });

  it("drops both forms and warns with ids only when the stored blocks do not read back or do not pair with the presented ones", () => {
    const card = { type: "item_list" as const, id: "b1", layout: "carousel" as const, selection: "none" as const, caption: "The course guide" };
    const presented = [{ ...card, items: [{ key: "doc_1", title: "Course Guide", image: { src: "https://app.example/i/cover-1/640", alt: "", width: 1280, height: 960 }, actions: [] }] }];
    const stored = { ...card, items: [{ key: "doc_1", title: "Course Guide", image: { imageId: "cover-1", alt: "", width: 1280, height: 960 }, actions: [] }] };
    const restore = (storedReplyBlocks: unknown) => {
      const warn = vi.fn();
      const result = presentRoutineRenderableAnswer(chatAnswerPresenter(), {
        answer: "Here is the guide that introduces Valmora.",
        blocks: presented,
        metadata: { skillName: RETRIEVAL_TURN_SKILL, skillOutcome: "grounded", skillStatus: "completed", storedReplyBlocks },
      }, { logger: { warn }, conversation: { id: "conv_1", workspaceId: "workspace_1" } });
      return { result, warn };
    };

    for (const storedReplyBlocks of [[{ ...stored, items: [{ key: "doc_1", title: "Course Guide", actions: [{ type: "open", url: "not a url" }] }] }], [stored, { ...stored, id: "b2" }], [], undefined]) {
      const { result, warn } = restore(storedReplyBlocks);

      expect(result.replyBlocks).toBeUndefined();
      expect(result.answer).toBe("Here is the guide that introduces Valmora.");
      expect(warn).toHaveBeenCalledOnce();
      expect(warn.mock.calls[0]?.[0]).toEqual({ workspaceId: "workspace_1", conversationId: "conv_1", blockIds: ["b1"] });
    }
  });
});

describe("a routine step that answers from evidence for a client that renders reply blocks", () => {
  const evidence: EvidenceItemImages[] = [{
    resultNumber: 1,
    documentId: "doc_1",
    documentTitle: "Course Guide",
    sourceUrl: "https://example.com/guide",
    images: [{ imageId: "cover-1", role: "primary", alt: "", caption: null, width: 1280, height: 960, sha256: "sha-1" }],
  }];
  const urls: ReplyImageUrls = {
    forImage: (imageId) => ({ src: `https://app.example/i/${imageId}/640`, srcSet: `https://app.example/i/${imageId}/320 320w` }),
  };
  // The lead names no item: it leans on the cards the `present` head asks for.
  const output = JSON.stringify({
    coverage: "answered_sufficient_evidence",
    requestFocus: "the course guide",
    outcome: "answer",
    present: { images: ["m1"], caption: "The course guide" },
    answer: "Here is the guide that introduces Valmora[[1]].",
    v: 2,
    claims: [[1]],
    suggestions: [],
    grounding: "grounded",
  });

  const routineStep = () => {
    const gateway: ChatGateway = {
      async answer() {
        return output;
      },
      async *streamAnswer() {
        for (let offset = 0; offset < output.length; offset += 17) {
          yield output.slice(offset, offset + 17);
        }
      },
    };
    const presenter = chatAnswerPresenter();
    const composer = new RetrievalAnswerComposer(
      new ChatAnswerSupport(),
      gateway,
      presenter,
      { async composeNoContext() { throw new Error("the staged retrieval has context"); } },
      null,
      undefined,
      new ReplyBlockTurnFactory({ evidenceImages: { attach: async () => evidence }, imageUrls: urls }),
    );
    const options = {
      session: { ...session(), replyBlocks: { item_list: { layouts: ["carousel" as const] } } },
      turnSkills: [createRetrievalTurnSkill(composer)],
      chatAnswerPresenter: presenter,
    };
    const input = {
      step,
      steering: [{ action: "Answer the question, then say Hop.", source: "routine" as const, lifespan: "response" as const }],
      turn: turnWithRetrieval(retrievalResult()),
    };
    return { presenter, options, input };
  };

  const expectedCard = expect.objectContaining({
    type: "item_list",
    caption: "The course guide",
    items: [expect.objectContaining({
      image: expect.objectContaining({ src: "https://app.example/i/cover-1/640" }),
    })],
  });

  it("carries the cards its answer presents into the rendered turn and the presentation the response is built from", async () => {
    const { presenter, options, input } = routineStep();

    const turn = await createRoutineGroundedAnswerRenderer(options).render(input);
    const presentation = presentRoutineRenderableAnswer(presenter, turn!);

    expect(turn?.answer).toBe("Here is the guide that introduces Valmora.");
    expect(turn?.blocks).toEqual([expectedCard]);
    expect(presentation.replyBlocks?.presented).toEqual(turn?.blocks);
    expect(presentation.replyBlocks?.stored).toEqual([expect.objectContaining({
      caption: "The course guide",
      items: [expect.objectContaining({ image: expect.objectContaining({ imageId: "cover-1" }) })],
    })]);
  });

  it("carries the same cards when the step's answer streams", async () => {
    const { presenter, options, input } = routineStep();

    const stream = createRoutineGroundedAnswerRenderer(options).prepare!(input)!.stream!();
    let next = await stream.next();
    while (!next.done) {
      next = await stream.next();
    }
    const turn = next.value;
    const presentation = presentRoutineRenderableAnswer(presenter, turn);

    expect(turn.blocks).toEqual([expectedCard]);
    expect(presentation.replyBlocks?.presented).toEqual(turn.blocks);
    expect(presentation.replyBlocks?.stored).toHaveLength(1);
  });
});
