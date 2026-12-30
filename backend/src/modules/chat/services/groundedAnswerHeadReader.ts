import {
  classificationValues,
  REQUEST_FOCUS_MAX_LENGTH,
  type AnswerCoverageClassification,
} from "../../answerCoverage/public.js";
import {
  decodeJsonStringPrefix,
  findJsonStringEnd,
  findTopLevelStringFieldStart,
} from "../../../shared/infra/llm/structuredJsonFields.js";
import type { GroundedAnswerEnvelope, GroundingEnvelopeOutcome } from "./groundedAnswerEnvelope.js";

const OUTCOME_VALUES: readonly GroundingEnvelopeOutcome[] = ["answer", "no_support", "out_of_scope"];

const isClassification = (value: string): value is AnswerCoverageClassification =>
  (classificationValues as readonly string[]).includes(value);

const isOutcome = (value: string): value is GroundingEnvelopeOutcome =>
  (OUTCOME_VALUES as readonly string[]).includes(value);

/** The envelope's head: the verdict fields the model commits to before `answer` (#1260). */
export interface GroundedAnswerHead {
  coverage: AnswerCoverageClassification;
  requestFocus: string;
  outcome: GroundingEnvelopeOutcome;
}

/**
 * The head a completed envelope carries, judged on the head fields alone: a v2 envelope
 * whose `coverage`, `requestFocus`, and `outcome` all parsed committed that verdict
 * before `answer`, whatever became of `claims` or `suggestions` after it. `null` for a
 * legacy or non-v2 parse, or for a head field that is missing or invalid.
 */
export const headOfCompletedEnvelope = (
  envelope: Pick<GroundedAnswerEnvelope, "protocolVersion" | "coverage" | "requestFocus" | "outcome">,
): GroundedAnswerHead | null =>
  envelope.protocolVersion === 2 && envelope.coverage && envelope.requestFocus && envelope.outcome
    ? { coverage: envelope.coverage, requestFocus: envelope.requestFocus, outcome: envelope.outcome }
    : null;

type GroundedAnswerHeadStatus =
  | { kind: "pending" }
  | { kind: "parsed"; head: GroundedAnswerHead }
  | { kind: "invalid" };

interface FieldReadResult {
  value: string;
  complete: boolean;
}

/**
 * Reads a bounded top-level JSON string field from a growing buffer. Bounding the
 * retained value (not just the value returned once complete) keeps a stalled or
 * runaway `requestFocus` from growing memory unbounded while streaming (FR-002).
 */
const readTopLevelStringField = (raw: string, field: string): FieldReadResult | null => {
  const start = findTopLevelStringFieldStart(raw, field);
  if (start === null) {
    return null;
  }
  const complete = findJsonStringEnd(raw, start - 1) !== -1;
  const decoded = decodeJsonStringPrefix(raw, start);
  return { value: decoded.slice(0, REQUEST_FOCUS_MAX_LENGTH), complete };
};

/**
 * Resolves the envelope head — `coverage`, `requestFocus`, `outcome` — from
 * partial JSON chunks, before any `answer` body text is safe to release (FR-003).
 *
 * `pending` while the head fields are still streaming in; `parsed` once all
 * three are complete and valid; `invalid` the moment either the response is not
 * a JSON object at all (the legacy free-text path) or the top-level `answer`
 * string opens before the head is complete (FR-004) — a violated key order or a
 * malformed classification/outcome. Once resolved, further chunks are ignored:
 * the caller is expected to stop feeding chunks in once it has acted on the
 * resolution, but a stray extra push must not change the outcome.
 */
export class GroundedAnswerHeadReader {
  private raw = "";
  private resolved: GroundedAnswerHeadStatus = { kind: "pending" };

  push(chunk: string): GroundedAnswerHeadStatus {
    if (this.resolved.kind !== "pending" || !chunk) {
      return this.resolved;
    }
    this.raw += chunk;
    this.resolved = this.evaluate();
    return this.resolved;
  }

  get current(): GroundedAnswerHeadStatus {
    return this.resolved;
  }

  /**
   * The completed envelope, keeping the head this reader parsed. A tail that failed to
   * parse after that head (a reply cut off at the token limit) leaves the envelope with
   * none, yet the head was read from the same text before `answer` and the turn already
   * acted on it, so it still decides the turn. Only a v2 envelope has a head. An envelope
   * that carries its own head comes back as it is.
   */
  completedWithHead<T extends Pick<GroundedAnswerEnvelope, "protocolVersion" | "coverage" | "requestFocus" | "outcome">>(
    envelope: T,
  ): T {
    if (this.resolved.kind !== "parsed" || headOfCompletedEnvelope(envelope)) {
      return envelope;
    }
    return { ...envelope, ...this.resolved.head, protocolVersion: 2 };
  }

  private evaluate(): GroundedAnswerHeadStatus {
    const firstNonWhitespace = this.raw.match(/\S/)?.[0];
    if (firstNonWhitespace && firstNonWhitespace !== "{") {
      return { kind: "invalid" };
    }

    const coverage = readTopLevelStringField(this.raw, "coverage");
    const requestFocus = readTopLevelStringField(this.raw, "requestFocus");
    const outcome = readTopLevelStringField(this.raw, "outcome");

    if (coverage?.complete && requestFocus?.complete && outcome?.complete) {
      const focus = requestFocus.value.trim();
      if (!isClassification(coverage.value) || !isOutcome(outcome.value) || !focus) {
        return { kind: "invalid" };
      }
      return {
        kind: "parsed",
        head: { coverage: coverage.value, requestFocus: focus, outcome: outcome.value },
      };
    }

    if (findTopLevelStringFieldStart(this.raw, "answer") !== null) {
      return { kind: "invalid" };
    }

    return { kind: "pending" };
  }
}
