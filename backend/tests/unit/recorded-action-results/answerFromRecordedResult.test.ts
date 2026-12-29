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

/** The envelope as the model streams it: the verdict first, then the answer. */
const envelope = (coverage: string, outcome: string, answer: string): string => JSON.stringify({
  v: 2,
  coverage,
  requestFocus: "the room request's reference number",
  outcome,
  answer,
  claims: [],
  suggestions: [],
  grounding: "degraded",
});

/** An `answer` commitment that cites no Result, as a recorded value has no number to cite. */
const uncitedAnswer = (answer: string): string => envelope("answered_sufficient_evidence", "answer", answer);

const session = (input: { contexts: number; visitorContext?: string }): PreparedSession => ({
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
    responseSettings: { suggestedQuestionsEnabled: false, suggestedQuestionsCount: 0 },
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
  const composer = new RetrievalAnswerComposer(
    new ChatAnswerSupport(),
    gateway,
    new ChatAnswerPresenter(new AssistantSuggestionExpansionService(), undefined, { supportsGroundedAnswer: () => true }),
    { composeNoContext: declines },
    null,
    undefined,
    undefined,
    input.recorded ? { forTurn: async () => input.recorded! } : undefined,
  );
  const sink = {
    report: async ({ assessment }: { assessment: AnswerCoverageAssessment }) => {
      reported.push(assessment);
      return { decision: "proceed" as const };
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
    presented = step.value.finalPresentation;
  }
  return { presented, streamedText, sent, reported, declines };
};

describe.each(["whole", "streamed"] as const)("a %s answer about an earlier action's result (#2045)", (transport) => {
  it("ships the recorded value the visitor asks for again, though no Result can be cited for it", async () => {
    const turn = await compose({
      transport, session: session({ contexts: 3 }), recorded: [ROOM_REFERENCE], raw: uncitedAnswer("Your reference number is VLM-4821."),
    });

    expect(turn.presented.answer).toBe("Your reference number is VLM-4821.");
    expect(turn.presented.answerOutcome).toBe("grounded_success");
    expect(turn.declines).not.toHaveBeenCalled();
    expect(turn.reported).toEqual([expect.objectContaining({ coverage: "answered" })]);
  });

  it("shows the model the results as a block of their own among the evidence, never in the instructions", async () => {
    const turn = await compose({
      transport, session: session({ contexts: 3 }), recorded: [ROOM_REFERENCE], raw: uncitedAnswer("Your reference number is VLM-4821."),
    });

    const [request] = turn.sent;
    expect(request.prompt).toContain("Recorded action results");
    expect(request.prompt).toContain('- {"skill":"request_room","output":"reference","value":"VLM-4821"}');
    expect(request.prompt.indexOf("Results: the course page")).toBeLessThan(request.prompt.indexOf("Recorded action results"));
    expect(request.systemPrompt).not.toContain("VLM-4821");
  });

  it("still declines a value only the agent's own earlier reply holds", async () => {
    const turn = await compose({
      transport, session: session({ contexts: 3 }), recorded: [], raw: uncitedAnswer("Your reference number is VLM-4821."),
    });

    expect(turn.presented.answer).toBe(DECLINE);
    expect(turn.sent[0].prompt).not.toContain("Recorded action results");
  });

  it("still declines an uncited draft that states none of the recorded results", async () => {
    const turn = await compose({
      transport, session: session({ contexts: 3 }), recorded: [ROOM_REFERENCE], raw: uncitedAnswer("The centre has a heated pool."),
    });

    expect(turn.presented.answer).toBe(DECLINE);
    expect(turn.streamedText).toBe("");
  });

  it("lets the model judge a turn that retrieved nothing, instead of calling it unanswered", async () => {
    const turn = await compose({
      transport, session: session({ contexts: 0 }), recorded: [ROOM_REFERENCE], raw: uncitedAnswer("Your reference number is VLM-4821."),
    });

    expect(turn.presented.answer).toBe("Your reference number is VLM-4821.");
    expect(turn.reported).toEqual([expect.objectContaining({ coverage: "answered" })]);
  });

  it("declines an uncited draft about something else when nothing was retrieved", async () => {
    const turn = await compose({
      transport, session: session({ contexts: 0 }), recorded: [ROOM_REFERENCE], raw: uncitedAnswer("The centre has a heated pool."),
    });

    expect(turn.presented.answer).toBe(DECLINE);
    expect(turn.declines).toHaveBeenCalledTimes(1);
  });

  it("keeps answering from the visitor's own context when nothing was retrieved", async () => {
    const turn = await compose({
      transport,
      session: session({ contexts: 0, visitorContext: "Friends of the Centre" }),
      recorded: [ROOM_REFERENCE],
      raw: uncitedAnswer("You are a member of Friends of the Centre."),
    });

    expect(turn.presented.answer).toBe("You are a member of Friends of the Centre.");
  });

  it("keeps a decline the model committed to", async () => {
    const turn = await compose({
      transport, session: session({ contexts: 3 }), recorded: [ROOM_REFERENCE], raw: envelope("unanswered_insufficient_evidence", "no_support", "I can't confirm that from here."),
    });

    expect(turn.presented.answerOutcome).toBe("no_context_refusal");
  });
});
