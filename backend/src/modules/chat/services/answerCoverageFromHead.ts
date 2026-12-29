import {
  ANSWER_COVERAGE_SCHEMA_VERSION,
  classifications,
  REQUEST_FOCUS_MAX_LENGTH,
} from "../../answerCoverage/public.js";
import type { AnswerCoverageAssessment } from "../contracts/answerCoverage.js";
import type { PreparedSession } from "./chatSessionPreparer.js";
import type { GroundedAnswerEnvelope } from "./groundedAnswerEnvelope.js";
import { headOfCompletedEnvelope, type GroundedAnswerHead } from "./groundedAnswerHeadReader.js";

/**
 * Maps a parsed envelope head to the same assessment shape the pre-compose
 * assessor produces (mirrors `llmAnswerCoverageProducer.ts`): the classification
 * splits into `coverage`/`reason`, and `unresolvedRequest` carries the model's
 * `requestFocus` only when the request was not fully answered.
 */
export const buildAnswerCoverageAssessmentFromHead = (head: GroundedAnswerHead): AnswerCoverageAssessment => {
  const classification = classifications[head.coverage];
  return {
    availability: "assessed",
    coverage: classification.coverage,
    reason: classification.reason,
    ...(classification.coverage === "answered" ? {} : { unresolvedRequest: head.requestFocus }),
    schemaVersion: ANSWER_COVERAGE_SCHEMA_VERSION,
    producer: "answer_head",
  };
};

/** A head that failed to parse never fails the turn (FR-004); it simply carries no verdict. */
export const buildInvalidHeadAssessment = (): AnswerCoverageAssessment => ({
  availability: "invalid",
  producer: "answer_head",
});

/**
 * Maps a completed envelope's head to the coverage verdict sink's assessment
 * shape (#1260). `invalid` covers every way a completed envelope can fail to
 * carry a usable head — a legacy/non-v2 parse, or any of the three head
 * fields missing — never a failed turn (FR-004). A tail that failed after a
 * valid head does not void it, the same as on the streamed path.
 */
export const buildAnswerCoverageAssessmentFromEnvelope = (envelope: GroundedAnswerEnvelope): AnswerCoverageAssessment => {
  const head = headOfCompletedEnvelope(envelope);
  return head ? buildAnswerCoverageAssessmentFromHead(head) : buildInvalidHeadAssessment();
};

/**
 * The zero-evidence branch never calls the model for a verdict at all — there is
 * nothing to compose from — so it reports a deterministic assessment instead
 * (FR-007), distinguishable from a model-produced head by `producer`.
 */
export const buildDeterministicZeroEvidenceAssessment = (unresolvedRequest: string): AnswerCoverageAssessment => ({
  availability: "assessed",
  coverage: "unanswered",
  reason: "insufficient_evidence",
  unresolvedRequest,
  schemaVersion: ANSWER_COVERAGE_SCHEMA_VERSION,
  producer: "deterministic",
});

/**
 * The zero-evidence branch's `unresolvedRequest` (#1260 review F7): a short
 * noun phrase naming the request, matching what the model-produced head
 * would emit for `requestFocus` (FR-002). `buildContextualizedRequest`
 * prefixes up to six turns of role-labeled history — the right framing for
 * the persisted `contextualizedRequest` field, but a whole transcript is
 * not a short focus phrase.
 */
export const zeroEvidenceRequestFocus = (session: Pick<PreparedSession, "effectiveQuery">, query: string): string =>
  (session.effectiveQuery || query).slice(0, REQUEST_FOCUS_MAX_LENGTH);
