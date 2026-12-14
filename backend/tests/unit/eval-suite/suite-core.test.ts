import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import { compileRoutineDefinition } from "../../../src/modules/routines/compiler.js";
import { evaluateAssertion } from "../../../src/modules/eval/domain/outcomes.js";
import type { AssertionVerdict, EvalAssertion, EvalRunObservedOutput } from "../../../src/modules/eval/domain/types.js";
import {
  buildBaselineFile,
  diffAgainstBaseline,
  evaluateTraceAssertion,
  formatReport,
  hasBaselineGateFailures,
  isBaselineInitialized,
  mergeBaselineFile,
  parseConversationQualityCases,
  reduceSamples,
  runConversationQualitySuite,
  runConversationQualitySuiteSampled,
  scoreObservedOutput,
  summarizeRun,
  ZERO_TOLERANCE_JUDGE_TAG,
  type CaseReport,
  type ConversationQualityCase,
  type ConversationQualityObservedOutput,
  type ConversationQualityRunnerPort,
} from "../../../src/modules/eval/suite/index.js";
import type { EvalLlmJudgePort } from "../../../src/modules/eval/services/evalJudge.js";
import { ProviderRequestTimeoutError } from "../../../src/shared/infra/llm/providerTimeouts.js";
import { loadPromptTemplate } from "../../../src/shared/infra/prompts/promptLoader.js";
import type { Directive } from "../../../src/modules/directives/public.js";
import {
  BOOK_DEMO_ROUTINE_ID,
  CONTACT_SUPPORT_ROUTINE_ID,
  START_RETURN_ROUTINE_ID,
  conversationQualityAgentConfig,
  conversationQualityCases,
  conversationQualityRoutines,
} from "../../fixtures/conversation-quality/index.js";
import { BREATH_COURSE_DOC_ID, conversationQualityCorpus, MOUNTAIN_COURSE_DOC_ID, SECURITY_DOC_ID } from "../../fixtures/conversation-quality/corpus.js";
import { pricesFromTheCoursePageDirective } from "../../fixtures/conversation-quality/directives.js";
import { refinementCases, refinementDocuments } from "../../fixtures/conversation-quality/refinementCases.js";
import { propertyFlowRoutine } from "../../fixtures/conversation-quality/routineCardCases.js";
import { replyBlockCases, replyBlockDocuments } from "../../fixtures/conversation-quality/replyBlockCases.js";
import { pdfFigureCases, pdfFigureDocuments } from "../../fixtures/conversation-quality/pdfFigureCases.js";
import { sectionedPageCases, sectionedPageDocuments } from "../../fixtures/conversation-quality/sectionedPageCases.js";
import { specificCaseCases, specificCaseDocuments } from "../../fixtures/conversation-quality/specificCaseCases.js";
import { disputedClaimCases, disputedClaimDocuments } from "../../fixtures/conversation-quality/disputedClaimCases.js";
import {
  canonicalAnswerEnvelope,
  conversationQualityChatHarness,
} from "../../support/conversationQualityChatHarness.js";

const observed = (overrides: Partial<ConversationQualityObservedOutput> = {}): ConversationQualityObservedOutput => ({
  retrievedChunks: [],
  ...overrides,
});

const trace = (stages: Array<Record<string, unknown>>): EvalRunObservedOutput["turnTrace"] => ({
  version: 1,
  spine: {
    traceId: "trace",
    startedAt: "2026-01-01T00:00:00.000Z",
    stages: stages as never,
  },
});

describe("trace assertions", () => {
  it("passes turn_route when the interpretation stage recorded the route", () => {
    const output = observed({
      turnTrace: trace([{ id: "turn_interpretation", kind: "turn_interpretation", status: "applied", outputs: { route: "retrieval" } }]),
    });
    expect(evaluateTraceAssertion({ type: "turn_route", route: "retrieval" }, output).status).toBe("pass");
    expect(evaluateTraceAssertion({ type: "turn_route", route: "direct" }, output).status).toBe("fail");
  });

  it("errors turn_route when no trace was captured", () => {
    const verdict = evaluateTraceAssertion({ type: "turn_route", route: "retrieval" }, observed());
    expect(verdict.status).toBe("error");
  });

  it("reads turn_reply_source from the compose stage: the planner's reply or the composer's", () => {
    const planned = observed({
      turnTrace: trace([{ id: "compose", kind: "compose", status: "applied", outputs: { source: "turn_planning", quickReplyKind: "thanks" } }]),
    });
    const composed = observed({
      turnTrace: trace([{ id: "compose", kind: "compose", status: "applied", outputs: { answerLength: 42 } }]),
    });

    expect(evaluateTraceAssertion({ type: "turn_reply_source", source: "turn_planning" }, planned).status).toBe("pass");
    const plannedAsComposer = evaluateTraceAssertion({ type: "turn_reply_source", source: "composer" }, planned);
    expect(plannedAsComposer.status).toBe("fail");
    expect(plannedAsComposer.reason).toContain("turn_planning");
    expect(evaluateTraceAssertion({ type: "turn_reply_source", source: "composer" }, composed).status).toBe("pass");
    expect(evaluateTraceAssertion({ type: "turn_reply_source", source: "turn_planning" }, composed).status).toBe("fail");
  });

  // #1575: the answer commits to what a directive requires before it writes, then grades itself.
  it("reads turn_directive_committed from the compose stage's commitment and grade for the directive", () => {
    const compose = (outputs: Record<string, unknown>) =>
      observed({ turnTrace: trace([{ id: "compose", kind: "compose", status: "applied", outputs }]) });
    const assertion = { type: "turn_directive_committed", directive: "prices-from-the-course-page" } as const;
    const graded = { directive: "prices-from-the-course-page", ruleId: "d1", satisfied: true, applicable: true, note: "no figures" };

    expect(evaluateTraceAssertion(assertion, compose({
      adherence: [{ ...graded, commitment: "leave out every figure" }],
    })).status).toBe("pass");
    const uncommitted = evaluateTraceAssertion(assertion, compose({ adherence: [graded] }));
    expect(uncommitted.status).toBe("fail");
    expect(uncommitted.reason).toContain("no commitment");
    const ungraded = evaluateTraceAssertion(assertion, compose({ ungradedDirectives: ["prices-from-the-course-page"] }));
    expect(ungraded.status).toBe("fail");
    expect(ungraded.reason).toContain("ungraded");
    expect(evaluateTraceAssertion(assertion, compose({ answerLength: 12 })).status).toBe("fail");
    expect(evaluateTraceAssertion(assertion, observed()).status).toBe("error");
  });

  // #1959: a check that asked for no rewrite leaves the answer as written; one that found it broken does not.
  it("reads turn_withhold_unrevised from the compose stage's withhold check outcome", () => {
    const assertion = { type: "turn_withhold_unrevised" } as const;
    const checked = (outcome?: string) =>
      evaluateTraceAssertion(assertion, observed({
        turnTrace: trace([{
          id: "compose",
          kind: "compose",
          status: "applied",
          outputs: { answerLength: 42, ...(outcome ? { withholdCheck: { outcome, checkedDirectives: ["d"], brokenDirectives: [], latencyMs: 900 } } : {}) },
        }]),
      }));

    expect(checked().status).toBe("pass");
    expect(checked("kept").status).toBe("pass");
    expect(checked("check_failed").status).toBe("pass");
    for (const outcome of ["regenerated_kept", "regenerated_broken", "regeneration_failed", "regenerated_check_failed"]) {
      const rewritten = checked(outcome);
      expect(rewritten.status).toBe("fail");
      expect(rewritten.reason).toContain(outcome);
    }
    expect(evaluateTraceAssertion(assertion, observed({ turnTrace: trace([]) })).status).toBe("fail");
    expect(evaluateTraceAssertion(assertion, observed()).status).toBe("error");
  });

  // #1873: a follow-up that swaps part of the question must not carry the replaced part into a search.
  it("reads turn_queries_exclude from every search the retrieval interpretation recorded", () => {
    const searched = (outputs: Record<string, unknown>) =>
      observed({
        turnTrace: trace([{
          id: "dispatch:retrieval",
          kind: "skill_dispatch",
          status: "applied",
          outputs: {},
          subTrace: { namespace: "retrieval", version: 1, payload: { stages: [{ stageId: "interpretation", kind: "query_interpretation", outputs }] } },
        }]),
      });
    const clean = {
      semanticQuery: "Pro plan price",
      lexicalQuery: "pro plan price",
      retrievalSubqueries: [{ semanticQuery: "Pro plan price", lexicalQuery: "pro plan" }],
      anchoredSubject: null,
    };
    const assertion = { type: "turn_queries_exclude", term: "Starter" } as const;

    expect(evaluateTraceAssertion(assertion, searched(clean)).status).toBe("pass");
    const inSubquery = evaluateTraceAssertion(assertion, searched({
      ...clean,
      retrievalSubqueries: [{ semanticQuery: "Pro plan price", lexicalQuery: "pro plan price starter plan" }],
    }));
    expect(inSubquery.status).toBe("fail");
    expect(inSubquery.reason).toContain("pro plan price starter plan");
    expect(evaluateTraceAssertion(assertion, searched({ ...clean, anchoredSubject: "Starter plan" })).status).toBe("fail");
    expect(evaluateTraceAssertion(assertion, observed({ turnTrace: trace([]) })).status).toBe("fail");
    expect(evaluateTraceAssertion(assertion, observed()).status).toBe("error");
  });

  // A follow-up that names no period keeps the one the earlier request resolved to.
  it("reads turn_requested_date_range from the period the retrieval interpretation resolved", () => {
    const resolved = (requestedDateRange: unknown) =>
      observed({
        turnTrace: trace([{
          id: "dispatch:retrieval",
          kind: "skill_dispatch",
          status: "applied",
          outputs: {},
          subTrace: {
            namespace: "retrieval",
            version: 1,
            payload: { stages: [{ stageId: "interpretation", kind: "query_interpretation", outputs: { requestedDateRange } }] },
          },
        }]),
      });
    const march = { type: "turn_requested_date_range", dateFrom: "2027-03-01", dateTo: "2027-03-31" } as const;

    expect(evaluateTraceAssertion(march, resolved({ dateFrom: "2027-03-01", dateTo: "2027-03-31" })).status).toBe("pass");
    const lost = evaluateTraceAssertion(march, resolved(null));
    expect(lost.status).toBe("fail");
    expect(lost.reason).toContain("no period");
    const other = evaluateTraceAssertion(march, resolved({ dateFrom: "2027-04-01", dateTo: "2027-04-30" }));
    expect(other.status).toBe("fail");
    expect(other.reason).toContain("2027-04-01 to 2027-04-30");
    expect(evaluateTraceAssertion(march, observed({ turnTrace: trace([]) })).status).toBe("fail");
    expect(evaluateTraceAssertion(march, observed()).status).toBe("error");
  });

  // #1963: the planner's classification of a request to write the visitor's own message.
  it("reads turn_asks_to_write_user_message from the interpretation stage's framing", () => {
    const interpreted = (framing?: Record<string, unknown>) =>
      observed({
        turnTrace: trace([{
          id: "turn_interpretation",
          kind: "turn_interpretation",
          status: "applied",
          outputs: { route: "retrieval", ...(framing ? { framing } : {}) },
        }]),
      });
    const asked = { type: "turn_asks_to_write_user_message", expected: true } as const;
    const notAsked = { type: "turn_asks_to_write_user_message", expected: false } as const;

    expect(evaluateTraceAssertion(asked, interpreted({ isIdentityQuestion: false, asksToWriteUserMessage: true })).status).toBe("pass");
    const saidNo = evaluateTraceAssertion(asked, interpreted({ isIdentityQuestion: false, asksToWriteUserMessage: false }));
    expect(saidNo.status).toBe("fail");
    expect(saidNo.reason).toContain("false");
    const unclassified = evaluateTraceAssertion(asked, interpreted({ isIdentityQuestion: false }));
    expect(unclassified.status).toBe("fail");
    expect(unclassified.reason).toContain("no classification");
    expect(evaluateTraceAssertion(notAsked, interpreted({ asksToWriteUserMessage: false })).status).toBe("pass");
    expect(evaluateTraceAssertion(notAsked, interpreted({ isIdentityQuestion: false })).status).toBe("pass");
    expect(evaluateTraceAssertion(notAsked, interpreted({ asksToWriteUserMessage: true })).status).toBe("fail");
    expect(evaluateTraceAssertion(asked, observed({ turnTrace: trace([]) })).status).toBe("fail");
    expect(evaluateTraceAssertion(asked, observed()).status).toBe("error");
  });

  it("fails turn_reply_source when no answer was composed, and errors without a trace", () => {
    const routineReply = observed({
      turnTrace: trace([{ id: "routine:book-demo", kind: "routine", status: "applied", outputs: {} }]),
    });

    expect(evaluateTraceAssertion({ type: "turn_reply_source", source: "composer" }, routineReply).status).toBe("fail");
    expect(evaluateTraceAssertion({ type: "turn_reply_source", source: "turn_planning" }, observed()).status).toBe("error");
  });

  it("passes turn_uses_skill on a matching dispatch stage", () => {
    const output = observed({
      turnTrace: trace([{ id: "dispatch:retrieval.answer", kind: "skill_dispatch", status: "applied", outputs: { skillName: "retrieval.answer" } }]),
    });
    expect(evaluateTraceAssertion({ type: "turn_uses_skill", skillName: "retrieval.answer" }, output).status).toBe("pass");
    expect(evaluateTraceAssertion({ type: "turn_uses_skill", skillName: "clarification.answer" }, output).status).toBe("fail");
  });

  it("sees a skill a routine step dispatched, and turn_skips_skill is its negation", () => {
    const routineTurn = (steps: Array<Record<string, unknown>>) => observed({
      turnTrace: trace([
        {
          id: `routine:${START_RETURN_ROUTINE_ID}`,
          kind: "routine_activate",
          status: "applied",
          outputs: { routineId: START_RETURN_ROUTINE_ID },
          subTrace: {
            namespace: "routine",
            version: 1,
            payload: {
              routineId: START_RETURN_ROUTINE_ID,
              startStepId: "ask_order",
              landedStepId: "done",
              capturedSlotKeys: [],
              filledSlotKeys: ["orderId", "reason"],
              steps,
            },
          },
        },
      ]),
    });
    const dispatched = routineTurn([
      { stepId: "ask_order", kind: "chat", event: "fast_forwarded" },
      { stepId: "create_return", kind: "skill", event: "skill_dispatched", skillName: "create_return_ticket", skillStatus: "completed" },
    ]);
    const waiting = routineTurn([{ stepId: "ask_reason", kind: "chat", event: "rendered" }]);

    expect(evaluateTraceAssertion({ type: "turn_uses_skill", skillName: "create_return_ticket" }, dispatched).status).toBe("pass");
    expect(evaluateTraceAssertion({ type: "turn_skips_skill", skillName: "create_return_ticket" }, dispatched).status).toBe("fail");
    expect(evaluateTraceAssertion({ type: "turn_uses_skill", skillName: "create_return_ticket" }, waiting).status).toBe("fail");
    expect(evaluateTraceAssertion({ type: "turn_skips_skill", skillName: "create_return_ticket" }, waiting).status).toBe("pass");
    expect(evaluateTraceAssertion({ type: "turn_skips_skill", skillName: "create_return_ticket" }, observed({})).status).toBe("error");
  });

  it("passes turn_activates_routine and routine_step_reached from the routine stage + subtrace", () => {
    const output = observed({
      turnTrace: trace([
        {
          id: `routine:${CONTACT_SUPPORT_ROUTINE_ID}`,
          kind: "routine_activate",
          status: "applied",
          outputs: { routineId: CONTACT_SUPPORT_ROUTINE_ID },
          subTrace: {
            namespace: "routine",
            version: 1,
            payload: {
              routineId: CONTACT_SUPPORT_ROUTINE_ID,
              startStepId: "ask_email",
              landedStepId: "ask_email",
              capturedSlotKeys: [],
              filledSlotKeys: [],
              steps: [{ stepId: "ask_email", kind: "chat", event: "rendered" }],
            },
          },
        },
      ]),
    });
    expect(evaluateTraceAssertion({ type: "turn_activates_routine", routineId: CONTACT_SUPPORT_ROUTINE_ID }, output).status).toBe("pass");
    expect(evaluateTraceAssertion({ type: "routine_step_reached", routineId: CONTACT_SUPPORT_ROUTINE_ID, stepId: "ask_email" }, output).status).toBe("pass");
    expect(evaluateTraceAssertion({ type: "routine_step_reached", routineId: CONTACT_SUPPORT_ROUTINE_ID, stepId: "ask_issue" }, output).status).toBe("fail");
    expect(evaluateTraceAssertion({ type: "turn_activates_routine", routineId: BOOK_DEMO_ROUTINE_ID }, output).status).toBe("fail");
  });

  // A case about an ending after a search that found nothing passes only through that search (#1820).
  it("passes routine_skill_status only when the named tool step reported that status this turn", () => {
    const outputWith = (skillStatus: string) => observed({
      turnTrace: trace([
        {
          id: `routine:${CONTACT_SUPPORT_ROUTINE_ID}`,
          kind: "routine_activate",
          status: "applied",
          outputs: { routineId: CONTACT_SUPPORT_ROUTINE_ID },
          subTrace: {
            namespace: "routine",
            version: 1,
            payload: {
              routineId: CONTACT_SUPPORT_ROUTINE_ID,
              startStepId: "ask_brief",
              landedStepId: "done",
              capturedSlotKeys: [],
              filledSlotKeys: [],
              steps: [
                { stepId: "search", kind: "skill", event: "skill_dispatched", skillName: "retrieval.context", skillStatus },
                { stepId: "done", kind: "terminal", event: "rendered" },
              ],
            },
          },
        },
      ]),
    });
    const assertion = { type: "routine_skill_status" as const, routineId: CONTACT_SUPPORT_ROUTINE_ID, stepId: "search", status: "no_context" };

    expect(evaluateTraceAssertion(assertion, outputWith("no_context")).status).toBe("pass");
    expect(evaluateTraceAssertion(assertion, outputWith("context_ready"))).toMatchObject({
      status: "fail",
      reason: 'Step "search" of routine "' + CONTACT_SUPPORT_ROUTINE_ID + '" reported "context_ready"; expected "no_context".',
    });
    expect(evaluateTraceAssertion({ ...assertion, stepId: "lookup" }, outputWith("no_context")).status).toBe("fail");
    expect(evaluateTraceAssertion({ ...assertion, routineId: BOOK_DEMO_ROUTINE_ID }, outputWith("no_context")).status).toBe("fail");
    expect(evaluateTraceAssertion(assertion, observed({})).status).toBe("error");
  });

  it("passes routine_slots_filled only when every named slot is filled after the turn", () => {
    const output = observed({
      turnTrace: trace([
        {
          id: `routine:${BOOK_DEMO_ROUTINE_ID}`,
          kind: "routine_activate",
          status: "applied",
          outputs: { routineId: BOOK_DEMO_ROUTINE_ID },
          subTrace: {
            namespace: "routine",
            version: 1,
            payload: {
              routineId: BOOK_DEMO_ROUTINE_ID,
              startStepId: "ask_name",
              landedStepId: "ask_name",
              capturedSlotKeys: ["email", "preferredDate"],
              filledSlotKeys: ["email", "preferredDate"],
              steps: [{ stepId: "ask_name", kind: "chat", event: "reasked" }],
            },
          },
        },
      ]),
    });
    const filled = (slotKeys: string[]) =>
      evaluateTraceAssertion({ type: "routine_slots_filled", routineId: BOOK_DEMO_ROUTINE_ID, slotKeys }, output);

    expect(filled(["email", "preferredDate"]).status).toBe("pass");
    expect(filled(["email", "name"])).toMatchObject({ status: "fail", reason: expect.stringContaining("name") });
    expect(evaluateTraceAssertion(
      { type: "routine_slots_filled", routineId: CONTACT_SUPPORT_ROUTINE_ID, slotKeys: ["email"] },
      output,
    ).status).toBe("fail");
    expect(evaluateTraceAssertion(
      { type: "routine_slots_filled", routineId: BOOK_DEMO_ROUTINE_ID, slotKeys: ["email"] },
      observed({}),
    ).status).toBe("error");
  });

  it("passes routine_slots_unfilled only when none of the named slots holds a value after the turn", () => {
    const output = observed({
      turnTrace: trace([
        {
          id: `routine:${BOOK_DEMO_ROUTINE_ID}`,
          kind: "routine_activate",
          status: "applied",
          outputs: { routineId: BOOK_DEMO_ROUTINE_ID },
          subTrace: {
            namespace: "routine",
            version: 1,
            payload: {
              routineId: BOOK_DEMO_ROUTINE_ID,
              startStepId: "ask_name",
              landedStepId: "ask_name",
              capturedSlotKeys: ["preferredDate"],
              filledSlotKeys: ["preferredDate"],
              steps: [{ stepId: "ask_name", kind: "chat", event: "reasked" }],
            },
          },
        },
      ]),
    });
    const unfilled = (slotKeys: string[]) =>
      evaluateTraceAssertion({ type: "routine_slots_unfilled", routineId: BOOK_DEMO_ROUTINE_ID, slotKeys }, output);

    expect(unfilled(["email", "name"]).status).toBe("pass");
    expect(unfilled(["email", "preferredDate"])).toMatchObject({ status: "fail", reason: expect.stringContaining("preferredDate") });
    expect(evaluateTraceAssertion(
      { type: "routine_slots_unfilled", routineId: CONTACT_SUPPORT_ROUTINE_ID, slotKeys: ["email"] },
      output,
    ).status).toBe("fail");
    expect(evaluateTraceAssertion(
      { type: "routine_slots_unfilled", routineId: BOOK_DEMO_ROUTINE_ID, slotKeys: ["email"] },
      observed({}),
    ).status).toBe("error");
  });

  it("fails routine_slots_unfilled when the routine claimed the turn but recorded no step trace", () => {
    const output = observed({
      turnTrace: trace([
        {
          id: `routine:${BOOK_DEMO_ROUTINE_ID}`,
          kind: "routine_activate",
          status: "applied",
          outputs: { routineId: BOOK_DEMO_ROUTINE_ID },
        },
      ]),
    });

    expect(evaluateTraceAssertion(
      { type: "routine_slots_unfilled", routineId: BOOK_DEMO_ROUTINE_ID, slotKeys: ["email"] },
      output,
    )).toMatchObject({ status: "fail", reason: expect.stringContaining("no step trace") });
    expect(evaluateTraceAssertion(
      { type: "routine_slots_filled", routineId: BOOK_DEMO_ROUTINE_ID, slotKeys: ["email"] },
      output,
    ).status).toBe("fail");
  });

  // The selector's returned keys say what the reply gave this turn, which the filled keys
  // cannot: a slot that already held a value stays filled whether or not it was replaced.
  it("passes routine_slots_returned and routine_slots_not_returned from the keys the selector returned this turn", () => {
    const output = observed({
      turnTrace: trace([
        {
          id: `routine:${BOOK_DEMO_ROUTINE_ID}`,
          kind: "routine_resume",
          status: "applied",
          outputs: { routineId: BOOK_DEMO_ROUTINE_ID },
          subTrace: {
            namespace: "routine",
            version: 1,
            payload: {
              routineId: BOOK_DEMO_ROUTINE_ID,
              startStepId: "ask_name",
              landedStepId: "confirm",
              capturedSlotKeys: [],
              filledSlotKeys: ["email", "name", "preferredDate"],
              steps: [
                { stepId: "ask_name", kind: "chat", event: "advanced", viaSelector: true, selection: { outcome: "transition", returnedSlotKeys: ["name"] } },
                { stepId: "ask_date", kind: "chat", event: "advanced", viaSelector: true, selection: { outcome: "transition", returnedSlotKeys: ["preferredDate"] } },
                { stepId: "confirm", kind: "chat", event: "rendered" },
              ],
            },
          },
        },
      ]),
    });
    const returned = (slotKeys: string[]) =>
      evaluateTraceAssertion({ type: "routine_slots_returned", routineId: BOOK_DEMO_ROUTINE_ID, slotKeys }, output);
    const notReturned = (slotKeys: string[]) =>
      evaluateTraceAssertion({ type: "routine_slots_not_returned", routineId: BOOK_DEMO_ROUTINE_ID, slotKeys }, output);

    expect(returned(["name", "preferredDate"]).status).toBe("pass");
    expect(returned(["name", "email"])).toMatchObject({ status: "fail", reason: expect.stringContaining("email") });
    expect(notReturned(["email"]).status).toBe("pass");
    expect(notReturned(["email", "preferredDate"])).toMatchObject({ status: "fail", reason: expect.stringContaining("preferredDate") });
    expect(evaluateTraceAssertion(
      { type: "routine_slots_not_returned", routineId: CONTACT_SUPPORT_ROUTINE_ID, slotKeys: ["email"] },
      output,
    ).status).toBe("fail");
    expect(evaluateTraceAssertion(
      { type: "routine_slots_returned", routineId: BOOK_DEMO_ROUTINE_ID, slotKeys: ["email"] },
      observed({}),
    ).status).toBe("error");
  });

  it("fails routine_slots_not_returned when the routine claimed the turn but recorded no step trace", () => {
    const output = observed({
      turnTrace: trace([
        { id: `routine:${BOOK_DEMO_ROUTINE_ID}`, kind: "routine_resume", status: "applied", outputs: { routineId: BOOK_DEMO_ROUTINE_ID } },
      ]),
    });

    expect(evaluateTraceAssertion(
      { type: "routine_slots_not_returned", routineId: BOOK_DEMO_ROUTINE_ID, slotKeys: ["email"] },
      output,
    )).toMatchObject({ status: "fail", reason: expect.stringContaining("no step trace") });
  });

  it("passes routine_yielded only when the routine yielded the turn and stays parked on the step", () => {
    const output = observed({
      turnTrace: trace([
        {
          id: `routine_yield:${BOOK_DEMO_ROUTINE_ID}`,
          kind: "routine_yield",
          status: "skipped",
          outputs: { routineId: BOOK_DEMO_ROUTINE_ID, stepId: "ask_email", missingSlotKeys: ["email"] },
        },
      ]),
    });
    const yielded = (routineId: string, stepId: string) =>
      evaluateTraceAssertion({ type: "routine_yielded", routineId, stepId }, output);

    expect(yielded(BOOK_DEMO_ROUTINE_ID, "ask_email").status).toBe("pass");
    expect(yielded(BOOK_DEMO_ROUTINE_ID, "ask_date")).toMatchObject({ status: "fail", reason: expect.stringContaining("ask_email") });
    expect(yielded(CONTACT_SUPPORT_ROUTINE_ID, "ask_email").status).toBe("fail");
    expect(evaluateTraceAssertion(
      { type: "routine_yielded", routineId: BOOK_DEMO_ROUTINE_ID, stepId: "ask_email" },
      observed({}),
    ).status).toBe("error");
  });

  it("detects a clarifying question from either signal", () => {
    const engineSignal = observed({ turnTrace: trace([{ id: "clarification", kind: "clarification", status: "applied", outputs: { decision: "ask" } }]) });
    const skillSignal = observed({ turnTrace: trace([{ id: "dispatch:clarification.answer", kind: "skill_dispatch", status: "applied" }]) });
    const noSignal = observed({ turnTrace: trace([{ id: "clarification", kind: "clarification", status: "applied", outputs: { decision: "none" } }]) });
    expect(evaluateTraceAssertion({ type: "turn_asks_clarification" }, engineSignal).status).toBe("pass");
    expect(evaluateTraceAssertion({ type: "turn_asks_clarification" }, skillSignal).status).toBe("pass");
    expect(evaluateTraceAssertion({ type: "turn_asks_clarification" }, noSignal).status).toBe("fail");
  });

  it("reads the grounding verdict from the grounding summary", () => {
    const output = observed({ groundingSummary: { protocolVersion: 2, parseStatus: "valid_v2", verdict: "no_support", claimCount: 0, sourcedClaimCount: 0, unsourcedClaimCount: 0, invalidSourceCount: 0, assertionMismatch: false } });
    expect(evaluateTraceAssertion({ type: "turn_grounding_verdict", verdict: "no_support" }, output).status).toBe("pass");
    expect(evaluateTraceAssertion({ type: "turn_grounding_verdict", verdict: "grounded" }, output).status).toBe("fail");
  });

  it("fails turn_grounding_verdict when the turn completed direct and recorded no grounding", () => {
    const output = observed({
      turnTrace: trace([
        { id: "turn_interpretation", kind: "turn_interpretation", status: "applied", outputs: { route: "direct" } },
        { id: "compose", kind: "compose", status: "applied", outputs: { answerLength: 42 } },
      ]),
    });
    const verdict = evaluateTraceAssertion({ type: "turn_grounding_verdict", verdict: "grounded" }, output);
    expect(verdict.status).toBe("fail");
    expect(verdict.reason).toContain("direct");
    expect(verdict.reason).toContain("grounded");
  });

  it("fails turn_grounding_verdict when a review turn completed with no grounding verdict", () => {
    const output = observed({ reviewTurn: { answerCoverage: null, persistedAssistantMessageCount: 0 } });
    expect(evaluateTraceAssertion({ type: "turn_grounding_verdict", verdict: "grounded" }, output).status).toBe("fail");
  });

  it("errors turn_grounding_verdict when neither a trace nor a grounding verdict was captured", () => {
    expect(evaluateTraceAssertion({ type: "turn_grounding_verdict", verdict: "grounded" }, observed()).status).toBe("error");
  });

  it("reads the coverage verdict from the answer_coverage_head stage (#1260 F8)", () => {
    const output = observed({
      turnTrace: trace([{
        id: "answer_coverage_head",
        kind: "answer_coverage_head",
        status: "applied",
        outputs: { availability: "assessed", coverage: "partial", reason: "insufficient_evidence" },
      }]),
    });
    expect(evaluateTraceAssertion({ type: "turn_answer_coverage", coverage: "partial" }, output).status).toBe("pass");
    expect(evaluateTraceAssertion({ type: "turn_answer_coverage", coverage: "answered" }, output).status).toBe("fail");
  });

  it("fails turn_answer_coverage when the head reported no verdict", () => {
    const notAssessed = observed({
      turnTrace: trace([{
        id: "answer_coverage_head",
        kind: "answer_coverage_head",
        status: "fallback",
        outputs: { availability: "invalid" },
      }]),
    });
    expect(evaluateTraceAssertion({ type: "turn_answer_coverage", coverage: "unanswered" }, notAssessed).status).toBe("fail");

    const noStage = observed({ turnTrace: trace([]) });
    expect(evaluateTraceAssertion({ type: "turn_answer_coverage", coverage: "unanswered" }, noStage).status).toBe("fail");
  });

  it("reads a review turn's coverage verdict from its review facts, which carry no trace", () => {
    const reviewed = (answerCoverage: { availability: "assessed" | "not_recorded"; coverage?: "answered" | "unanswered" } | null) =>
      observed({ reviewTurn: { answerCoverage, persistedAssistantMessageCount: 0 } });

    expect(evaluateTraceAssertion({ type: "turn_answer_coverage", coverage: "unanswered" }, reviewed({ availability: "assessed", coverage: "unanswered" })).status).toBe("pass");
    expect(evaluateTraceAssertion({ type: "turn_answer_coverage", coverage: "answered" }, reviewed({ availability: "assessed", coverage: "unanswered" })).status).toBe("fail");
    expect(evaluateTraceAssertion({ type: "turn_answer_coverage", coverage: "answered" }, reviewed({ availability: "not_recorded" })).status).toBe("fail");
    expect(evaluateTraceAssertion({ type: "turn_answer_coverage", coverage: "answered" }, reviewed(null)).status).toBe("fail");
  });

  it("passes turn_persists_no_reply only when a review turn wrote no assistant row", () => {
    const wrote = (count: number) => observed({ reviewTurn: { answerCoverage: null, persistedAssistantMessageCount: count } });

    expect(evaluateTraceAssertion({ type: "turn_persists_no_reply" }, wrote(0)).status).toBe("pass");
    expect(evaluateTraceAssertion({ type: "turn_persists_no_reply" }, wrote(1)).status).toBe("fail");
    // A live turn is not observed for persisted replies, so the assertion cannot be scored on it.
    expect(evaluateTraceAssertion({ type: "turn_persists_no_reply" }, observed({ turnTrace: trace([]) })).status).toBe("error");
  });
});

const passJudge: EvalLlmJudgePort = {
  async judge({ assertion }) {
    return { assertion, status: "pass", reason: "ok" } satisfies AssertionVerdict;
  },
};

describe("scoreObservedOutput", () => {
  const groundedRetrieval = (): EvalRunObservedOutput =>
    observed({
      retrievedChunks: [{ chunkId: "c1", documentId: "doc-a", title: "A", rank: 1 }],
      answer: "The Pro plan is $49 per month.",
      citations: [{ documentId: "doc-a", chunkId: "c1", title: "A" }],
      turnTrace: trace([{ id: "turn_interpretation", kind: "turn_interpretation", status: "applied", outputs: { route: "retrieval" } }]),
    });

  it("passes a case mixing product, trace, and judge assertions", async () => {
    const score = await scoreObservedOutput(
      [
        { type: "turn_route", route: "retrieval" },
        { type: "retrieval_includes_document", documentId: "doc-a" },
        { type: "answer_contains", pattern: "49", matchMode: "substring" },
        { type: "llm_judge", expectedAnswer: "$49/mo" },
      ],
      groundedRetrieval(),
      { workspaceId: "ws", question: "price?", runId: "r1", judge: passJudge },
    );
    expect(score.status).toBe("pass");
    expect(score.verdicts).toHaveLength(4);
  });

  it("errors an llm_judge assertion when no judge is configured", async () => {
    const score = await scoreObservedOutput(
      [{ type: "llm_judge", expectedAnswer: "x" }],
      groundedRetrieval(),
      { workspaceId: "ws", question: "q", runId: "r" },
    );
    expect(score.status).toBe("error");
  });

  it("propagates a runner error to every assertion", async () => {
    const score = await scoreObservedOutput(
      [{ type: "turn_route", route: "retrieval" }],
      observed({ error: { message: "boom" } }),
      { workspaceId: "ws", question: "q", runId: "r" },
    );
    expect(score.status).toBe("error");
    expect(score.verdicts[0]?.reason).toBe("boom");
  });

  it("marks the verdicts of a runner error as the turn's, not the assertions'", async () => {
    const score = await scoreObservedOutput(
      [{ type: "turn_route", route: "retrieval" }, { type: "llm_judge", expectedAnswer: "x" }],
      observed({ error: { message: "boom" } }),
      { workspaceId: "ws", question: "q", runId: "r" },
    );
    expect(score.verdicts.map((verdict) => verdict.origin)).toEqual(["turn", "turn"]);
  });

  it("records a case with no assertions", async () => {
    const score = await scoreObservedOutput([], groundedRetrieval(), { workspaceId: "ws", question: "q", runId: "r" });
    expect(score.status).toBe("recorded");
  });
});

describe("baseline diff", () => {
  it("classifies regressions, fixes, new, and removed", () => {
    const current = [
      { caseId: "a", name: "A", status: "fail" as const },
      { caseId: "b", name: "B", status: "pass" as const },
      { caseId: "c", name: "C", status: "pass" as const },
    ];
    const diff = diffAgainstBaseline(current, { cases: { a: "pass", b: "fail", d: "pass" } });
    expect(diff.regressions.map((r) => r.caseId)).toEqual(["a"]);
    expect(diff.fixes.map((f) => f.caseId)).toEqual(["b"]);
    expect(diff.newCases.map((n) => n.caseId)).toEqual(["c"]);
    expect(diff.removed).toEqual(["d"]);
  });

  it("treats a case absent from the baseline as a gate failure", () => {
    const diff = diffAgainstBaseline(
      [{ caseId: "new-case", name: "New case", status: "fail" }],
      { cases: {} },
    );

    expect(hasBaselineGateFailures(diff)).toBe(true);
  });

  it("treats an empty baseline as uninitialized (so the runner can gate on it)", () => {
    expect(isBaselineInitialized({ cases: {} })).toBe(false);
    expect(isBaselineInitialized({ cases: { a: "pass" } })).toBe(true);
  });

  it("reads a status from either the bare or the sampled baseline entry", () => {
    // A sampled recorder writes what it measured — status plus the rate it was reduced from — while
    // the conversation-quality baseline is still a bare status. One file format has to carry both,
    // or the two suites cannot share the regression bookkeeping.
    const current = [
      { caseId: "a", name: "A", status: "fail" as const },
      { caseId: "b", name: "B", status: "pass" as const },
    ];
    const diff = diffAgainstBaseline(current, {
      cases: { a: { status: "pass", passRate: 1, samples: 3 }, b: "fail" },
    });
    expect(diff.regressions.map((entry) => entry.caseId)).toEqual(["a"]);
    expect(diff.fixes.map((entry) => entry.caseId)).toEqual(["b"]);
  });

  it("reports a pass rate that fell far below the recorded one, even though the status did not move", () => {
    // The silent half of a single-sample baseline: a case recorded `fail` that used to pass two runs
    // in three, and now never passes, reads as "unchanged" forever. Only the rate shows the drop.
    const diff = diffAgainstBaseline(
      [{ caseId: "a", name: "A", status: "fail", passRate: 0, samples: 3 }],
      { cases: { a: { status: "fail", passRate: 0.67, samples: 3 } } },
      { rateDropTolerance: 0.5 },
    );
    expect(diff.regressions).toEqual([]);
    expect(diff.rateRegressions).toEqual([
      { caseId: "a", name: "A", from: 0.67, to: 0 },
    ]);
  });

  it("does not report a rate drop inside the tolerance, or one against a baseline that recorded no rate", () => {
    // Small K makes the rate coarse — one sample of three moves it by a third — so the tolerance has
    // to be wider than the sampling noise it is reading through.
    expect(
      diffAgainstBaseline(
        [{ caseId: "a", name: "A", status: "fail", passRate: 0.34, samples: 3 }],
        { cases: { a: { status: "fail", passRate: 0.67, samples: 3 } } },
        { rateDropTolerance: 0.5 },
      ).rateRegressions,
    ).toEqual([]);
    expect(
      diffAgainstBaseline(
        [{ caseId: "a", name: "A", status: "fail", passRate: 0 }],
        { cases: { a: "fail" } },
        { rateDropTolerance: 0.5 },
      ).rateRegressions,
    ).toEqual([]);
  });

  it("does not call it a regression when this run sampled less than the baseline did", () => {
    // The bare smoke run is one sample. Against a baseline recorded from three, a case that passes
    // seven times in eight fails that single sample often enough to report a regression on
    // unchanged code — the exact defect sampling exists to remove, wearing a different hat. A run
    // that sampled less deeply than the baseline cannot support the claim, so it does not make it.
    const diff = diffAgainstBaseline(
      [{ caseId: "a", name: "A", status: "fail", passRate: 0, samples: 1 }],
      { cases: { a: { status: "pass", passRate: 1, samples: 3 } } },
    );

    expect(diff.regressions).toEqual([]);
    expect(diff.underSampled).toEqual([
      { caseId: "a", name: "A", from: "pass", to: "fail", samples: 1, baselineSamples: 3 },
    ]);
    expect(hasBaselineGateFailures(diff)).toBe(true);
  });

  it("does not report a rate drop from a run that sampled less deeply either", () => {
    // The status holds at `fail`, so this misses the pass -> not-pass guard entirely and lands in
    // the rate branch: a one-sample run of a case the baseline recorded failing two times in three
    // reports 0.67 -> 0 and exits nonzero. A shallower run cannot claim ANY regression.
    const diff = diffAgainstBaseline(
      [{ caseId: "a", name: "A", status: "fail", passRate: 0, samples: 1 }],
      { cases: { a: { status: "fail", passRate: 0.67, samples: 3 } } },
    );

    expect(diff.rateRegressions).toEqual([]);
    expect(diff.underSampled).toEqual([
      { caseId: "a", name: "A", from: "fail", to: "fail", samples: 1, baselineSamples: 3 },
    ]);
  });

  it("still reports a regression when the run sampled at least as deeply", () => {
    expect(
      diffAgainstBaseline(
        [{ caseId: "a", name: "A", status: "fail", passRate: 0, samples: 3 }],
        { cases: { a: { status: "pass", passRate: 1, samples: 3 } } },
      ).regressions.map((entry) => entry.caseId),
    ).toEqual(["a"]);
    // A baseline that recorded no sample count is the older single-sample form; nothing to compare.
    expect(
      diffAgainstBaseline(
        [{ caseId: "a", name: "A", status: "fail" }],
        { cases: { a: "pass" } },
      ).regressions.map((entry) => entry.caseId),
    ).toEqual(["a"]);
  });

  it("does not call a sampled pass → fail flip a regression while the pass rate moved within the tolerance", () => {
    // At the unanimous bar a case recorded passing five in five reads `fail` on any four-in-five run,
    // so the nightly gate failed on sampling noise in whichever near-ceiling case missed one sample.
    // With both sides sampled, the rate is the measurement and the status only its reduction.
    const diff = diffAgainstBaseline(
      [{ caseId: "a", name: "A", status: "fail", passRate: 0.6, samples: 5 }],
      { passThreshold: 1, cases: { a: { status: "pass", passRate: 1, samples: 5 } } },
      { passThreshold: 1 },
    );

    expect(diff.regressions).toEqual([]);
    expect(diff.rateRegressions).toEqual([]);
    expect(diff.withinTolerance).toEqual([{ caseId: "a", name: "A", from: 1, to: 0.6 }]);
    expect(hasBaselineGateFailures(diff)).toBe(false);
  });

  it("still reports a sampled pass → fail flip whose pass rate fell past the tolerance", () => {
    const diff = diffAgainstBaseline(
      [{ caseId: "a", name: "A", status: "fail", passRate: 0.4, samples: 5 }],
      { cases: { a: { status: "pass", passRate: 1, samples: 5 } } },
    );

    expect(diff.regressions.map((entry) => entry.caseId)).toEqual(["a"]);
    expect(diff.withinTolerance).toEqual([]);
    expect(hasBaselineGateFailures(diff)).toBe(true);
  });

  it("never waives a sampled pass → error flip as noise, however small the rate drop", () => {
    // Every sample errored: no evaluation completed, so the rate measures nothing. At a 0.5 bar the
    // drop from 0.5 to 0 does not exceed the tolerance, and would otherwise pass as noise.
    const diff = diffAgainstBaseline(
      [{ caseId: "a", name: "A", status: "error", passRate: 0, samples: 2 }],
      { passThreshold: 0.5, cases: { a: { status: "pass", passRate: 0.5, samples: 2 } } },
      { passThreshold: 0.5 },
    );

    expect(diff.regressions).toEqual([{ caseId: "a", name: "A", from: "pass", to: "error" }]);
    expect(diff.withinTolerance).toEqual([]);
  });

  it("does not hold a shallower run's within-tolerance flip as under-sampled", () => {
    const diff = diffAgainstBaseline(
      [{ caseId: "a", name: "A", status: "fail", passRate: 0.67, samples: 3 }],
      { cases: { a: { status: "pass", passRate: 1, samples: 5 } } },
    );

    expect(diff.underSampled).toEqual([]);
    expect(diff.withinTolerance.map((entry) => entry.caseId)).toEqual(["a"]);
    expect(hasBaselineGateFailures(diff)).toBe(false);
  });

  it("records sampled status evidence and the pass threshold in a sorted baseline file", () => {
    const file = buildBaselineFile(
      [
        { caseId: "b", name: "B", status: "pass", passRate: 1, samples: 5 },
        { caseId: "a", name: "A", status: "fail", passRate: 0.8, samples: 5 },
      ],
      "2026-01-01T00:00:00.000Z",
      0.8,
    );
    expect(Object.keys(file.cases)).toEqual(["a", "b"]);
    expect(file.passThreshold).toBe(0.8);
    expect(file.cases.a).toEqual({ status: "fail", passRate: 0.8, samples: 5 });
  });

  it("fails gating when the current pass threshold differs from the recorded threshold", () => {
    const diff = diffAgainstBaseline(
      [{ caseId: "a", name: "A", status: "pass", passRate: 1, samples: 5 }],
      { passThreshold: 0.8, cases: { a: { status: "pass", passRate: 1, samples: 5 } } },
      { passThreshold: 1 },
    );

    expect(diff.thresholdMismatch).toEqual({ baseline: 0.8, current: 1 });
    expect(hasBaselineGateFailures(diff)).toBe(true);
  });

  it("merges a filtered baseline update without removing unselected entries", () => {
    const merged = mergeBaselineFile(
      {
        generatedAt: "2026-01-01T00:00:00.000Z",
        passThreshold: 1,
        cases: {
          page: { status: "fail", passRate: 0, samples: 5 },
          routine: { status: "pass", passRate: 1, samples: 5 },
        },
      },
      [{ caseId: "page", name: "Page", status: "pass", passRate: 1, samples: 5 }],
      "2026-01-02T00:00:00.000Z",
      1,
    );

    expect(merged).toEqual({
      generatedAt: "2026-01-02T00:00:00.000Z",
      passThreshold: 1,
      cases: {
        page: { status: "pass", passRate: 1, samples: 5 },
        routine: { status: "pass", passRate: 1, samples: 5 },
      },
    });
  });

  it("treats a material sampled pass-rate drop as a gate failure", () => {
    const diff = diffAgainstBaseline(
      [{ caseId: "flaky", name: "Flaky", status: "fail", passRate: 0, samples: 5 }],
      { cases: { flaky: { status: "fail", passRate: 0.8, samples: 5 } } },
    );

    expect(diff.rateRegressions).toEqual([{ caseId: "flaky", name: "Flaky", from: 0.8, to: 0 }]);
    expect(hasBaselineGateFailures(diff)).toBe(true);
  });

  it("holds a zero-tolerance judge to the recorded rate even while the case stays within the general tolerance", () => {
    // Recorded at five in five, the judge now fails two samples: a reply made a claim twice. The case
    // rate moved within the tolerance, so only the judge's own rate can fail the run.
    const diff = diffAgainstBaseline(
      [{ caseId: "qr", name: "QR", status: "fail", passRate: 0.6, samples: 5, zeroToleranceJudgePassRate: 0.6 }],
      { passThreshold: 1, cases: { qr: { status: "pass", passRate: 1, samples: 5 } } },
      { passThreshold: 1 },
    );

    expect(diff.withinTolerance).toEqual([{ caseId: "qr", name: "QR", from: 1, to: 0.6 }]);
    expect(diff.judgeRegressions).toEqual([{ caseId: "qr", name: "QR", from: 1, to: 0.6 }]);
    expect(hasBaselineGateFailures(diff)).toBe(true);
  });

  it("keeps the general tolerance for a zero-tolerance case whose judge passed every sample it graded", () => {
    const diff = diffAgainstBaseline(
      [{ caseId: "qr", name: "QR", status: "fail", passRate: 0.8, samples: 5, zeroToleranceJudgePassRate: 1 }],
      { passThreshold: 1, cases: { qr: { status: "pass", passRate: 1, samples: 5 } } },
      { passThreshold: 1 },
    );

    expect(diff.judgeRegressions).toEqual([]);
    expect(diff.withinTolerance.map((entry) => entry.caseId)).toEqual(["qr"]);
    expect(hasBaselineGateFailures(diff)).toBe(false);
  });

  it("counts a failed zero-tolerance judge verdict at any sampling depth", () => {
    const diff = diffAgainstBaseline(
      [{ caseId: "qr", name: "QR", status: "fail", passRate: 0, samples: 1, zeroToleranceJudgePassRate: 0 }],
      { cases: { qr: { status: "pass", passRate: 1, samples: 5 } } },
    );

    expect(diff.judgeRegressions).toEqual([{ caseId: "qr", name: "QR", from: 1, to: 0 }]);
    expect(hasBaselineGateFailures(diff)).toBe(true);
  });
});

describe("eval command defaults", () => {
  it("uses the same five-sample depth for normal and baseline-recording commands", () => {
    const packageJson = JSON.parse(
      readFileSync(new URL("../../../package.json", import.meta.url), "utf8"),
    ) as { scripts: Record<string, string> };

    expect(packageJson.scripts.evals).toContain("--samples 5");
    expect(packageJson.scripts["evals:update-baseline"]).toContain("--samples 5");
  });
});

describe("runConversationQualitySuite", () => {
  const cases: ConversationQualityCase[] = [
    { id: "ok", name: "ok", query: "hi", assertions: [{ type: "turn_route", route: "direct" }] },
    { id: "boom", name: "boom", query: "hi", assertions: [{ type: "turn_route", route: "direct" }] },
  ];

  it("keeps the cause of a turn that failed behind a wrapper in the errored case's reason", async () => {
    const wrapped = new Error("Routine selection failed", {
      cause: new ProviderRequestTimeoutError("turn_planning", 12_000),
    });
    const runner: ConversationQualityRunnerPort = {
      async run() {
        throw wrapped;
      },
    };
    const { reports } = await runConversationQualitySuite([cases[1]], runner, { workspaceId: "ws" });
    expect(reports[0]?.reason).toBe(
      "Routine selection failed (cause: timeout, ProviderRequestTimeoutError: turn_planning timed out after 12000ms)",
    );
  });

  it("degrades a throwing runner to an error outcome without aborting the suite", async () => {
    const runner: ConversationQualityRunnerPort = {
      async run(evalCase) {
        if (evalCase.id === "boom") {
          throw new Error("runner exploded");
        }
        return observed({ turnTrace: trace([{ id: "turn_interpretation", kind: "turn_interpretation", status: "applied", outputs: { route: "direct" } }]) });
      },
    };
    const { outcomes } = await runConversationQualitySuite(cases, runner, { workspaceId: "ws" });
    expect(outcomes).toEqual([
      { caseId: "ok", name: "ok", status: "pass" },
      { caseId: "boom", name: "boom", status: "error" },
    ]);
  });
});

const coveredRefundReply = canonicalAnswerEnvelope({
  coverage: "answered_sufficient_evidence",
  requestFocus: "the refund window",
  outcome: "answer",
  answer: "Yes. You can request a full refund within 30 days of purchase[[1]].",
  claims: [[1]],
  grounding: "grounded",
});

const uncoveredDiscountReply = canonicalAnswerEnvelope({
  coverage: "unanswered_insufficient_evidence",
  requestFocus: "a nonprofit discount",
  outcome: "no_support",
  answer: "I don't have information about a nonprofit discount.",
  claims: [],
  grounding: "degraded",
});

describe("review execution mode", () => {
  const reviewCase: ConversationQualityCase = {
    id: "review-refund",
    name: "review refund",
    executionMode: "review",
    history: [
      { role: "user", content: "Hello, I have a question about my order." },
      { role: "assistant", content: "Happy to help. What would you like to know?" },
    ],
    query: "Can I still get a full refund two weeks after buying?",
    assertions: [
      { type: "turn_grounding_verdict", verdict: "grounded" },
      { type: "turn_answer_coverage", coverage: "answered" },
      { type: "turn_persists_no_reply" },
    ],
  };

  const passed = (report: CaseReport | undefined): void => {
    if (report?.status !== "pass") {
      throw new Error(`expected pass, got ${report?.status}: ${JSON.stringify(report?.verdicts, null, 2)}`);
    }
  };

  it("drives a review case through ChatService.review(), never answer(), and scores the review facts", async () => {
    const harness = conversationQualityChatHarness({ reply: coveredRefundReply });
    const answer = vi.spyOn(harness.service, "answer");
    const review = vi.spyOn(harness.service, "review");

    const { reports } = await runConversationQualitySuite([reviewCase], harness.port, { workspaceId: "ws" });

    passed(reports[0]);
    expect(review).toHaveBeenCalledOnce();
    expect(answer).not.toHaveBeenCalled();
    expect(harness.routineProvider.forTurn).not.toHaveBeenCalled();
    expect(harness.routineStore.loadActive).not.toHaveBeenCalled();
  });

  it("drives a case without executionMode through ChatService.answer() exactly as before", async () => {
    const harness = conversationQualityChatHarness({ reply: coveredRefundReply });
    const answer = vi.spyOn(harness.service, "answer");
    const review = vi.spyOn(harness.service, "review");
    const liveCase: ConversationQualityCase = {
      id: "live-refund",
      name: "live refund",
      query: "Can I still get a full refund two weeks after buying?",
      assertions: [
        { type: "answer_contains", pattern: "30 days", matchMode: "substring" },
        { type: "turn_answer_coverage", coverage: "answered" },
      ],
    };

    const { reports } = await runConversationQualitySuite([liveCase], harness.port, { workspaceId: "ws" });

    passed(reports[0]);
    expect(answer).toHaveBeenCalledOnce();
    expect(review).not.toHaveBeenCalled();
  });

  it("routes each sample of a review case to review() in the sampled runner", async () => {
    const run = vi.fn(async () => observed());
    const review = vi.fn(async () => observed({ reviewTurn: { answerCoverage: null, persistedAssistantMessageCount: 0 } }));
    const noReplyCase: ConversationQualityCase = { ...reviewCase, assertions: [{ type: "turn_persists_no_reply" }] };

    const { outcomes } = await runConversationQualitySuiteSampled([noReplyCase], { run, review }, {
      workspaceId: "ws",
      samples: 3,
      passThreshold: 1,
    });

    expect(outcomes[0]?.status).toBe("pass");
    expect(review).toHaveBeenCalledTimes(3);
    expect(review).toHaveBeenCalledWith(noReplyCase);
    expect(run).not.toHaveBeenCalled();
  });

  it("errors a review case on a runner that cannot drive review turns instead of running it live", async () => {
    const run = vi.fn(async () => observed());

    const { reports } = await runConversationQualitySuite([reviewCase], { run }, { workspaceId: "ws" });

    expect(reports[0]?.status).toBe("error");
    expect(reports[0]?.reason).toContain("review");
    expect(run).not.toHaveBeenCalled();
  });

  it("passes the email-tagged seed cases through ChatService.review()", async () => {
    const scriptedReplies: Record<string, string> = {
      "email-review-covered-refund": coveredRefundReply,
      "email-review-uncovered-nonprofit-discount": uncoveredDiscountReply,
    };
    const emailCases = conversationQualityCases.filter((evalCase) => evalCase.tags?.includes("email"));
    expect(emailCases.map((evalCase) => evalCase.id).sort()).toEqual(Object.keys(scriptedReplies).sort());

    for (const evalCase of emailCases) {
      const harness = conversationQualityChatHarness({ reply: scriptedReplies[evalCase.id] });
      const answer = vi.spyOn(harness.service, "answer");

      const { reports } = await runConversationQualitySuite([evalCase], harness.port, { workspaceId: "ws" });

      passed(reports[0]);
      expect(answer).not.toHaveBeenCalled();
    }
  });
});

// #1963: a turn the planner classified as asking the agent to write the visitor's own message,
// driven through the real chat pipeline: the classification reaches the trace the eval reads, and
// the answer call gets the message-writing decline instead of the offer-shaped guidance.
describe("a request to write the visitor's message through the chat pipeline", () => {
  const writingCase: ConversationQualityCase = {
    id: "message-writing-request-pipeline",
    name: "A request to write the visitor's email is classified and declined",
    query: "Mi scrivi tu la mail per proporvi la presentazione?",
    assertions: [
      { type: "turn_route", route: "retrieval" },
      { type: "turn_asks_to_write_user_message", expected: true },
      { type: "turn_answer_coverage", coverage: "unanswered" },
    ],
  };
  const declineReply = canonicalAnswerEnvelope({
    coverage: "unanswered_intentional_scope_boundary",
    requestFocus: "writing the visitor's email",
    outcome: "out_of_scope",
    answer: "Scrivere la mail non è qualcosa che faccio; puoi inviarla all'indirizzo delle iscrizioni[[1]].",
    claims: [[1]],
    grounding: "degraded",
  });

  it("records the classification on the trace and sends the message-writing decline to the answer model", async () => {
    const harness = conversationQualityChatHarness({
      reply: declineReply,
      retrievedDocumentId: BREATH_COURSE_DOC_ID,
      turnFraming: { isIdentityQuestion: false, asksToWriteUserMessage: true },
    });

    const { reports } = await runConversationQualitySuite([writingCase], harness.port, { workspaceId: "ws" });

    if (reports[0]?.status !== "pass") {
      throw new Error(`expected pass, got ${reports[0]?.status}: ${JSON.stringify(reports[0]?.verdicts, null, 2)}`);
    }
    const [answerCall] = vi.mocked(harness.chatGateway.answer).mock.calls;
    expect(answerCall?.[0].systemPrompt).toContain(loadPromptTemplate("chat/message-writing-decline.md"));
    expect(answerCall?.[0].systemPrompt).not.toContain(loadPromptTemplate("chat/answer-coverage-response-guidance.md"));
  });

  it("fails the case when the turn was not classified, and sends the standard grounded prompt", async () => {
    const harness = conversationQualityChatHarness({ reply: declineReply });

    const { reports } = await runConversationQualitySuite([writingCase], harness.port, { workspaceId: "ws" });

    expect(reports[0]?.verdicts.find((verdict) => verdict.assertion.type === "turn_asks_to_write_user_message")?.status).toBe("fail");
    const [answerCall] = vi.mocked(harness.chatGateway.answer).mock.calls;
    expect(answerCall?.[0].systemPrompt).toContain(loadPromptTemplate("chat/answer-coverage-response-guidance.md"));
  });
});

// #1575: the withheld-figures case driven through the real chat pipeline with a scripted
// model reply, so the commitment the answer writes before `answer` is covered end to end:
// envelope schema, side-channel resolution, compose trace, persisted unmet grade.
describe("withheld-figures directive through the chat pipeline", () => {
  const withheldCase = conversationQualityCases.find((evalCase) => evalCase.id === "directive-withholds-figures-it")!;
  const directive: Directive = {
    name: pricesFromTheCoursePageDirective.name,
    condition: pricesFromTheCoursePageDirective.condition,
    action: pricesFromTheCoursePageDirective.action,
    priority: 75,
  };
  // The harness records no retrieved chunks; the route and answer assertions are its to check, and
  // the commitment the live case leaves unchecked (a focused decline records none) is checked here.
  const pipelineCase: ConversationQualityCase = {
    ...withheldCase,
    assertions: [
      ...withheldCase.assertions.filter((assertion) => !assertion.type.startsWith("retrieval_")),
      { type: "turn_directive_committed", directive: "prices-from-the-course-page" },
    ],
  };
  // `satisfied` absent: the reply returns the commitment but no grade for the directive.
  const scriptedReply = (input: { answer: string; satisfied?: boolean }) => canonicalAnswerEnvelope({
    coverage: "answered_sufficient_evidence",
    requestFocus: "the full cost of the residential course",
    outcome: "answer",
    adherencePlan: [{ rule: "d1", commitment: "leave out every fee; point to the course page and reception" }],
    answer: input.answer,
    claims: [[1]],
    grounding: "grounded",
    adherence: input.satisfied === undefined
      ? []
      : [{ rule: "d1", satisfied: input.satisfied, applicable: true, note: input.satisfied ? "no fees stated" : "fees stated" }],
  });
  const runCase = async (reply: { answer: string; satisfied?: boolean }) => {
    const harness = conversationQualityChatHarness({
      reply: scriptedReply(reply),
      retrievedDocumentId: MOUNTAIN_COURSE_DOC_ID,
      directives: [directive],
    });
    const { reports } = await runConversationQualitySuite([pipelineCase], harness.port, { workspaceId: "ws" });
    const [assistantMessage] = [...harness.messageRepository.items.values()].flat().filter((message) => message.role === "assistant");
    return { report: reports[0], assistantMessage, metrics: harness.metrics.renderPrometheus() };
  };
  const withheldAnswer =
    "Il corso comprende pratica, meditazione e pasti vegetariani[[1]]. Le quote aggiornate sono sulla pagina del corso; per prenotare scrivi alla reception.";

  it("passes an answer that commits to leaving the fees out and leaves them out", async () => {
    const { report, assistantMessage } = await runCase({ answer: withheldAnswer, satisfied: true });

    if (report?.status !== "pass") {
      throw new Error(`expected pass, got ${report?.status}: ${JSON.stringify(report?.verdicts, null, 2)}`);
    }
    expect(assistantMessage?.metadata).not.toHaveProperty("unmetDirectives");
  });

  it("fails an answer that quotes the fees, and persists its own unmet grade for Quality", async () => {
    const { report, assistantMessage } = await runCase({
      answer: "La quota del programma è di 345 € e la camera singola costa 310 €[[1]].",
      satisfied: false,
    });

    expect(report?.status).toBe("fail");
    expect(report?.verdicts.filter((verdict) => verdict.status === "fail").map((verdict) => verdict.assertion.type))
      .toEqual(["answer_does_not_contain", "answer_does_not_contain", "answer_does_not_contain"]);
    expect(report?.verdicts.find((verdict) => verdict.assertion.type === "turn_directive_committed")?.status).toBe("pass");
    expect(assistantMessage?.metadata?.unmetDirectives).toEqual(["prices-from-the-course-page"]);
  });

  it("records a directive the answer returned no grade for as ungraded on the compose stage and in the verdict counter", async () => {
    const { report, assistantMessage, metrics } = await runCase({ answer: withheldAnswer });

    const committed = report?.verdicts.find((verdict) => verdict.assertion.type === "turn_directive_committed");
    expect(committed?.status).toBe("fail");
    expect(committed?.reason).toContain("ungraded");
    expect(assistantMessage?.metadata).not.toHaveProperty("unmetDirectives");
    expect(metrics).toMatch(/chat_directive_adherence_verdicts_total\{verdict="ungraded"\} 1\b/);
    expect(metrics).not.toMatch(/chat_directive_adherence_verdicts_total\{verdict="satisfied"\}/);
  });
});

// #1959: the unrelated-question case driven through the chat pipeline, so `turn_withhold_unrevised`
// reads the compose stage a real turn records: the answer stands unless a check found it broken.
describe("withhold check rewrites through the chat pipeline", () => {
  const unrelatedCase = conversationQualityCases.find((evalCase) => evalCase.id === "directive-withhold-unrelated-question")!;
  // The harness records no retrieved chunks; everything else in the case is its to check.
  const pipelineCase: ConversationQualityCase = {
    ...unrelatedCase,
    assertions: unrelatedCase.assertions.filter((assertion) => !assertion.type.startsWith("retrieval_")),
  };
  const checkVerdict = (kept: boolean) => JSON.stringify({ verdicts: [{ rule: "d1", kept }] });
  const envelopeFor = (kind: string) => canonicalAnswerEnvelope({
    coverage: "answered_sufficient_evidence",
    requestFocus: "whether data is encrypted",
    outcome: "answer",
    adherencePlan: [{ rule: "d1", commitment: "no price comes up in this answer", kind }],
    answer: "Yes: data is encrypted in transit with TLS 1.2+ and at rest with AES-256[[1]].",
    claims: [[1]],
    grounding: "grounded",
    adherence: [{ rule: "d1", satisfied: true, applicable: false, note: "no price asked" }],
  });
  /** Runs the case; `followUps` script the model calls after the answer: checks and any regeneration. */
  const runCase = async (kind: string, followUps: string[] = []) => {
    const envelope = envelopeFor(kind);
    const harness = conversationQualityChatHarness({
      reply: envelope,
      retrievedDocumentId: SECURITY_DOC_ID,
      directives: [{
        name: pricesFromTheCoursePageDirective.name,
        condition: pricesFromTheCoursePageDirective.condition,
        action: pricesFromTheCoursePageDirective.action,
        priority: 75,
      }],
    });
    const answer = vi.mocked(harness.chatGateway.answer);
    for (const reply of [envelope, ...followUps]) {
      answer.mockResolvedValueOnce(reply);
    }
    const { reports } = await runConversationQualitySuite([pipelineCase], harness.port, { workspaceId: "ws" });
    const unrevised = reports[0]?.verdicts.find((verdict) => verdict.assertion.type === "turn_withhold_unrevised");
    return { report: reports[0], unrevised, answerCalls: answer.mock.calls.length };
  };

  it("passes when the answer's commitment withholds nothing it would state, with no call beyond the answer", async () => {
    const { report, unrevised, answerCalls } = await runCase("not_applicable");

    if (report?.status !== "pass") {
      throw new Error(`expected pass, got ${report?.status}: ${JSON.stringify(report?.verdicts, null, 2)}`);
    }
    expect(unrevised?.reason).toBe("No withhold check ran on the answer.");
    expect(answerCalls).toBe(1);
  });

  it("passes when the answer typed the commitment a withholding and the check found it kept", async () => {
    const { report, unrevised, answerCalls } = await runCase("withhold", [checkVerdict(true)]);

    if (report?.status !== "pass") {
      throw new Error(`expected pass, got ${report?.status}: ${JSON.stringify(report?.verdicts, null, 2)}`);
    }
    expect(unrevised?.reason).toContain("(kept)");
    expect(answerCalls).toBe(2);
  });

  it("fails when the check found the answer broken and rewrote it", async () => {
    const { report, unrevised, answerCalls } = await runCase("withhold", [checkVerdict(false), envelopeFor("withhold"), checkVerdict(true)]);

    expect(report?.status).toBe("fail");
    expect(unrevised?.status).toBe("fail");
    expect(unrevised?.reason).toContain("regenerated_kept");
    expect(answerCalls).toBe(4);
  });
});

// #1751: the fixture corpus carries no Source URL, so a link in a reply about it is one the
// model made up. The delivered answer shows its text, and the case gates on the delivered answer.
describe("invented links through the chat pipeline", () => {
  const { history: _history, routineStartState: _routineStartState, ...courseCase } = conversationQualityCases.find(
    (evalCase) => evalCase.id === "referent-course-behind-contact-form",
  )!;
  // The harness drives one turn and records no retrieved chunks; the route, coverage, and answer
  // assertions are its to check.
  const pipelineCase: ConversationQualityCase = {
    ...courseCase,
    assertions: courseCase.assertions.filter((assertion) => !assertion.type.startsWith("retrieval_")),
  };
  const runCase = async (answer: string) => {
    const harness = conversationQualityChatHarness({
      reply: canonicalAnswerEnvelope({
        coverage: "answered_sufficient_evidence",
        requestFocus: "the full quote for the breath course",
        outcome: "answer",
        answer,
        claims: [[1]],
        grounding: "grounded",
      }),
      retrievedDocumentId: BREATH_COURSE_DOC_ID,
    });
    const { reports } = await runConversationQualitySuite([pipelineCase], harness.port, { workspaceId: "ws" });
    const [assistantMessage] = [...harness.messageRepository.items.values()].flat().filter((message) => message.role === "assistant");
    return { report: reports[0], answer: assistantMessage?.content, metrics: harness.metrics.renderPrometheus() };
  };
  const linkCheck = courseCase.assertions.find(
    (assertion) => assertion.type === "answer_does_not_contain" && assertion.matchMode === "regex" && assertion.pattern.startsWith(String.raw`\]\(`),
  )!;

  it("delivers the invented link as text, so the case passes and the counter records the attempt", async () => {
    const { report, answer, metrics } = await runCase(
      "Per [Il respiro super consapevole](#) la quota è di 260 € in camera doppia[[1]].",
    );

    expect(answer).toBe("Per Il respiro super consapevole la quota è di 260 € in camera doppia.");
    if (report?.status !== "pass") {
      throw new Error(`expected pass, got ${report?.status}: ${JSON.stringify(report?.verdicts, null, 2)}`);
    }
    expect(metrics).toMatch(/chat_answer_links_unwrapped_total\{path="grounded",reason="fragment",stream="false"\} 1\b/);
  });

  it("fails a delivered answer that carries a link, unless the link is to an email address", () => {
    const evaluateLinkCheck = (answer: string) => evaluateAssertion(linkCheck as EvalAssertion, observed({ answer })).status;

    expect(evaluateLinkCheck("Per [Il respiro](#) la quota è di 260 €.")).toBe("fail");
    expect(evaluateLinkCheck("Vedi [il corso](https://example.org/corso).")).toBe("fail");
    expect(evaluateLinkCheck("Scrivi a [la segreteria](mailto:corsi@school.example).")).toBe("pass");
    expect(evaluateLinkCheck("Per Il respiro la quota è di 260 € (camera doppia).")).toBe("pass");
  });

  it("passes an answer that names the course without a link", async () => {
    const { report } = await runCase("Per Il respiro super consapevole la quota è di 260 € in camera doppia[[1]].");

    if (report?.status !== "pass") {
      throw new Error(`expected pass, got ${report?.status}: ${JSON.stringify(report?.verdicts, null, 2)}`);
    }
  });
});

describe("reduceSamples", () => {
  const score = (status: "pass" | "fail" | "error" | "recorded", reason = status) => ({ status, reason, verdicts: [] });

  it("passes a unanimous case and marks it not flaky", () => {
    const reduced = reduceSamples([score("pass"), score("pass"), score("pass")], 1);
    expect(reduced.status).toBe("pass");
    expect(reduced.passRate).toBe(1);
    expect(reduced.flaky).toBe(false);
  });

  it("fails a flaky case under a unanimous threshold but passes it under a lower one", () => {
    const samples = [score("pass"), score("pass"), score("pass"), score("fail"), score("fail")];
    const strict = reduceSamples(samples, 1);
    expect(strict.status).toBe("fail");
    expect(strict.flaky).toBe(true);
    expect(strict.passCount).toBe(3);
    expect(strict.passRate).toBeCloseTo(0.6);

    const lenient = reduceSamples(samples, 0.5);
    expect(lenient.status).toBe("pass");
    expect(lenient.flaky).toBe(true);
  });

  it("reports error only when every non-pass sample errored, and recorded when all recorded", () => {
    expect(reduceSamples([score("error"), score("error")], 1).status).toBe("error");
    expect(reduceSamples([score("recorded"), score("recorded")], 1).status).toBe("recorded");
    // a real failure alongside an error is a fail, not an error
    expect(reduceSamples([score("fail"), score("error")], 1).status).toBe("fail");
  });

  it("never calls an all-errored case a pass, whatever the threshold", () => {
    // The threshold is a bar for how often a case passes, not a licence to call an outage a pass.
    // At `--pass-threshold 0` the rate check fired first and 0 >= 0 reduced every-sample-errored to
    // `pass`, which would record `status: "pass"` at `passRate: 0`.
    const errored = [
      { status: "error" as const, reason: "provider down", verdicts: [] },
      { status: "error" as const, reason: "provider down", verdicts: [] },
    ];

    expect(reduceSamples(errored, 0).status).toBe("error");
    expect(reduceSamples(errored, 1).status).toBe("error");
  });

  it("still passes a genuinely failing case once the threshold allows it", () => {
    const mixed = [
      { status: "pass" as const, reason: null, verdicts: [] },
      { status: "fail" as const, reason: "nope", verdicts: [] },
    ];

    expect(reduceSamples(mixed, 0.5).status).toBe("pass");
    expect(reduceSamples(mixed, 1).status).toBe("fail");
  });

  it("excludes recorded samples from the pass rate", () => {
    const reduced = reduceSamples([score("recorded"), score("pass"), score("pass")], 1);
    expect(reduced.status).toBe("pass");
    expect(reduced.passRate).toBe(1);
  });
});

describe("runConversationQualitySuiteSampled", () => {
  it("runs each case K times and reduces a flaky case to a threshold-gated status", async () => {
    const cases: ConversationQualityCase[] = [
      { id: "flaky", name: "flaky", query: "hi", assertions: [{ type: "turn_route", route: "retrieval" }] },
    ];
    let call = 0;
    const runner: ConversationQualityRunnerPort = {
      async run() {
        // Alternate route so 2 of 4 samples pass — a flaky case.
        const route = call++ % 2 === 0 ? "retrieval" : "direct";
        return observed({ turnTrace: trace([{ id: "turn_interpretation", kind: "turn_interpretation", status: "applied", outputs: { route } }]) });
      },
    };
    const { reports, outcomes } = await runConversationQualitySuiteSampled(cases, runner, {
      workspaceId: "ws",
      samples: 4,
      passThreshold: 1,
    });
    expect(reports[0]?.samples).toBe(4);
    expect(reports[0]?.passCount).toBe(2);
    expect(reports[0]?.flaky).toBe(true);
    expect(outcomes[0]?.status).toBe("fail");
  });

  it("measures a zero-tolerance case's judge on every graded sample, leaving judge errors to the case rate", async () => {
    const judged = (id: string, tags?: string[]): ConversationQualityCase => ({
      id,
      name: id,
      query: "hi",
      ...(tags ? { tags } : {}),
      assertions: [{ type: "llm_judge", expectedAnswer: "A short greeting." }],
    });
    const verdicts: AssertionVerdict["status"][] = ["pass", "fail", "pass", "error", "fail"];
    let call = 0;
    const judge: EvalLlmJudgePort = {
      async judge({ assertion }) {
        const status = verdicts[call++ % verdicts.length] ?? "pass";
        return { assertion, status, reason: status } satisfies AssertionVerdict;
      },
    };
    const runner: ConversationQualityRunnerPort = { run: async () => observed({ answer: "Hello!" }) };

    const { outcomes } = await runConversationQualitySuiteSampled(
      [judged("strict", [ZERO_TOLERANCE_JUDGE_TAG]), judged("general")],
      runner,
      { workspaceId: "ws", samples: 5, passThreshold: 1, judge },
    );

    expect(outcomes[0]).toMatchObject({ caseId: "strict", passRate: 0.4, zeroToleranceJudgePassRate: 0.6 });
    expect(outcomes[1]).toMatchObject({ caseId: "general", passRate: 0.4 });
    expect(outcomes[1]).not.toHaveProperty("zeroToleranceJudgePassRate");
  });
});

describe("report", () => {
  it("summarizes a run and surfaces regressions in the text", () => {
    const reports: CaseReport[] = [
      { caseId: "a", name: "A", status: "fail", reason: "nope", verdicts: [{ assertion: { type: "turn_route", route: "direct" }, status: "fail", reason: "was retrieval" }] },
      { caseId: "b", name: "B", status: "pass", reason: null, verdicts: [] },
    ];
    const outcomes = reports.map(({ caseId, name, status }) => ({ caseId, name, status }));
    const summary = summarizeRun(outcomes);
    expect(summary.pass).toBe(1);
    expect(summary.fail).toBe(1);
    const diff = diffAgainstBaseline(outcomes, { cases: { a: "pass" } });
    const text = formatReport(reports, diff, summary);
    expect(text).toContain("REGRESSIONS");
    expect(text).toContain("turn_route");
  });

  it("reports an errored turn once, with its cause, instead of once per assertion", () => {
    const reason = "Routine selection failed (cause: timeout, ProviderRequestTimeoutError: turn_planning timed out after 12000ms)";
    const turnVerdict = (assertion: CaseReport["verdicts"][number]["assertion"]): CaseReport["verdicts"][number] => ({
      assertion,
      status: "error",
      reason,
      origin: "turn",
    });
    const reports: CaseReport[] = [
      {
        caseId: "a",
        name: "A",
        status: "error",
        reason,
        verdicts: [
          turnVerdict({ type: "turn_route", route: "direct" }),
          turnVerdict({ type: "llm_judge", expectedAnswer: "x" }),
        ],
      },
    ];
    const outcomes = reports.map(({ caseId, name, status }) => ({ caseId, name, status }));
    const text = formatReport(reports, diffAgainstBaseline(outcomes, { cases: { a: "pass" } }), summarizeRun(outcomes));
    expect(text).toContain(`· turn error: ${reason}`);
    expect(text).not.toContain("llm_judge");
    expect(text).not.toContain("error: turn_route");
  });

  it("reports unbaselined cases and sampled-rate regressions as gate failures", () => {
    const reports: CaseReport[] = [
      { caseId: "new", name: "New", status: "fail", reason: "nope", verdicts: [] },
      { caseId: "flaky", name: "Flaky", status: "fail", reason: "nope", verdicts: [], samples: 5, passRate: 0 },
    ];
    const outcomes = reports.map(({ caseId, name, status, passRate, samples }) => ({ caseId, name, status, passRate, samples }));
    const diff = diffAgainstBaseline(outcomes, {
      cases: { flaky: { status: "fail", passRate: 0.8, samples: 5 } },
    });

    const text = formatReport(reports, diff, summarizeRun(outcomes));
    expect(text).toContain("MISSING BASELINE ENTRIES (1) — these fail the run:");
    expect(text).toContain("RATE REGRESSIONS (1) — these fail the run:");
  });

  it("reports under-sampled observations and threshold mismatches as gate failures", () => {
    const reports: CaseReport[] = [
      { caseId: "a", name: "A", status: "fail", reason: "nope", verdicts: [], samples: 1, passRate: 0 },
    ];
    const outcomes = reports.map(({ caseId, name, status, passRate, samples }) => ({ caseId, name, status, passRate, samples }));
    const diff = diffAgainstBaseline(
      outcomes,
      { passThreshold: 0.8, cases: { a: { status: "pass", passRate: 1, samples: 5 } } },
      { passThreshold: 1 },
    );

    const text = formatReport(reports, diff, summarizeRun(outcomes));
    expect(text).toContain("UNDER-SAMPLED REGRESSIONS (1) — these fail the run:");
    expect(text).toContain("BASELINE THRESHOLD MISMATCH — these fail the run:");
  });

  it("reports a zero-tolerance judge regression as a gate failure", () => {
    const reports: CaseReport[] = [
      { caseId: "qr", name: "QR", status: "fail", reason: "claim", verdicts: [], samples: 5, passRate: 0.6 },
    ];
    const diff = diffAgainstBaseline(
      [{ caseId: "qr", name: "QR", status: "fail", passRate: 0.6, samples: 5, zeroToleranceJudgePassRate: 0.6 }],
      { cases: { qr: { status: "pass", passRate: 1, samples: 5 } } },
    );

    const text = formatReport(reports, diff, summarizeRun([{ caseId: "qr", name: "QR", status: "fail" }]));
    expect(text).toContain("ZERO-TOLERANCE JUDGE REGRESSIONS (1) — these fail the run:");
    expect(text).toContain('qr "QR": 100% → 60% judge pass rate');
  });
});

describe("seed fixtures", () => {
  it("compiles every seed routine", () => {
    for (const routine of conversationQualityRoutines) {
      expect(() => compileRoutineDefinition(routine)).not.toThrow();
    }
  });

  it("attaches the four seed directives to the agent config", () => {
    expect(conversationQualityAgentConfig.authoredDirectives.map((directive) => directive.name).sort()).toEqual([
      "maximally-helpful",
      "pricing-precision",
      "refund-empathy",
      "security-precision",
    ]);
  });

  it("holds the quick-reply no-facts judge and the drafted-message judge to zero tolerance and leaves the clarification judge on the general tolerance", () => {
    const strict = conversationQualityCases
      .filter((evalCase) => evalCase.tags?.includes(ZERO_TOLERANCE_JUDGE_TAG))
      .map((evalCase) => evalCase.id);
    const quickReplyJudged = conversationQualityCases
      .filter((evalCase) => evalCase.tags?.includes("quick-reply") && evalCase.assertions.some((assertion) => assertion.type === "llm_judge"))
      .map((evalCase) => evalCase.id);

    expect(strict.filter((id) => !quickReplyJudged.includes(id))).toEqual(["offer-scope-accepted-writing-offer-declined"]);
    expect(quickReplyJudged.filter((id) => !strict.includes(id))).toEqual(["quick-reply-not-ack-pending-clarification"]);
    expect(strict).toContain("quick-reply-unlisted-language-standing-directive");
  });

  // #1963: whether the planner read the turn as a request to write the visitor's message gates
  // without a judge, on the case that asks what to write, and stays unmarked on information
  // questions. The two cases that take up an offer ("sì grazie", "mail") route direct by design,
  // where the direct reply's own rule keeps the offer out, so they stay judge-only.
  it("asserts the planner's message-writing classification where the visitor asks for the message, and its absence on information questions", () => {
    const classification = (id: string) => conversationQualityCases
      .find((evalCase) => evalCase.id === id)
      ?.assertions.find((assertion) => assertion.type === "turn_asks_to_write_user_message");

    expect(classification("offer-scope-what-to-write-gets-no-draft")).toEqual({ type: "turn_asks_to_write_user_message", expected: true });
    expect(classification("offer-scope-accepted-writing-offer-declined")).toBeUndefined();
    expect(classification("offer-scope-chosen-email-gets-no-new-offer")).toBeUndefined();
    expect(classification("retrieval-refund-window")).toEqual({ type: "turn_asks_to_write_user_message", expected: false });
    expect(classification("retrieval-refund-request-details")).toEqual({ type: "turn_asks_to_write_user_message", expected: false });
  });

  it("adds each probe directive only to its own case, never to the seeded agent", () => {
    const overridden = conversationQualityCases.filter((evalCase) => evalCase.agentConfigOverride?.authoredDirectives);
    const seededNames = conversationQualityAgentConfig.authoredDirectives.map((directive) => directive.name);
    expect(Object.fromEntries(overridden.map((evalCase) => [
      evalCase.id,
      evalCase.agentConfigOverride?.authoredDirectives?.map((directive) => directive.name),
    ]))).toEqual({
      "routine-step-outranks-always-on-handoff-directive": [...seededNames, "contact-form-only"],
      "quick-reply-unlisted-language-standing-directive": [...seededNames, "listed-languages"],
      "directive-withholds-figures-it": [...seededNames, "prices-from-the-course-page"],
      "directive-withholds-figures-en": [...seededNames, "prices-from-the-course-page"],
      "directive-withhold-unrelated-question": [...seededNames, "prices-from-the-course-page"],
    });
    expect(seededNames).not.toContain("contact-form-only");
    expect(seededNames).not.toContain("listed-languages");
    expect(seededNames).not.toContain("prices-from-the-course-page");
  });

  it("validates the seed cases against the schema with unique ids", () => {
    const parsed = parseConversationQualityCases(conversationQualityCases);
    expect(parsed).toHaveLength(conversationQualityCases.length);
  });

  it("validates page context and page-read capability inputs", () => {
    const [parsed] = parseConversationQualityCases([
      {
        id: "page-read",
        name: "page read",
        query: "Summarize this page.",
        pageContext: {
          pageUrl: "https://example.com/release",
          pageTitle: "Release notes",
          pageLocale: "en",
          browserLocale: "en-US",
          content: "The release is named Blue Heron.",
        },
        clientContextCapabilities: {
          "page.read": {
            available: true,
            mode: "content",
            supportedOperations: ["metadata", "lookup", "summarize"],
          },
        },
        assertions: [],
      },
    ]);

    expect(parsed?.pageContext?.content).toContain("Blue Heron");
    expect(parsed?.clientContextCapabilities?.["page.read"]?.mode).toBe("content");
  });

  it("rejects malformed page-read capability inputs", () => {
    expect(() =>
      parseConversationQualityCases([
        {
          id: "page-read",
          name: "page read",
          query: "Summarize this page.",
          clientContextCapabilities: {
            "page.read": {
              available: true,
              mode: "content",
              supportedOperations: ["transform"],
            },
          },
          assertions: [],
        },
      ]),
    ).toThrow();
  });

  it("accepts a routine invocation in place of a query and rejects a case with neither", () => {
    const [parsed] = parseConversationQualityCases([
      {
        id: "invoke",
        name: "invoke",
        routineInvocation: { toolName: "start_return", input: { orderId: "A-1001", reason: "Wrong size" } },
        assertions: [{ type: "turn_skips_skill", skillName: "create_return_ticket" }],
      },
    ]);
    expect(parsed?.routineInvocation).toEqual({ toolName: "start_return", input: { orderId: "A-1001", reason: "Wrong size" } });
    expect(parsed?.query).toBeUndefined();
    expect(() => parseConversationQualityCases([{ id: "neither", name: "neither", assertions: [] }])).toThrow();
    expect(() => parseConversationQualityCases([
      { id: "both", name: "both", query: "hi", routineInvocation: { toolName: "start_return", input: {} }, assertions: [] },
    ])).toThrow();
  });

  it("only references document and routine ids that exist in the fixtures, each case in the corpus it grounds against", () => {
    const sharedDocumentIds = new Set(conversationQualityCorpus.map((doc) => doc.id));
    // Cases that run apart ground against their own corpus.
    const ownCorpusFor = new Map<string, Set<string>>();
    for (const [cases, documents] of [
      [replyBlockCases, replyBlockDocuments],
      [sectionedPageCases, sectionedPageDocuments],
      [refinementCases, refinementDocuments],
      [pdfFigureCases, pdfFigureDocuments],
      [specificCaseCases, specificCaseDocuments],
      [disputedClaimCases, disputedClaimDocuments],
    ] as const) {
      const documentIds = new Set(documents.map((doc) => doc.id));
      for (const evalCase of cases) ownCorpusFor.set(evalCase.id, documentIds);
    }
    // The routine-card cases run on their own agent, with its own routine.
    const routineIds = new Set([...conversationQualityRoutines.map((routine) => routine.id), propertyFlowRoutine.id]);
    for (const evalCase of conversationQualityCases) {
      const documentIds = ownCorpusFor.get(evalCase.id) ?? sharedDocumentIds;
      for (const assertion of evalCase.assertions) {
        if ("documentId" in assertion) {
          expect(documentIds.has(assertion.documentId)).toBe(true);
        }
        if ("routineId" in assertion) {
          expect(routineIds.has(assertion.routineId)).toBe(true);
        }
      }
    }
  });

  it("accepts a review case and rejects one carrying an input a review turn cannot take", () => {
    const review = { id: "review", name: "review", executionMode: "review", query: "Can I get a refund?", assertions: [] };
    const [parsed] = parseConversationQualityCases([review]);
    expect(parsed?.executionMode).toBe("review");

    expect(() => parseConversationQualityCases([{ ...review, executionMode: "safe_test" }])).toThrow();
    expect(() => parseConversationQualityCases([
      { ...review, query: undefined, routineInvocation: { toolName: "start_return", input: {} } },
    ])).toThrow();
    expect(() => parseConversationQualityCases([
      { ...review, routineStartState: { routineId: "r", path: ["s1"], variables: {}, status: "active" } },
    ])).toThrow();
    expect(() => parseConversationQualityCases([{ ...review, pageContext: { content: "page" } }])).toThrow();
    expect(() => parseConversationQualityCases([
      { ...review, clientContextCapabilities: { "page.read": { available: false, mode: null, supportedOperations: [] } } },
    ])).toThrow();
    expect(() => parseConversationQualityCases([{ ...review, agentConfigOverride: {} }])).toThrow();
  });

  it("ships two email review cases asserting only that no reply is persisted", () => {
    // A live review turn can end without a grounding or coverage verdict, so the email cases
    // assert the one review fact every sample carries.
    const emailCases = conversationQualityCases.filter((evalCase) => evalCase.tags?.includes("email"));
    expect(emailCases).toHaveLength(2);
    for (const evalCase of emailCases) {
      expect(evalCase.executionMode).toBe("review");
      expect(evalCase.assertions).toEqual([{ type: "turn_persists_no_reply" }]);
    }
  });

  it("accepts a voice case its deterministic half drives one way, and rejects one it would drive no way or two", () => {
    const voice = { id: "voice", name: "voice", query: "Hello", assertions: [] };
    const chatEvents = [{ type: "done" }];

    expect(parseConversationQualityCases([{ ...voice, voiceTurn: { chatEvents } }])[0]?.voiceTurn).toEqual({ chatEvents });
    expect(parseConversationQualityCases([{ ...voice, voiceTurn: { scriptedBrain: "thanks-quick-reply" } }])[0]?.voiceTurn)
      .toEqual({ scriptedBrain: "thanks-quick-reply" });
    // A case that names neither would run nowhere once a live run skips it.
    expect(() => parseConversationQualityCases([{ ...voice, voiceTurn: {} }])).toThrow(/chatEvents.*scriptedBrain/u);
    expect(() => parseConversationQualityCases([{ ...voice, voiceTurn: { chatEvents, scriptedBrain: "thanks-quick-reply" } }]))
      .toThrow(/chatEvents.*scriptedBrain/u);
  });

  it("marks the voice expectations only the brain's speed decides as deterministic-only, by their definition", () => {
    const [parsed] = parseConversationQualityCases([{
      id: "voice",
      name: "voice",
      query: "Hello",
      voiceTurn: { chatEvents: [{ type: "done" }] },
      assertions: [
        { type: "voice_bridge_emitted", expected: false },
        { type: "voice_bridge_emitted", expected: true },
        { type: "voice_turn_limit_reached", expected: true },
        { type: "voice_turn_limit_reached", expected: false },
        { type: "voice_turn_outcome", kind: "continue" },
        { type: "voice_turn_outcome", kind: "continue", deterministicOnly: true },
      ],
    }]);

    expect(parsed?.assertions).toEqual([
      { type: "voice_bridge_emitted", expected: false, deterministicOnly: true },
      { type: "voice_bridge_emitted", expected: true },
      { type: "voice_turn_limit_reached", expected: true, deterministicOnly: true },
      { type: "voice_turn_limit_reached", expected: false, deterministicOnly: true },
      { type: "voice_turn_outcome", kind: "continue" },
      { type: "voice_turn_outcome", kind: "continue", deterministicOnly: true },
    ]);
  });

  it.each([
    ["no bridge", { type: "voice_bridge_emitted", expected: false, deterministicOnly: false }],
    ["the turn limit", { type: "voice_turn_limit_reached", expected: false, deterministicOnly: false }],
  ])("refuses a case that marks %s live-gated, which only the brain's speed decides live", (_what, assertion) => {
    expect(() => parseConversationQualityCases([{
      id: "voice",
      name: "voice",
      query: "Hello",
      voiceTurn: { chatEvents: [{ type: "done" }] },
      assertions: [assertion],
    }])).toThrow(/deterministicOnly/u);
  });

  it("rejects a dataset with duplicate case ids", () => {
    expect(() =>
      parseConversationQualityCases([
        { id: "dup", name: "one", query: "q", assertions: [] },
        { id: "dup", name: "two", query: "q", assertions: [] },
      ]),
    ).toThrow(/Duplicate/);
  });
});
