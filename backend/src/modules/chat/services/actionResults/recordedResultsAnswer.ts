import { statedActionResults } from "../../../../shared/domain/recordedActionResult.js";
import type { AnswerCoverageAssessment, RetrievalCoverageVerdictSink } from "../../contracts/answerCoverage.js";
import {
  buildAnswerCoverageAssessmentFromEnvelope,
  buildDeterministicZeroEvidenceAssessment,
  zeroEvidenceRequestFocus,
} from "../answerCoverageFromHead.js";
import type { AnswerLinkGuard } from "../answerLinkGuard.js";
import type { AnswerReviewGate } from "../answerReviewGate.js";
import type { TurnDeclineReason } from "../assistantTurnOutcomeTypes.js";
import { turnCarriesPhotos } from "../attachedPhotoRules.js";
import { isBlankChatAnswerError } from "../chatAnswerErrors.js";
import type { PreparedSession } from "../chatSessionPreparer.js";
import type { ComposedDecline } from "../fallbackReplyComposer.js";
import { blankDeclineCommitment, blankDeclineReason } from "../groundedAnswerDeclines.js";
import type { GroundedAnswerEnvelope } from "../groundedAnswerEnvelope.js";
import {
  computeGroundingSummary,
  parseInlineAssertionGroups,
  type GroundingSummary,
  type GroundingVerdict,
} from "../groundingAssertions.js";
import type { RetrievalAnswerMetrics } from "../retrievalAnswerMetrics.js";
import type { AnswerEvidence } from "./answerEvidence.js";

/** A turn whose recorded action results are all it has to rest on, as either transport hands it over. */
export interface RecordedResultsRequest {
  evidence: AnswerEvidence;
  session: PreparedSession;
  query: string;
  userExpectedLocale: string | null | undefined;
  accountId: string | undefined;
  coverageVerdict: RetrievalCoverageVerdictSink | undefined;
  linkGuard: AnswerLinkGuard;
  signal: AbortSignal | undefined;
  stream: boolean;
}

/** What the turn needs of the composer, which owns its model calls. */
interface RecordedResultsPorts {
  /** Writes the whole draft, or with a review's instruction writes it again. */
  generate(attemptKey: string, revision?: string): Promise<GroundedAnswerEnvelope>;
  review: Pick<AnswerReviewGate, "settle" | "resolve">;
  /** Words the decline that replaces a draft, under the coverage the turn reported. */
  composeDecline(attemptKey: string, reported: AnswerCoverageAssessment): Promise<ComposedDecline>;
  metrics: RetrievalAnswerMetrics;
}

/** What the turn settles on, for the composer to present. */
interface RecordedResultsAnswer {
  answer: string;
  grounding: GroundingSummary | GroundingVerdict;
  metadataPatch?: Record<string, unknown>;
  declineReason?: TurnDeclineReason;
}

/** The finished, reviewed draft; null when the model wrote none. */
const finishedDraft = async (
  { stream, signal }: RecordedResultsRequest,
  { generate, review }: RecordedResultsPorts,
): Promise<GroundedAnswerEnvelope | null> => {
  const attempt = stream ? "stream_grounded" : "grounded";
  try {
    return await review.settle(await generate(attempt), (draft) => draft.answer, (revision) => generate(`${attempt}_revision`, revision), signal);
  } catch (error) {
    if (isBlankChatAnswerError(error)) return null;
    throw error;
  }
};

/**
 * Whether a draft answers from a recorded result: a valid answer that cites one and states its
 * value. The citation alone is no proof here, because no document stands behind the draft and the
 * result is a single value: a claim that leaves it out has nothing under it.
 */
const answersFromRecordedResult = (draft: GroundedAnswerEnvelope, evidence: AnswerEvidence): boolean => {
  if (draft.parseStatus !== "valid_v2" || draft.outcome !== "answer") return false;
  const cited = parseInlineAssertionGroups(draft.answer, evidence.resultCount).groups
    .flat()
    .flatMap((resultNumber) => evidence.actionResults[resultNumber - evidence.documentCount - 1] ?? []);
  return statedActionResults(cited, draft.answer).length > 0;
};

/**
 * The answer of a turn whose earlier action results are all it has to rest on (#2045). Nothing of
 * the draft is shown before it is decided on, so the turn's coverage is reported after: the model's
 * verdict for an answer that ships, and for any other draft the one a turn without evidence reports.
 * A routine that starts on an unanswered question is then offered the turn before a decline is
 * written. Null when a routine took it.
 */
export const answerFromRecordedResults = async (
  request: RecordedResultsRequest,
  ports: RecordedResultsPorts,
): Promise<RecordedResultsAnswer | null> => {
  const { evidence, session, stream, signal } = request;
  const { metrics } = ports;
  const photosAttached = turnCarriesPhotos(session.userMessage);
  const draft = await finishedDraft(request, ports);
  const shipped = draft && answersFromRecordedResult(draft, evidence) ? draft : null;
  const assessment = shipped
    ? buildAnswerCoverageAssessmentFromEnvelope(shipped)
    : buildDeterministicZeroEvidenceAssessment(zeroEvidenceRequestFocus(session, request.query));
  const verdict = await request.coverageVerdict?.report({ assessment });
  if (signal?.aborted) {
    throw signal.reason ?? new Error("chat_turn_aborted");
  }
  metrics.coverageHeadOutcome(assessment, verdict?.decision);
  if (verdict?.decision === "yield_turn") {
    return null;
  }
  if (shipped) {
    const grounding = computeGroundingSummary({ body: shipped.answer, envelope: shipped, contextCount: evidence.resultCount });
    metrics.groundingOutcome(grounding, shipped, stream, photosAttached);
    return { answer: shipped.answer, grounding, metadataPatch: ports.review.resolve(shipped.extras) };
  }
  const decline = await ports.composeDecline(stream ? "stream_unsupported_answer" : "unsupported_answer", assessment);
  const committed = draft && blankDeclineCommitment(draft, draft.answer);
  const declineReason = committed ? blankDeclineReason(committed, decline) : decline.declineReason;
  if (committed) {
    metrics.blankDecline(committed, declineReason, stream, photosAttached);
  } else {
    metrics.unsupportedAnswerDecline(declineReason, stream, photosAttached);
  }
  return { answer: decline.text, grounding: "no_support", declineReason };
};
