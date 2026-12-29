import { describe, expect, it, vi } from "vitest";

import type { AnswerCoverageAssessment } from "../../../src/modules/chat/contracts/answerCoverage.js";
import type { ChatGateway, ChatGatewayInput } from "../../../src/modules/chat/contracts/chatGateway.js";
import { AssistantSuggestionExpansionService } from "../../../src/modules/chat/services/assistantSuggestionExpansionService.js";
import { ChatAnswerPresenter, type ChatPresentedAnswer } from "../../../src/modules/chat/services/chatAnswerPresenter.js";
import { ChatAnswerSupport } from "../../../src/modules/chat/services/chatAnswerSupport.js";
import type { PreparedSession } from "../../../src/modules/chat/services/chatSessionPreparer.js";
import { RetrievalAnswerComposer } from "../../../src/modules/chat/services/retrievalTurnSkill.js";
import type { RecordedActionResult } from "../../../src/shared/domain/recordedActionResult.js";

const ROOM_REFERENCE: RecordedActionResult = { skillName: "request_room", output: "reference", value: "VLM-4821" };
const DECLINE = "I can't find that. I can help with our courses.";

interface ModelReply {
  answer: string;
  /** The Results each inline assertion cites, in body order. */
  claims?: unknown[];
  coverage?: string;
  outcome?: string;
  suggestions?: unknown[];
}

/** The envelope as the model streams it: the verdict first, then the answer. */
const envelope = ({ answer, claims = [], coverage = "answered_sufficient_evidence", outcome = "answer", suggestions = [] }: ModelReply): string =>
  JSON.stringify({
    coverage, requestFocus: "the room request's reference number", outcome, answer, v: 2, claims, suggestions, grounding: "degraded",
  });

const UNCITED_POOL = envelope({ answer: "The centre has a heated pool." });

const session = (input: { contexts: number; visitorContext?: string; citationHoldEnabled?: boolean; suggestedQuestions?: boolean }): PreparedSession => ({
  agent: { workspaceId: "workspace-1", chatModelOverride: null },
  conversation: { id: "conversation-1", workspaceId: "workspace-1" },
  history: [
    { role: "user", content: "A single room for the January course, please" },
    { role: "assistant", content: "Sent to our reception. Your reference is VLM-4821." },
  ],
  userMessage: { id: "message-3", content: "what was my reference number again?" },
  turnRoute: "retrieval",
  pageContext: null,
  resolvedContext: {
    fragments: [],
    renderFragments: input.visitorContext
      ? [{ kind: "variable", name: "membership", description: "the visitor's membership", value: input.visitorContext, trust: "unverified" }]
      : [],
    staged: [],
    snapshot: {},
  },
  directiveSteering: { rules: [], matches: [], omissions: [] },
  retrieval: {
    systemPrompt: "system",
    prompt: "Results: the course page",
    responseIdentity: null,
    responseSettings: {
      suggestedQuestionsEnabled: input.suggestedQuestions ?? false,
      suggestedQuestionsCount: input.suggestedQuestions ? 2 : 0,
      ...(input.citationHoldEnabled === undefined ? {} : { citationHoldEnabled: input.citationHoldEnabled }),
    },
    diagnostics: {},
    contexts: Array.from({ length: input.contexts }, (_, index) => ({
      documentId: `doc-${index}`, chunkId: `chunk-${index}`, title: `Course ${index}`, content: `Course page ${index}`,
    })),
  },
}) as unknown as PreparedSession;

const compose = async (input: {
  transport: "whole" | "streamed";
  raw: string;
  session: PreparedSession;
  recorded?: RecordedActionResult[];
  /** Whether a routine that starts on an unanswered question takes the turn. */
  routineOnUnanswered?: boolean;
}) => {
  const sent: ChatGatewayInput[] = [];
  const reported: AnswerCoverageAssessment[] = [];
  const declines = vi.fn(async () => ({ text: DECLINE, declineReason: "content_gap" as const }));
  const gateway: ChatGateway = {
    async answer(request) {
      sent.push(request);
      return input.raw;
    },
    async *streamAnswer(request) {
      sent.push(request);
      for (let offset = 0; offset < input.raw.length; offset += 9) yield input.raw.slice(offset, offset + 9);
    },
  };
  const presenter = new ChatAnswerPresenter(new AssistantSuggestionExpansionService(), undefined, { supportsGroundedAnswer: () => true });
  const composer = new RetrievalAnswerComposer(
    new ChatAnswerSupport(),
    gateway,
    presenter,
    { composeNoContext: declines },
    null,
    undefined,
    undefined,
    input.recorded ? { forTurn: async () => input.recorded! } : undefined,
  );
  const sink = {
    report: async ({ assessment }: { assessment: AnswerCoverageAssessment }) => {
      reported.push(assessment);
      const takesTurn = input.routineOnUnanswered === true && assessment.availability === "assessed" && assessment.coverage === "unanswered";
      return { decision: takesTurn ? "yield_turn" as const : "proceed" as const };
    },
  };
  const query = "what was my reference number again?";
  let presented: ChatPresentedAnswer;
  let streamedText = "";
  if (input.transport === "whole") {
    presented = await composer.composeAnswer(input.session, query, null, undefined, sink);
  } else {
    const stream = composer.streamAnswer(input.session, query, null, undefined, undefined, sink);
    let step = await stream.next();
    while (!step.done) {
      streamedText += step.value;
      step = await stream.next();
    }
    const { finalPresentation, suggestions } = step.value;
    presented = suggestions.mode === "assistant"
      ? presenter.applyAssistantSuggestions(input.session, finalPresentation, suggestions.planned)
      : finalPresentation;
  }
  return { presented, streamedText, sent, reported, declines };
};

describe.each(["whole", "streamed"] as const)("a %s answer about an earlier action's result (#2045)", (transport) => {
  it("ships the recorded value, cited by the number that follows the documents, without a source card for it", async () => {
    const turn = await compose({
      transport,
      session: session({ contexts: 3 }),
      recorded: [ROOM_REFERENCE],
      raw: envelope({ answer: "Your reference number is VLM-4821[[4]].", claims: [[4]] }),
    });

    expect(turn.presented.answer).toBe("Your reference number is VLM-4821.");
    expect(turn.presented).toMatchObject({ answerOutcome: "grounded_success", grounding: "grounded" });
    expect(turn.presented.citations ?? []).toEqual([]);
    expect(turn.declines).not.toHaveBeenCalled();
    expect(turn.reported).toEqual([expect.objectContaining({ coverage: "answered" })]);
  });

  it("shows the model the results numbered on from the documents, among the evidence and never in the instructions", async () => {
    const second = { skillName: "open_ticket", output: "ticket.id", value: "TCK-9001" };
    const turn = await compose({
      transport,
      session: session({ contexts: 3 }),
      recorded: [ROOM_REFERENCE, second],
      raw: envelope({ answer: "Your ticket is TCK-9001[[5]].", claims: [[5]] }),
    });

    const [request] = turn.sent;
    expect(request.prompt).toContain('Result 4 (recorded action result): {"skill":"request_room","output":"reference","value":"VLM-4821"}');
    expect(request.prompt).toContain('Result 5 (recorded action result): {"skill":"open_ticket","output":"ticket.id","value":"TCK-9001"}');
    expect(request.prompt.indexOf("Results: the course page")).toBeLessThan(request.prompt.indexOf("Result 4"));
    expect(request.systemPrompt).not.toContain("VLM-4821");
    expect(turn.presented.answer).toBe("Your ticket is TCK-9001.");
  });

  it("declines a draft that cites nothing, even when it states a recorded value", async () => {
    const turn = await compose({
      transport, session: session({ contexts: 3 }), recorded: [ROOM_REFERENCE], raw: envelope({ answer: "Your reference number is VLM-4821." }),
    });

    expect(turn.presented.answer).toBe(DECLINE);
    expect(turn.streamedText).toBe("");
  });

  it("declines a value only the agent's own earlier reply holds, whatever number the draft cites", async () => {
    const turn = await compose({
      transport,
      session: session({ contexts: 3 }),
      recorded: [],
      raw: envelope({ answer: "Your reference number is VLM-4821[[4]].", claims: [[4]] }),
    });

    expect(turn.presented.answer).toBe(DECLINE);
    expect(turn.sent[0].prompt).not.toContain("recorded action result");
  });

  it("keeps a decline the model committed to", async () => {
    const turn = await compose({
      transport,
      session: session({ contexts: 3 }),
      recorded: [ROOM_REFERENCE],
      raw: envelope({ answer: "I can't confirm that from here.", coverage: "unanswered_insufficient_evidence", outcome: "no_support" }),
    });

    expect(turn.presented.answerOutcome).toBe("no_context_refusal");
  });

  describe("when a recorded result is all there is to answer from", () => {
    const recordedOnly = (raw: string, over: { citationHoldEnabled?: boolean; recorded?: RecordedActionResult[]; routineOnUnanswered?: boolean } = {}) =>
      compose({
        transport,
        session: session({ contexts: 0, citationHoldEnabled: over.citationHoldEnabled }),
        recorded: over.recorded ?? [ROOM_REFERENCE],
        routineOnUnanswered: over.routineOnUnanswered,
        raw,
      });
    const UNANSWERED = expect.objectContaining({ coverage: "unanswered", reason: "insufficient_evidence", producer: "deterministic" });

    it("lets the model judge the turn, and ships its cited answer whole once it is finished", async () => {
      const turn = await recordedOnly(envelope({ answer: "Your reference number is VLM-4821[[1]].", claims: [[1]] }));

      expect(turn.sent[0].prompt).toContain("Result 1 (recorded action result)");
      expect(turn.presented).toMatchObject({ answer: "Your reference number is VLM-4821.", grounding: "grounded" });
      expect(turn.streamedText).toBe("");
      expect(turn.reported).toEqual([expect.objectContaining({ coverage: "answered" })]);
    });

    it.each([true, false])("declines an uncited draft before any of it is shown, with the citation hold set to %s", async (citationHoldEnabled) => {
      const turn = await recordedOnly(UNCITED_POOL, { citationHoldEnabled });

      expect(turn.presented.answer).toBe(DECLINE);
      expect(turn.streamedText).toBe("");
      expect(turn.declines).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["plain text", "The centre has a heated pool."],
      ["plain text that cites the result", "Your reference number is VLM-4821[[1]]."],
      ["an envelope cut off after its citation", envelope({ answer: "Your reference is VLM-4821[[1]]. The pool is heated.", claims: [[1]] }).slice(0, -90)],
      ["an envelope of another shape", JSON.stringify({ answer: "Your reference is VLM-4821[[1]].", claims: "1" })],
      ["an envelope with an unknown outcome", envelope({ answer: "Your reference is VLM-4821[[1]].", claims: [[1]], outcome: "maybe" })],
      ["an answer without text", envelope({ answer: "" })],
      ["a claim cited to a result that does not say it", envelope({ answer: "We have a heated pool[[1]].", claims: [[1]] })],
      ["a recorded value without a citation", envelope({ answer: "Your reference is VLM-4821." })],
      ["a decline the model wrote itself", envelope({ answer: "The pool is closed on Mondays.", coverage: "unanswered_no_evidence", outcome: "no_support" })],
    ])("declines %s, as a turn with nothing recorded does", async (_label, raw) => {
      const turn = await recordedOnly(raw);

      expect(turn.presented.answer).toBe(DECLINE);
      expect(turn.presented.answerOutcome).toBe("no_context_refusal");
      expect(turn.streamedText).toBe("");
      expect(turn.declines).toHaveBeenCalledTimes(1);
      expect(turn.reported).toEqual([UNANSWERED]);
    });

    it("reads the value of the result an answer cites, not of another one", async () => {
      const recorded = [ROOM_REFERENCE, { skillName: "open_ticket", output: "id", value: "TCK-9001" }];

      expect((await recordedOnly(envelope({ answer: "Your ticket is TCK-9001[[1]].", claims: [[1]] }), { recorded })).presented.answer).toBe(DECLINE);
      expect((await recordedOnly(envelope({ answer: "Your ticket is TCK-9001[[2]].", claims: [[2]] }), { recorded })).presented.answer).toBe("Your ticket is TCK-9001.");
    });

    it.each([
      ["the model calls answered", UNCITED_POOL],
      ["that came back malformed", "The centre has a heated pool."],
    ])("gives the turn to a routine that starts on an unanswered question, for a draft %s, with no decline written", async (_label, raw) => {
      const turn = await recordedOnly(raw, { routineOnUnanswered: true });

      expect(turn.reported).toEqual([UNANSWERED]);
      expect(turn.presented).toMatchObject({ yielded: true, answer: "" });
      expect(turn.declines).not.toHaveBeenCalled();
      expect(turn.streamedText).toBe("");
    });

    it("keeps the turn from that routine when the recorded result answers it", async () => {
      const turn = await recordedOnly(envelope({ answer: "Your reference is VLM-4821[[1]].", claims: [[1]] }), { routineOnUnanswered: true });

      expect(turn.presented.answer).toBe("Your reference is VLM-4821.");
    });
  });

  it("asks no more of a citation than that it is there when documents were found", async () => {
    const turn = await compose({
      transport, session: session({ contexts: 3 }), recorded: [ROOM_REFERENCE], raw: envelope({ answer: "Your room request is with reception[[4]].", claims: [[4]] }),
    });

    expect(turn.presented.answer).toBe("Your room request is with reception.");
    expect(turn.reported).toEqual([expect.objectContaining({ coverage: "answered" })]);
  });

  it("answers from the visitor's own context as a turn with nothing recorded does: uncited, live and at any length", async () => {
    const answer = `You are a member of Friends of the Centre. ${"It covers one more course. ".repeat(200)}`.trim();
    expect(answer.length).toBeGreaterThan(4_096);
    const turn = await compose({
      transport,
      session: session({ contexts: 0, visitorContext: "Friends of the Centre" }),
      recorded: [ROOM_REFERENCE],
      raw: envelope({ answer }),
    });

    expect(turn.presented.answer).toBe(answer);
    expect(turn.declines).not.toHaveBeenCalled();
    if (transport === "streamed") expect(turn.streamedText).toBe(answer);
  });

  describe("keeps a recorded result's number out of what the visitor gets", () => {
    const TWO_CLAIMS = "Your reference is VLM-4821[[3]]. The course runs in January[[1]].";

    it("never joins its claim to the next document's citation", async () => {
      const turn = await compose({
        transport, session: session({ contexts: 2 }), recorded: [ROOM_REFERENCE], raw: envelope({ answer: TWO_CLAIMS, claims: [[3], [1]] }),
      });

      expect(turn.presented.answer).toBe("Your reference is VLM-4821. The course runs in January.");
      expect(turn.presented.citations?.map((citation) => citation.documentId)).toEqual(["doc-0"]);
      const cited = turn.presented.answerSegments?.filter((segment) => segment.citationIndices?.length).map((segment) => segment.text).join("");
      expect(cited).toContain("The course runs in January");
      expect(cited).not.toContain("VLM-4821");
      if (transport === "streamed") expect(turn.streamedText).toBe(turn.presented.answer);
    });

    it("cites only the document when a claim rests on both", async () => {
      const turn = await compose({
        transport,
        session: session({ contexts: 2 }),
        recorded: [ROOM_REFERENCE],
        raw: envelope({ answer: "Your room VLM-4821 is on the garden side[[3]][[2]].", claims: [[3, 2]] }),
      });

      expect(turn.presented.citations?.map((citation) => citation.documentId)).toEqual(["doc-1"]);
      expect(turn.presented.answerSegments?.[0]).toEqual({ text: "Your room VLM-4821 is on the garden side", citationIndices: [0] });
    });

    it("drops a suggested question drawn from it", async () => {
      const turn = await compose({
        transport,
        session: session({ contexts: 2, suggestedQuestions: true }),
        recorded: [ROOM_REFERENCE],
        raw: envelope({
          answer: TWO_CLAIMS,
          claims: [[3], [1]],
          suggestions: [
            { text: "Can I change my room request?", kind: "deeper", contextIndex: 3 },
            { text: "Where do the lessons take place?", kind: "deeper", contextIndex: 2 },
          ],
        }),
      });

      expect(turn.presented.suggestions?.map((suggestion) => suggestion.text)).toEqual(["Where do the lessons take place?"]);
    });

    it("leaves no trace of it in a reply cut off inside its anchor", async () => {
      const whole = envelope({ answer: TWO_CLAIMS, claims: [[3], [1]] });
      const turn = await compose({
        transport: "streamed",
        session: session({ contexts: 2 }),
        recorded: [ROOM_REFERENCE],
        raw: whole.replace(TWO_CLAIMS, "The course runs in January[[1]]. Your reference is VLM-4821[[3").split('","v":2')[0],
      });

      expect(turn.streamedText).toBe("The course runs in January. Your reference is VLM-4821");
      expect(turn.presented.answer).toBe(turn.streamedText);
    });
  });
});
