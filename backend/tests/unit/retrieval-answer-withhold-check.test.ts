import { describe, expect, it } from "vitest";

import type { SteeringRule } from "@radioso/conversation-contract";
import type { ChatGateway, ChatGatewayInput } from "../../src/modules/chat/contracts/chatGateway.js";
import { AssistantSuggestionExpansionService } from "../../src/modules/chat/services/assistantSuggestionExpansionService.js";
import { ChatAnswerPresenter } from "../../src/modules/chat/services/chatAnswerPresenter.js";
import { ChatAnswerSupport } from "../../src/modules/chat/services/chatAnswerSupport.js";
import type { PreparedSession } from "../../src/modules/chat/services/chatSessionPreparer.js";
import type { FallbackReplyComposer } from "../../src/modules/chat/services/fallbackReplyComposer.js";
import { RetrievalAnswerComposer } from "../../src/modules/chat/services/retrievalTurnSkill.js";
import type { TurnStreamResult } from "../../src/modules/chat/services/turnOutcome.js";
import { createWithholdCommitmentCheck } from "../../src/modules/directives/public.js";
import type { RetrievalPipelineResult } from "../../src/modules/retrieval/public.js";
import { createDirectiveAdherenceSideChannel } from "../../src/shared/domain/directiveAdherence.js";

// #1959: an independent check runs only when the answer's plan withholds something, and a
// broken commitment earns one regeneration that names it.

const pricesRule: SteeringRule = {
  id: "d1",
  directiveName: "prices-from-the-course-page",
  action: "Leave every price, fee, and cost figure out of the answer. Point the visitor to the pricing page.",
  source: "directive",
  lifespan: "response",
};

const session = (): PreparedSession => ({
  agent: { id: "agent-1", workspaceId: "workspace-1", chatModelOverride: null } as never,
  conversation: { id: "conversation-1", workspaceId: "workspace-1", sourceChannel: "website_embed" } as never,
  history: [],
  userMessage: { id: "message-1", content: "How much is the Pro plan?" } as never,
  effectiveQuery: "How much is the Pro plan?",
  turnRoute: "retrieval",
  pageContext: null,
  resolvedContext: { fragments: [], renderFragments: [], staged: [], snapshot: {} },
  directiveSteering: { rules: [pricesRule], matches: [], omissions: [] },
  retrieval: {
    systemPrompt: "system",
    prompt: "Result 1 (Pricing): The Pro plan costs 49 per month and includes priority support.",
    responseIdentity: null,
    responseSettings: { suggestedQuestionsEnabled: false, suggestedQuestionsCount: 0, citationHoldEnabled: true },
    diagnostics: {},
    contexts: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Pricing", content: "The Pro plan costs 49 per month.", metadata: {} }],
  } as unknown as RetrievalPipelineResult,
}) as unknown as PreparedSession;

const WITHHOLD_PLAN = [{ rule: "d1", commitment: "Leave the Pro plan price out; point to the pricing page", kind: "withhold" }];
const STYLE_PLAN = [{ rule: "d1", commitment: "Two short sentences", kind: "style" }];

const envelope = (
  answer: string,
  adherencePlan: unknown[],
  head: { coverage?: string; outcome?: string; claims?: number[][] } = {},
) => JSON.stringify({
  coverage: head.coverage ?? "answered_sufficient_evidence",
  requestFocus: "the Pro plan price",
  outcome: head.outcome ?? "answer",
  adherencePlan,
  answer,
  v: 2,
  claims: head.claims ?? [[1]],
  suggestions: [],
  grounding: "degraded",
  adherence: [{ rule: "d1", satisfied: true, applicable: true, note: "followed" }],
});

const LEAK = "The Pro plan costs 49 per month[[1]].";
const KEPT = "The Pro plan includes priority support; the pricing page lists its current price[[1]].";
const verdict = (kept: boolean) => JSON.stringify({ verdicts: [{ rule: "d1", kept }] });

const isCheck = (input: ChatGatewayInput) => input.usageContext.operation === "answer_review";

/** A gateway that answers the answer calls and the check calls each from its own script. */
const buildComposer = (answers: string[], checks: string[] = [], support = new ChatAnswerSupport()) => {
  const calls: ChatGatewayInput[] = [];
  const next = (input: ChatGatewayInput) => {
    calls.push(input);
    const reply = (isCheck(input) ? checks : answers).shift();
    if (reply === undefined) {
      throw new Error(`unexpected ${isCheck(input) ? "check" : "answer"} call`);
    }
    return reply;
  };
  const gateway: ChatGateway = {
    async answer(input) {
      return next(input);
    },
    async *streamAnswer(input) {
      const raw = next(input);
      for (let offset = 0; offset < raw.length; offset += 9) {
        yield raw.slice(offset, offset + 9);
      }
    },
  };
  const fallback: FallbackReplyComposer = {
    async composeNoContext() {
      return { text: "FOCUSED DECLINE", declineReason: "content_gap" };
    },
  };
  const composer = new RetrievalAnswerComposer(
    support,
    gateway,
    new ChatAnswerPresenter(new AssistantSuggestionExpansionService(), undefined, { supportsGroundedAnswer: () => true }),
    fallback,
    null,
    { forSteeringRules: (rules) => createDirectiveAdherenceSideChannel(rules, { withhold: { check: createWithholdCommitmentCheck(), applicationDirectiveNames: ["inline-supported-links"] } }) },
  );
  return { composer, calls };
};

const stream = async (generator: AsyncGenerator<string, TurnStreamResult>) => {
  const chunks: string[] = [];
  let step = await generator.next();
  while (!step.done) {
    chunks.push(step.value);
    step = await generator.next();
  }
  return { chunks, result: step.value };
};

describe("the withhold check on a grounded answer (#1959)", () => {
  it("takes today's path, with no extra call, when no commitment withholds anything", async () => {
    const composed = buildComposer([envelope(LEAK, STYLE_PLAN)]);
    const presented = await composed.composer.composeAnswer(session(), "How much is the Pro plan?", "en", undefined);

    expect(composed.calls).toHaveLength(1);
    expect(presented.answer).toContain("49 per month");
    expect(presented.metadata).not.toHaveProperty("withholdCheck");

    const streamed = buildComposer([envelope(LEAK, STYLE_PLAN)]);
    const { chunks, result } = await stream(streamed.composer.streamAnswer(session(), "How much is the Pro plan?", "en", undefined));

    expect(streamed.calls).toHaveLength(1);
    expect(chunks.join("")).toContain("49 per month");
    expect(result.hasStreamedAnswer).toBe(true);
    expect(result.deliveryMode).toBe("live");
  });

  it("checks a withholding answer against its commitment alone, and ships it when kept", async () => {
    const { composer, calls } = buildComposer([envelope(KEPT, WITHHOLD_PLAN)], [verdict(true)]);

    const presented = await composer.composeAnswer(session(), "How much is the Pro plan?", "en", undefined);

    expect(calls.map(isCheck)).toEqual([false, true]);
    const check = calls[1];
    expect(check?.prompt).toContain(KEPT);
    expect(check?.prompt).toContain("Leave the Pro plan price out; point to the pricing page");
    // The check reads the answer and the commitment, never the Results or the rule's own wording.
    expect(check?.prompt).not.toContain("costs 49 per month");
    expect(check?.history).toEqual([]);
    expect(presented.answer).toContain("pricing page lists its current price");
    expect(presented.metadata).toMatchObject({
      withholdCheck: { outcome: "kept", checkedDirectives: ["prices-from-the-course-page"], brokenDirectives: [] },
    });
  });

  it("regenerates once with the broken commitment named, and ships the regeneration", async () => {
    const { composer, calls } = buildComposer(
      [envelope(LEAK, WITHHOLD_PLAN), envelope(KEPT, WITHHOLD_PLAN)],
      [verdict(false), verdict(true)],
    );

    const presented = await composer.composeAnswer(session(), "How much is the Pro plan?", "en", undefined);

    expect(calls.map(isCheck)).toEqual([false, true, false, true]);
    const [first, firstCheck, regeneration, secondCheck] = calls;
    expect(regeneration?.systemPrompt).toBe(first?.systemPrompt);
    expect(regeneration?.prompt.startsWith(first?.prompt ?? "")).toBe(true);
    expect(regeneration?.prompt).toContain("Leave the Pro plan price out; point to the pricing page");
    expect(secondCheck?.prompt).toContain(KEPT);
    // Each call is its own usage event.
    expect(new Set(calls.map((call) => call.usageContext.attemptKey)).size).toBe(4);
    expect(firstCheck?.usageContext.attemptKey).not.toBe(secondCheck?.usageContext.attemptKey);
    expect(presented.answer).not.toContain("49");
    expect(presented.metadata).toMatchObject({ withholdCheck: { outcome: "regenerated_kept" } });
  });

  it("ships the regeneration and records it when the regeneration still breaks the commitment", async () => {
    const { composer } = buildComposer(
      [envelope(LEAK, WITHHOLD_PLAN), envelope("Pro is 49 a month[[1]].", WITHHOLD_PLAN)],
      [verdict(false), verdict(false)],
    );

    const presented = await composer.composeAnswer(session(), "How much is the Pro plan?", "en", undefined);

    expect(presented.answer).toContain("Pro is 49 a month");
    expect(presented.metadata).toMatchObject({
      withholdCheck: { outcome: "regenerated_broken", brokenDirectives: ["prices-from-the-course-page"] },
    });
  });

  it("keeps the first draft's verdict through a regeneration that commits a decline of its own", async () => {
    const declining = envelope("The pricing page lists the Pro plan's current price[[1]].", WITHHOLD_PLAN, {
      coverage: "unanswered_intentional_scope_boundary",
      outcome: "no_support",
    });

    const composed = buildComposer([envelope(LEAK, WITHHOLD_PLAN), declining], [verdict(false), verdict(true)]);
    const presented = await composed.composer.composeAnswer(session(), "How much is the Pro plan?", "en", undefined);

    expect(presented.answer).toContain("pricing page lists the Pro plan's current price");
    // Answered, as the first draft committed: never a decline the turn did not act on.
    expect(presented.grounding).not.toBe("no_support");
    expect(presented.metadata).toMatchObject({ withholdCheck: { outcome: "regenerated_kept" } });

    const streamed = buildComposer([envelope(LEAK, WITHHOLD_PLAN), declining], [verdict(false), verdict(true)]);
    const { result } = await stream(streamed.composer.streamAnswer(session(), "How much is the Pro plan?", "en", undefined));

    expect(result.finalPresentation.answer).toContain("pricing page lists the Pro plan's current price");
    expect(result.finalPresentation.grounding).not.toBe("no_support");
  });

  it("ships the checked first draft as regeneration_failed when the regeneration fails or declines without text", async () => {
    // No second answer is scripted, so the regeneration call throws.
    const failing = buildComposer([envelope(LEAK, WITHHOLD_PLAN)], [verdict(false)]);
    const presented = await failing.composer.composeAnswer(session(), "How much is the Pro plan?", "en", undefined);

    expect(presented.answer).toContain("49 per month");
    expect(presented.metadata).toMatchObject({
      withholdCheck: { outcome: "regeneration_failed", brokenDirectives: ["prices-from-the-course-page"] },
    });

    const blankDecline = envelope("", WITHHOLD_PLAN, { coverage: "unanswered_insufficient_evidence", outcome: "no_support" });
    const empty = buildComposer([envelope(LEAK, WITHHOLD_PLAN), blankDecline], [verdict(false)]);
    const { result } = await stream(empty.composer.streamAnswer(session(), "How much is the Pro plan?", "en", undefined));

    expect(empty.calls.map(isCheck)).toEqual([false, true, false]);
    expect(result.finalPresentation.answer).toContain("49 per month");
    expect(result.finalPresentation.metadata).toMatchObject({ withholdCheck: { outcome: "regeneration_failed" } });
  });

  it("delivers a held answer under the citation-hold-off rules it would have streamed under", async () => {
    // With the citation hold off, an answer that cites nothing streams and is never replaced by a
    // decline; holding it for the check must not change that.
    const holdOff = (): PreparedSession => {
      const base = session();
      return { ...base, retrieval: { ...base.retrieval, responseSettings: { ...base.retrieval.responseSettings, citationHoldEnabled: false } } };
    };
    const uncited = envelope("The Pro plan includes priority support.", WITHHOLD_PLAN, { claims: [] });

    const { composer } = buildComposer([uncited], [verdict(true)]);
    const { chunks, result } = await stream(composer.streamAnswer(holdOff(), "How much is the Pro plan?", "en", undefined));

    expect(chunks).toEqual([]);
    expect(result.finalPresentation.answer).toContain("priority support");
    expect(result.finalPresentation.answer).not.toContain("FOCUSED DECLINE");

    // With the hold on, the same answer never earned a citation, and is replaced as on main.
    const held = buildComposer([uncited], [verdict(true)]);
    const onHold = await stream(held.composer.streamAnswer(session(), "How much is the Pro plan?", "en", undefined));
    expect(onHold.result.finalPresentation.answer).toContain("FOCUSED DECLINE");
  });

  it("ships the answer as written when the check's verdict is malformed", async () => {
    const { composer, calls } = buildComposer([envelope(LEAK, WITHHOLD_PLAN)], [JSON.stringify({ verdicts: [] })]);

    const presented = await composer.composeAnswer(session(), "How much is the Pro plan?", "en", undefined);

    expect(calls).toHaveLength(2);
    expect(presented.answer).toContain("49 per month");
    expect(presented.metadata).toMatchObject({ withholdCheck: { outcome: "check_failed" } });
  });

  it("holds a withholding answer back from the stream and delivers the checked answer whole", async () => {
    const { composer, calls } = buildComposer(
      [envelope(LEAK, WITHHOLD_PLAN), envelope(KEPT, WITHHOLD_PLAN)],
      [verdict(false), verdict(true)],
    );

    const { chunks, result } = await stream(composer.streamAnswer(session(), "How much is the Pro plan?", "en", undefined));

    expect(chunks).toEqual([]);
    expect(calls.map(isCheck)).toEqual([false, true, false, true]);
    expect(result.hasStreamedAnswer).toBe(false);
    expect(result.deliveryMode).toBe("committed");
    expect(result.finalPresentation.answer).toContain("pricing page lists its current price");
    expect(result.finalPresentation.answer).not.toContain("49");
    expect(result.finalPresentation.metadata).toMatchObject({ withholdCheck: { outcome: "regenerated_kept" } });
  });

  it("checks an answer read from the visitor's page the same way, streamed or not", async () => {
    /** A turn with no indexed Results, answered from the page the visitor is on. */
    class PageSupport extends ChatAnswerSupport {
      override buildPromptWithContext(prompt: string): string {
        return `${prompt}

Page: The Pro plan costs 49 per month.`;
      }
    }
    const pageSession = (): PreparedSession => ({
      ...session(),
      retrieval: { ...session().retrieval, contexts: [] },
    });

    const composed = buildComposer(
      [envelope(LEAK, WITHHOLD_PLAN), envelope(KEPT, WITHHOLD_PLAN)],
      [verdict(false), verdict(true)],
      new PageSupport(),
    );
    const presented = await composed.composer.composeAnswer(pageSession(), "How much is the Pro plan?", "en", undefined);

    expect(composed.calls.map(isCheck)).toEqual([false, true, false, true]);
    expect(presented.answer).not.toContain("49");
    expect(presented.metadata).toMatchObject({ withholdCheck: { outcome: "regenerated_kept" } });

    const streamed = buildComposer([envelope(LEAK, WITHHOLD_PLAN)], [verdict(true)], new PageSupport());
    const { chunks, result } = await stream(streamed.composer.streamAnswer(pageSession(), "How much is the Pro plan?", "en", undefined));

    expect(chunks).toEqual([]);
    expect(result.hasStreamedAnswer).toBe(false);
    expect(result.finalPresentation.metadata).toMatchObject({ withholdCheck: { outcome: "kept" } });
  });
});
