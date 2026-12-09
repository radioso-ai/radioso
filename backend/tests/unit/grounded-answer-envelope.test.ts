import { describe, expect, it } from "vitest";

import {
  buildGroundedAnswerResponseFormat,
  GroundedAnswerEnvelopeReader,
  parseGroundedAnswerEnvelope,
  SUGGESTIONS_SENTINEL,
} from "../../src/modules/chat/services/groundedAnswerEnvelope.js";
import {
  GROUNDED_V2_BODY,
  groundedV2Envelope,
} from "../support/answerEnvelopeV2Fixtures.js";

describe("parseGroundedAnswerEnvelope", () => {
  it("passes through model-returned fields the envelope does not interpret as opaque extras", () => {
    const parsed = parseGroundedAnswerEnvelope(JSON.stringify({
      coverage: "answered_sufficient_evidence",
      requestFocus: "when the practice begins",
      answer: "The practice begins gently[[1]].",
      v: 2,
      outcome: "answer",
      claims: [[1]],
      suggestions: [],
      grounding: "degraded",
      adherence: [{ rule: "d1", satisfied: true, note: "kept the requested tone" }],
    }));

    // The envelope carries the extension verbatim; it does not know what it means.
    expect(parsed.extras).toEqual({
      adherence: [{ rule: "d1", satisfied: true, note: "kept the requested tone" }],
    });
  });

  it("omits extras when the envelope only has core fields", () => {
    expect(parseGroundedAnswerEnvelope(groundedV2Envelope()).extras).toBeUndefined();
  });

  it("merges a caller schema extension into the response format, base-only without one", () => {
    const extension = {
      properties: { adherence: { type: "array", items: { properties: { rule: { enum: ["d1", "d2"] } } } } },
      required: ["adherence"],
    };
    const extended = buildGroundedAnswerResponseFormat(extension);
    expect(extended.schema.properties).toMatchObject({
      adherence: { type: "array", items: { properties: { rule: { enum: ["d1", "d2"] } } } },
    });
    expect(extended.schema.required).toContain("adherence");

    const base = buildGroundedAnswerResponseFormat();
    expect(base.schema.properties).not.toHaveProperty("adherence");
    expect(base.schema.required).not.toContain("adherence");
  });

  // Providers emit keys in schema order, so a field placed before `answer` is written
  // before the answer is (#1575): the extension's commitment comes after the envelope's
  // own head (the coverage verdict the head reader acts on) and before the answer text.
  it("places an extension's beforeAnswer fields after the verdict head and ahead of the answer", () => {
    const extended = buildGroundedAnswerResponseFormat({
      properties: { adherence: { type: "array" } },
      required: ["adherence"],
      beforeAnswer: { properties: { adherencePlan: { type: "array" } }, required: ["adherencePlan"] },
    });

    expect(Object.keys(extended.schema.properties as Record<string, unknown>)).toEqual([
      "coverage",
      "requestFocus",
      "outcome",
      "adherencePlan",
      "answer",
      "v",
      "claims",
      "suggestions",
      "grounding",
      "adherence",
    ]);
    expect(extended.schema.required).toEqual([
      "coverage",
      "requestFocus",
      "outcome",
      "adherencePlan",
      "answer",
      "v",
      "claims",
      "suggestions",
      "grounding",
      "adherence",
    ]);
  });

  it("parses a provider-enforced structured envelope", () => {
    expect(parseGroundedAnswerEnvelope(JSON.stringify({
      coverage: "answered_sufficient_evidence",
      requestFocus: "how the practice begins",
      answer: "The practice begins gently[[1]].",
      v: 2,
      outcome: "answer",
      claims: [[1]],
      suggestions: [
        { text: "How does the practice begin?", kind: "deeper", contextIndex: 1 },
      ],
      grounding: "degraded",
    }))).toEqual({
      coverage: "answered_sufficient_evidence",
      requestFocus: "how the practice begins",
      answer: "The practice begins gently[[1]].",
      protocolVersion: 2,
      parseStatus: "valid_v2",
      outcome: "answer",
      claims: [[1]],
      suggestions: [
        { text: "How does the practice begin?", kind: "deeper", contextIndex: 1 },
      ],
    });
  });

  it("parses the v2 protocol without trusting the compatibility grounding field", () => {
    expect(parseGroundedAnswerEnvelope(groundedV2Envelope())).toEqual({
      coverage: "answered_sufficient_evidence",
      requestFocus: "the advanced workshop schedule",
      answer: GROUNDED_V2_BODY,
      protocolVersion: 2,
      parseStatus: "valid_v2",
      outcome: "answer",
      claims: [[1], [2, 3]],
      suggestions: [
        { text: "What does registration require?", kind: "deeper", contextIndex: 2 },
      ],
    });
  });

  it("requires coverage and requestFocus for a v2 tail to validate", () => {
    const missingCoverage = parseGroundedAnswerEnvelope(JSON.stringify({
      requestFocus: "something",
      answer: "Answer[[1]].",
      v: 2,
      outcome: "answer",
      claims: [[1]],
      suggestions: [],
    }));
    expect(missingCoverage.parseStatus).toBe("invalid_v2");
    expect(missingCoverage.coverage).toBeNull();

    const missingRequestFocus = parseGroundedAnswerEnvelope(JSON.stringify({
      coverage: "answered_sufficient_evidence",
      answer: "Answer[[1]].",
      v: 2,
      outcome: "answer",
      claims: [[1]],
      suggestions: [],
    }));
    expect(missingRequestFocus.parseStatus).toBe("invalid_v2");
    expect(missingRequestFocus.requestFocus).toBeNull();

    const badCoverage = parseGroundedAnswerEnvelope(JSON.stringify({
      coverage: "not_a_real_classification",
      requestFocus: "something",
      answer: "Answer[[1]].",
      v: 2,
      outcome: "answer",
      claims: [[1]],
      suggestions: [],
    }));
    expect(badCoverage.parseStatus).toBe("invalid_v2");
    expect(badCoverage.coverage).toBeNull();
  });

  it("retains valid suggestions from legacy object and array envelopes but marks them v1", () => {
    const suggestion = { text: "Follow up?", kind: "deeper", contextIndex: 1 };
    for (const tail of [[suggestion], { grounding: "grounded", suggestions: [suggestion] }]) {
      const parsed = parseGroundedAnswerEnvelope(
        `Answer.\n${SUGGESTIONS_SENTINEL}\n${JSON.stringify(tail)}`,
      );
      expect(parsed).toMatchObject({ protocolVersion: 1, parseStatus: "legacy_v1", suggestions: [suggestion] });
    }
  });

  it("distinguishes missing, malformed, and invalid v2 tails", () => {
    expect(parseGroundedAnswerEnvelope("Answer.").parseStatus).toBe("missing");
    expect(parseGroundedAnswerEnvelope(`Answer.\n${SUGGESTIONS_SENTINEL}\n{bad`).parseStatus).toBe("malformed");
    expect(parseGroundedAnswerEnvelope(
      `Answer.\n${SUGGESTIONS_SENTINEL}\n${JSON.stringify({ v: 2, outcome: "answer", claims: "bad", suggestions: [] })}`,
    ).parseStatus).toBe("invalid_v2");
  });

  it("marks malformed v2 suggestions invalid while tolerating whitespace, key order, and extra keys", () => {
    const parsed = parseGroundedAnswerEnvelope(
      `Answer[[1]].\n${SUGGESTIONS_SENTINEL}\n ${JSON.stringify({
        extra: true,
        suggestions: [
          { text: " Valid? ", contextIndex: "1" },
          { text: "Bad?", kind: "invalid", contextIndex: 1 },
        ],
        claims: [[1]],
        outcome: "answer",
        v: "2",
      })} `,
    );
    expect(parsed).toMatchObject({
      parseStatus: "invalid_v2",
      suggestions: [{ text: "Valid?", kind: "deeper", contextIndex: 1 }],
    });
  });
});

describe("GroundedAnswerEnvelopeReader", () => {
  it("reads the fields written before `answer` once `answer` opens, at every chunk boundary (#1959)", () => {
    const adherencePlan = [{ rule: "d1", commitment: "Leave the \"Pro\" price out, {always}", kind: "withhold" }];
    const raw = JSON.stringify({
      coverage: "answered_sufficient_evidence",
      requestFocus: "the Pro plan",
      outcome: "answer",
      adherencePlan,
      answer: "See the pricing page[[1]].",
      v: 2,
      claims: [[1]],
      suggestions: [],
      grounding: "degraded",
    });
    const answerOpensAt = raw.indexOf("\"answer\":\"") + "\"answer\":\"".length;

    for (let split = 1; split < raw.length; split += 1) {
      const reader = new GroundedAnswerEnvelopeReader();
      reader.push(raw.slice(0, split));
      expect(reader.fieldsBeforeAnswer(), `split at ${split}`).toEqual(
        split >= answerOpensAt
          ? { coverage: "answered_sufficient_evidence", requestFocus: "the Pro plan", outcome: "answer", adherencePlan }
          : undefined,
      );
      reader.push(raw.slice(split));
      expect(reader.fieldsBeforeAnswer()).toMatchObject({ adherencePlan });
    }
    // Free text carries no fields at all.
    const legacy = new GroundedAnswerEnvelopeReader();
    legacy.push("The Pro plan is listed on the pricing page.");
    expect(legacy.fieldsBeforeAnswer()).toBeUndefined();
  });

  it("streams only the decoded answer field from structured JSON at every chunk boundary", () => {
    const answer = "Line one.\nA quoted \"detail\" and snowman ☃[[1]].";
    const raw = JSON.stringify({
      coverage: "answered_sufficient_evidence",
      requestFocus: "what comes after line one",
      answer,
      v: 2,
      outcome: "answer",
      claims: [[1]],
      suggestions: [
        { text: "What comes after line one?", kind: "deeper", contextIndex: 1 },
      ],
      grounding: "degraded",
    });

    for (let split = 1; split < raw.length; split += 1) {
      const reader = new GroundedAnswerEnvelopeReader();
      const emitted = reader.push(raw.slice(0, split)) + reader.push(raw.slice(split));
      const finalized = reader.finalize();
      expect(emitted + finalized.trailingAnswer, `split at ${split}`).toBe(answer);
      expect(finalized).toMatchObject({
        fullAnswer: answer,
        parseStatus: "valid_v2",
        outcome: "answer",
        claims: [[1]],
        suggestions: [
          { text: "What comes after line one?", kind: "deeper", contextIndex: 1 },
        ],
      });
    }
  });

  it("decodes escaped surrogate pairs across every chunk boundary", () => {
    const answer = "Smile 😀[[1]].";
    const raw = '{"answer":"Smile \\uD83D\\uDE00[[1]].","v":2,"outcome":"answer","claims":[[1]],"suggestions":[],"grounding":"degraded"}';

    for (let split = 1; split < raw.length; split += 1) {
      const reader = new GroundedAnswerEnvelopeReader();
      const emitted = reader.push(raw.slice(0, split)) + reader.push(raw.slice(split));
      const finalized = reader.finalize();
      expect(emitted + finalized.trailingAnswer, `split at ${split}`).toBe(answer);
      expect(finalized.fullAnswer).toBe(answer);
    }
  });

  it("never leaks a sentinel split at any boundary", () => {
    const tail = JSON.stringify({
      v: 2,
      coverage: "answered_sufficient_evidence",
      requestFocus: "the sentinel-split answer",
      outcome: "answer",
      claims: [[1]],
      suggestions: [],
    });
    for (let split = 1; split < SUGGESTIONS_SENTINEL.length; split += 1) {
      const reader = new GroundedAnswerEnvelopeReader();
      const chunks = [
        reader.push(`Answer[[1]].\n${SUGGESTIONS_SENTINEL.slice(0, split)}`),
        reader.push(`${SUGGESTIONS_SENTINEL.slice(split)}\n${tail}`),
      ];
      const finalized = reader.finalize();
      expect(chunks.join("")).toBe("Answer[[1]].");
      expect(chunks.join("")).not.toContain("RADIOSO");
      expect(finalized).toMatchObject({
        fullAnswer: "Answer[[1]].",
        parseStatus: "valid_v2",
        outcome: "answer",
        claims: [[1]],
      });
    }
  });

  it("never leaks the CRLF delimiter when the sentinel is split at any boundary", () => {
    const tail = JSON.stringify({ v: 2, outcome: "answer", claims: [[1]], suggestions: [] });
    for (let split = 1; split < SUGGESTIONS_SENTINEL.length; split += 1) {
      const reader = new GroundedAnswerEnvelopeReader();
      const chunks = [
        reader.push(`Answer[[1]].\r\n${SUGGESTIONS_SENTINEL.slice(0, split)}`),
        reader.push(`${SUGGESTIONS_SENTINEL.slice(split)}\r\n${tail}`),
      ];
      const finalized = reader.finalize();
      expect(chunks.join(""), `split at ${split}`).toBe("Answer[[1]].");
      expect(finalized.fullAnswer).toBe("Answer[[1]].");
    }
  });

  it("buffers all tail bytes and never emits them", () => {
    const reader = new GroundedAnswerEnvelopeReader();
    const yielded = [
      reader.push("Answer[[1]]."),
      reader.push(`\n${SUGGESTIONS_SENTINEL}\n`),
      reader.push('{"v":2,"coverage":"answered_sufficient_evidence","requestFocus":"buffered tail",'),
      reader.push('"outcome":"answer","claims":[[1]],"suggestions":[]}'),
    ];
    const finalized = reader.finalize();
    expect(yielded.join("")).toBe("Answer[[1]].");
    expect(finalized.suggestions).toEqual([]);
    expect(finalized.parseStatus).toBe("valid_v2");
  });

  it("buffers structured extras until finalization without emitting them", () => {
    const reader = new GroundedAnswerEnvelopeReader();
    const raw = JSON.stringify({
      coverage: "answered_sufficient_evidence",
      requestFocus: "structured extras",
      answer: "Answer[[1]].",
      v: 2,
      outcome: "answer",
      claims: [[1]],
      suggestions: [],
      grounding: "degraded",
      adherence: [{ rule: "d1", satisfied: true, note: "concise" }],
    });
    const emitted = reader.push(raw);
    const finalized = reader.finalize();

    expect(emitted).toBe("Answer[[1]].");
    expect(emitted).not.toContain("adherence");
    expect(finalized.extras).toEqual({ adherence: [{ rule: "d1", satisfied: true, note: "concise" }] });
  });

  it("streams only the answer when a commitment written ahead of it names an answer field", () => {
    const reader = new GroundedAnswerEnvelopeReader();
    const plan = [{ rule: "d1", commitment: "the \"answer\": leave out every figure" }];
    const raw = JSON.stringify({
      coverage: "answered_sufficient_evidence",
      requestFocus: "the course fee",
      outcome: "answer",
      adherencePlan: plan,
      answer: "Fees are on the course page[[1]].",
      v: 2,
      claims: [[1]],
      suggestions: [],
      grounding: "degraded",
    });
    const emitted: string[] = [];
    for (let offset = 0; offset < raw.length; offset += 5) {
      emitted.push(reader.push(raw.slice(offset, offset + 5)));
    }
    const finalized = reader.finalize();

    expect(emitted.join("") + finalized.trailingAnswer).toBe("Fees are on the course page[[1]].");
    expect(finalized.extras).toEqual({ adherencePlan: plan });
  });

  it("streams only the answer when the present head is written ahead of it", () => {
    const reader = new GroundedAnswerEnvelopeReader();
    const present = { images: ["m2", "m1"], caption: "Covers, \"answer\": {not this}" };
    const raw = JSON.stringify({
      coverage: "answered_sufficient_evidence",
      requestFocus: "hiking guides",
      outcome: "answer",
      adherencePlan: [],
      present,
      answer: "Here are two guides we carry[[1]][[2]].",
      v: 2,
      claims: [[1], [2]],
      suggestions: [],
      grounding: "degraded",
    });
    const emitted: string[] = [];
    for (let offset = 0; offset < raw.length; offset += 3) {
      emitted.push(reader.push(raw.slice(offset, offset + 3)));
    }
    const finalized = reader.finalize();

    expect(emitted.join("") + finalized.trailingAnswer).toBe("Here are two guides we carry[[1]][[2]].");
    expect(finalized.parseStatus).toBe("valid_v2");
    expect(finalized.extras).toEqual({ adherencePlan: [], present });
  });

  it("returns held answer bytes with missing status when no sentinel arrives", () => {
    const reader = new GroundedAnswerEnvelopeReader();
    const emitted = reader.push("Answer with no sentinel anywhere.");
    const finalized = reader.finalize();
    expect(emitted + finalized.trailingAnswer).toBe("Answer with no sentinel anywhere.");
    expect(finalized).toMatchObject({ fullAnswer: "Answer with no sentinel anywhere.", parseStatus: "missing" });
  });
});
