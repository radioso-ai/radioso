import { describe, expect, it, vi } from "vitest";

import type {
  ConversationModelGateway,
  ConversationModelRequest,
  RenderableTurn,
  RoutineGroundedAnswerRenderer,
  RoutineStep,
  RoutineStepLookup,
  RoutineStepLookupInput,
  RoutineStepLookupResult,
  RoutineStepReplyInput,
  StagedContext,
  TurnContext,
} from "@radioso/conversation-contract";
import { RoutineStepRenderer } from "../src/index.js";

const turn: TurnContext = {
  agent: { id: "a", name: "Assistant" },
  sessionId: "s1",
  inputEvent: { id: "i1", kind: "message", content: "Is there room at the winter retreat, and how do I book?" },
  history: [],
  stagedContext: [],
  steering: [],
};
const dates: RoutineStep = { id: "dates", kind: "chat", action: "Give the edition's dates from the sources and ask which the visitor wants." };
const stepSteering = [{ action: dates.action!, source: "routine" as const, lifespan: "response" as const }];
const input: RoutineStepReplyInput = { step: dates, steering: stepSteering, turn };

const envelope = (lookupFor: string, lookupQuery: string, message: string): string =>
  JSON.stringify({ lookupFor, lookupQuery, message });
/** `text` as a stream of `size`-character deltas. */
const chunked = (text: string, size = 4): string[] =>
  Array.from({ length: Math.ceil(text.length / size) }, (_, index) => text.slice(index * size, (index + 1) * size));

const SENTINEL = "Plain reply.";

/** A gateway whose structured completion is `structured` and whose free-text completion is `plain`. */
const gatewayFor = (structured: string, plain = SENTINEL) => {
  const requests: ConversationModelRequest[] = [];
  const consumed = { deltas: 0 };
  const textFor = (request: ConversationModelRequest): string => {
    requests.push(request);
    return request.responseSchema ? structured : plain;
  };
  const gateway: ConversationModelGateway = {
    complete: vi.fn(async (request: ConversationModelRequest) => ({ text: textFor(request) })),
    stream: vi.fn(async function* (request: ConversationModelRequest) {
      for (const delta of chunked(textFor(request))) {
        consumed.deltas += 1;
        yield delta;
      }
    }),
  };
  return { gateway, requests, consumed };
};

const found: RenderableTurn = { answer: "The retreat runs from 29 December to 2 January.", citations: [{ title: "Retreats" }] };
const excerpts: StagedContext = {
  kind: "skill_result",
  source: "retrieval.context",
  data: { contexts: [{ title: "Retreats", content: "The winter retreat runs from 29 December to 2 January." }] },
};
const foundReply: RoutineStepLookupResult = {
  excerpts,
  reply: {
    render: async () => found,
    async *stream() {
      yield "The retreat runs ";
      yield "from 29 December to 2 January.";
      return found;
    },
  },
};
/** Something was found, and the grounded reply says it does not settle what was asked. */
const unsettledReply: RoutineStepLookupResult = {
  excerpts,
  reply: {
    render: async () => null,
    // eslint-disable-next-line require-yield -- the reply ends before any of its text
    async *stream() {
      return null;
    },
  },
};

const hostWith = (result: RoutineStepLookupResult | null = foundReply) => {
  const lookups: Array<{ input: RoutineStepLookupInput; lookup: RoutineStepLookup }> = [];
  const host: RoutineGroundedAnswerRenderer = {
    render: async () => null,
    prepare: () => null,
    lookUp: async (lookupInput, lookup) => {
      lookups.push({ input: lookupInput, lookup });
      return result;
    },
  };
  return { host, lookups };
};

const drain = async (stream: AsyncGenerator<string, RenderableTurn>) => {
  const deltas: string[] = [];
  let next = await stream.next();
  while (!next.done) {
    deltas.push(next.value);
    next = await stream.next();
  }
  return { text: deltas.join(""), turn: next.value };
};

/** Runs one reply whole and streamed, so each branch is held to both. */
const modes = [
  {
    name: "whole",
    reply: async (renderer: RoutineStepRenderer, replyInput: RoutineStepReplyInput) => {
      const rendered = await renderer.prepare(replyInput).render();
      return { turn: rendered, text: rendered.answer };
    },
  },
  {
    name: "streamed",
    reply: async (renderer: RoutineStepRenderer, replyInput: RoutineStepReplyInput) =>
      drain(renderer.prepare(replyInput).stream!()),
  },
];

describe("RoutineStepRenderer fact lookup", () => {
  it("sends the same request as before when the host offers no lookup", async () => {
    const { gateway, requests } = gatewayFor("unused", "Which dates?");

    await new RoutineStepRenderer(gateway, { groundedAnswerRenderer: { render: async () => null, prepare: () => null } })
      .render(input);

    expect(requests).toHaveLength(1);
    expect(requests[0]).not.toHaveProperty("responseSchema");
    expect(requests[0]?.writesVisitorText).toBe(true);
  });

  for (const { name, reply } of modes) {
    describe(name, () => {
      it("shows the message of a reply that needs no fact, with one model call and no lookup", async () => {
        const { gateway, requests } = gatewayFor(envelope("none", "", "  Which email can we use?  \n"));
        const { host, lookups } = hostWith();

        const result = await reply(new RoutineStepRenderer(gateway, { groundedAnswerRenderer: host }), input);

        expect(result.text).toBe("Which email can we use?");
        expect(result.turn.answer).toBe("Which email can we use?");
        expect(lookups).toEqual([]);
        expect(requests).toHaveLength(1);
        expect(requests[0]?.responseSchema?.visitorTextField).toBe("message");
        expect(requests[0]?.writesVisitorText).toBeUndefined();
      });

      for (const askedBy of ["step", "visitor"] as const) {
        it(`looks up the fact the ${askedBy} needs and replies from what the host found`, async () => {
          const { gateway, requests } = gatewayFor(envelope(askedBy, "winter retreat dates", ""));
          const { host, lookups } = hostWith();

          const result = await reply(new RoutineStepRenderer(gateway, { groundedAnswerRenderer: host }), input);

          expect(lookups.map(({ lookup }) => lookup)).toEqual([{ askedBy, query: "winter retreat dates" }]);
          expect(result.text).toBe(found.answer);
          expect(result.turn).toEqual(found);
          expect(requests).toHaveLength(1);
        });
      }

      it("replies as the step alone would when nothing was searched", async () => {
        const { gateway, requests } = gatewayFor(envelope("visitor", "winter retreat dates", ""));
        const { host, lookups } = hostWith(null);

        const result = await reply(new RoutineStepRenderer(gateway, { groundedAnswerRenderer: host }), input);

        expect(lookups).toHaveLength(1);
        expect(result.text).toBe(SENTINEL);
        expect(requests.map((request) => Boolean(request.responseSchema))).toEqual([true, false]);
        expect(requests[1]?.writesVisitorText).toBe(true);
        expect(requests[1]?.systemPrompt).not.toContain("were just searched");
      });

      for (const [askedBy, asked] of [["visitor", "what the user's latest message asks"], ["step", "the fact the step instruction(s) ask you to give"]]) {
        it(`tells the step's own reply that a search for the ${askedBy} found nothing`, async () => {
          const { gateway, requests } = gatewayFor(envelope(askedBy!, "winter retreat dates", ""));
          const { host } = hostWith({});

          const result = await reply(new RoutineStepRenderer(gateway, { groundedAnswerRenderer: host }), input);

          expect(result.text).toBe(SENTINEL);
          expect(requests[1]?.systemPrompt).toContain(`were just searched for ${asked}, and they do not settle it`);
          expect(JSON.stringify(requests[1]?.messages)).not.toContain("winter retreat runs");
        });
      }

      it("gives the step's own reply what was found when it does not settle what was asked", async () => {
        const { gateway, requests } = gatewayFor(envelope("visitor", "room at the winter retreat", ""));
        const { host } = hostWith(unsettledReply);

        const result = await reply(new RoutineStepRenderer(gateway, { groundedAnswerRenderer: host }), input);

        expect(result.text).toBe(SENTINEL);
        expect(result.turn.citations).toBeUndefined();
        expect(requests[1]?.systemPrompt).toContain("were just searched for what the user's latest message asks");
        expect(JSON.stringify(requests[1]?.messages)).toContain("The winter retreat runs from 29 December to 2 January.");
      });

      it("tells the looked-up answer that the step is being asked again", async () => {
        const { gateway } = gatewayFor(envelope("visitor", "parking", ""));
        const { host, lookups } = hostWith();

        await reply(new RoutineStepRenderer(gateway, { groundedAnswerRenderer: host }), {
          ...input,
          reask: { missingSlots: [{ key: "edition", description: "The edition." }] } as RoutineStepReplyInput["reask"],
        });

        expect(lookups[0]?.input.steering.map((rule) => rule.description)).toContain("routine re-ask");
      });

      for (const [label, structured] of [
        ["free text", "I do not have that here."],
        ["an unknown lookup value", envelope("maybe", "dates", "Hello")],
        ["a lookup with no query", envelope("step", "  ", "")],
        ["a message ahead of the head", '{"message":"Hello","lookupFor":"none","lookupQuery":""}'],
        ["a truncated head", '{"lookupFor":"st'],
        ["a blank message", envelope("none", "", "   ")],
      ] as const) {
        it(`falls back to the plain step reply on ${label}`, async () => {
          const { gateway } = gatewayFor(structured);
          const { host, lookups } = hostWith();

          const result = await reply(new RoutineStepRenderer(gateway, { groundedAnswerRenderer: host }), input);

          expect(result.text).toBe(SENTINEL);
          expect(result.turn.answer).toBe(SENTINEL);
          expect(lookups).toEqual([]);
        });
      }

      for (const [label, askedBy, query, sensitive, withheld] of [
        ["repeats a held value in other punctuation", "visitor", "parking for Plate ZX-481 93", { values: ["zx48193"] }, true],
        ["repeats part of a held value", "visitor", "retreats for type 2 diabetes", { values: ["type 2 diabetes, on insulin"] }, true],
        ["only shares a short word with a held value", "visitor", "November retreat dates 2026", { values: ["No", "2"] }, false],
        ["is the visitor's, beside a value just stated", "visitor", "is the retreat suitable for diabetics", { values: ["type 2 diabetes"], stated: "kept" }, true],
        ["is the step's, beside a value just stated", "step", "winter retreat dates", { values: ["type 2 diabetes"], stated: "kept" }, false],
        ["follows a value the run refused", "step", "winter retreat dates", { values: [], stated: "refused" }, true],
      ] as Array<[string, "step" | "visitor", string, { values: string[]; stated?: "kept" | "refused" }, boolean]>) {
        it(`${withheld ? "withholds" : "searches"} a query that ${label}`, async () => {
          const { gateway } = gatewayFor(envelope(askedBy, query, ""));
          const { host, lookups } = hostWith();

          await reply(new RoutineStepRenderer(gateway, { groundedAnswerRenderer: host }), {
            ...input,
            sensitive: { slotKeys: ["private"], ...sensitive },
          });

          expect(lookups.map(({ lookup }) => lookup)).toEqual([withheld ? { askedBy, withheld: true } : { askedBy, query }]);
        });
      }

      for (const [label, changed] of [
        ["an ending", { step: { id: "done", kind: "terminal", action: "Say goodbye." } }],
        ["an approval step", { step: { id: "review", kind: "await", action: "Waiting for review." } }],
        ["a consent step", { step: { id: "consent", kind: "consent", action: "Ask for consent." } }],
        ["a step that presents a tool's results", { step: { ...dates, present: { from: "search" } } }],
        [
          "a turn that already staged a retrieval",
          { turn: { ...turn, stagedContext: [{ kind: "skill_result", source: "retrieval.context", data: { contexts: [] } }] } },
        ],
        [
          "a turn a coverage gap started",
          { turn: { ...turn, metadata: { answerCoverage: { availability: "assessed", coverage: "unanswered" } } } },
        ],
      ] as Array<[string, Partial<RoutineStepReplyInput>]>) {
        it(`offers no lookup to ${label}`, async () => {
          const { gateway, requests } = gatewayFor(envelope("step", "dates", ""));
          const { host, lookups } = hostWith();

          await reply(new RoutineStepRenderer(gateway, { groundedAnswerRenderer: host }), { ...input, ...changed });

          expect(requests.every((request) => !request.responseSchema)).toBe(true);
          expect(lookups).toEqual([]);
        });
      }
    });
  }

  it("stops reading the generation once the reply asks for a lookup", async () => {
    const structured = envelope("step", "dates", "x".repeat(400));
    const { gateway, consumed } = gatewayFor(structured);
    const { host } = hostWith();

    await drain(new RoutineStepRenderer(gateway, { groundedAnswerRenderer: host }).prepare(input).stream!());

    expect(consumed.deltas).toBeLessThan(20);
  });

  it("streams a reply that needs no fact as the model writes it", async () => {
    const { gateway } = gatewayFor(envelope("none", "", 'Say "yes" or\nname a date, please.'));
    const { host } = hostWith();

    const deltas: string[] = [];
    const stream = new RoutineStepRenderer(gateway, { groundedAnswerRenderer: host }).prepare(input).stream!();
    for (let next = await stream.next(); !next.done; next = await stream.next()) {
      deltas.push(next.value);
    }

    expect(deltas.length).toBeGreaterThan(1);
    expect(deltas.join("")).toBe('Say "yes" or\nname a date, please.');
  });

  it("answers with a whole grounded reply when the host cannot stream it", async () => {
    const { gateway } = gatewayFor(envelope("step", "dates", ""));
    const { host } = hostWith({ reply: { render: async () => found } });

    const result = await drain(new RoutineStepRenderer(gateway, { groundedAnswerRenderer: host }).prepare(input).stream!());

    expect(result).toEqual({ text: found.answer, turn: found });
  });

  it("lets a rejected lookup fail the reply, which the host uses for cancellation", async () => {
    const { gateway } = gatewayFor(envelope("step", "dates", ""));
    const host: RoutineGroundedAnswerRenderer = {
      render: async () => null,
      prepare: () => null,
      lookUp: async () => { throw new Error("cancelled"); },
    };

    await expect(new RoutineStepRenderer(gateway, { groundedAnswerRenderer: host }).render(input)).rejects.toThrow("cancelled");
  });
});
