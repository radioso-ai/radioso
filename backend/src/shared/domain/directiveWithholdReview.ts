import type { DirectiveWithholdCheckOutcome, DirectiveWithholdCheckSummary } from "@radioso/conversation-contract";

import type {
  AnswerReview,
  AnswerReviewFinding,
  AnswerReviewInference,
  AnswerRevisionFailure,
} from "./answerSideChannel.js";

/** A commitment the answer wrote before itself to keep something out of it, by the rule that asked. */
export interface WithholdCommitment {
  ruleId: string;
  directive: string;
  commitment: string;
  /** The rule only keeps something out. A rule that also asks the answer to add or state something is false. */
  withholdsOnly: boolean;
}

/** Why a check returned no usable verdict. */
export type WithholdCheckFailure = "provider_error" | "invalid_output" | "verdict_mismatch";

/** Why a review ended without a verdict on the shipped answer: a check failed, or the regeneration did. */
export type WithholdReviewFailure = WithholdCheckFailure | "regeneration_error" | "regeneration_empty";

/** What one check found: the rule ids whose commitment the answer broke, or no usable verdict. */
export type WithholdVerdicts =
  | { kind: "verdicts"; brokenRuleIds: readonly string[] }
  | { kind: "failed"; failure: WithholdCheckFailure };

/**
 * The independent check (#1959): one model call that reads a finished answer against its
 * withhold commitments alone, apart from the call that wrote it. `verdicts` resolves to a
 * failure instead of rejecting, except when `signal` aborts the turn.
 */
export interface DirectiveWithholdCheck {
  verdicts(input: {
    answer: string;
    commitments: readonly WithholdCommitment[];
    inference: AnswerReviewInference;
    signal?: AbortSignal;
  }): Promise<WithholdVerdicts>;
  /** The instruction a regeneration gets, naming the commitments the answer broke. */
  revisionInstruction(broken: readonly WithholdCommitment[]): string;
}

/**
 * The withhold check as composition wires it (#1959): the check, and the names of the directives
 * the application registers itself. Those shape how every answer reads, so no answer is held or
 * checked for them; only an agent's own directives are.
 */
export interface DirectiveWithholdChecking {
  check: DirectiveWithholdCheck;
  applicationDirectiveNames: readonly string[];
}

/** The metadata key the summary rides on the shipped answer. */
export const WITHHOLD_CHECK_METADATA_KEY = "withholdCheck";

/** Told once per checked answer what the check found, with why it ended without a verdict (never in the trace). */
export type WithholdCheckObserver = (summary: DirectiveWithholdCheckSummary, failure?: WithholdReviewFailure) => void;

interface WithholdReviewInput {
  commitments: readonly WithholdCommitment[];
  check: DirectiveWithholdCheck;
  inference: AnswerReviewInference;
  onOutcome?: WithholdCheckObserver;
  now?: () => number;
}

const PASS: AnswerReviewFinding = { kind: "pass" };

const directivesOf = (commitments: readonly WithholdCommitment[]): string[] => [
  ...new Set(commitments.map((commitment) => commitment.directive)),
];

/**
 * The commitments a verdict found broken, in plan order. A verdict only ever names checked ids;
 * the check rejects any other as a mismatch.
 */
const brokenBy = (verdicts: WithholdVerdicts, commitments: readonly WithholdCommitment[]): WithholdCommitment[] =>
  verdicts.kind === "verdicts"
    ? commitments.filter((commitment) => verdicts.brokenRuleIds.includes(commitment.ruleId))
    : [];

/** What the review saw: each check's verdicts, and whether the regeneration it asked for failed. */
interface ReviewRecord {
  first: WithholdVerdicts;
  second?: WithholdVerdicts;
  revisionFailure?: AnswerRevisionFailure;
}

/** How the review ended, the verdicts on the answer that shipped (when a check gave any), and why it has none. */
interface ReviewEnding {
  outcome: DirectiveWithholdCheckOutcome;
  shipped?: WithholdVerdicts;
  failure?: WithholdReviewFailure;
}

/**
 * Code decides what a check means; the model only says which commitments the answer kept. The
 * first broken finding asks for one regeneration; the second check's finding is recorded, never
 * acted on. A check with no usable verdict passes the answer (fail open: holding or regenerating
 * a reply on no evidence of a break costs good answers).
 */
const endingOf = ({ first, second, revisionFailure }: ReviewRecord): ReviewEnding => {
  if (first.kind === "failed") {
    return { outcome: "check_failed", failure: first.failure };
  }
  if (first.brokenRuleIds.length === 0) {
    return { outcome: "kept", shipped: first };
  }
  if (!second) {
    // The regeneration never reached its check, so the first answer, as checked, shipped.
    return { outcome: "regeneration_failed", shipped: first, failure: revisionFailure === "empty" ? "regeneration_empty" : "regeneration_error" };
  }
  if (second.kind === "failed") {
    return { outcome: "regenerated_check_failed", failure: second.failure };
  }
  return { outcome: second.brokenRuleIds.length > 0 ? "regenerated_broken" : "regenerated_kept", shipped: second };
};

/**
 * Builds the review one answer gets for its withhold commitments: check, at most one revision
 * naming the broken commitments, check again, conclude. The summary carries directive names,
 * the outcome, and time only — never the answer, the commitments, or the check's output.
 */
export const createWithholdReview = (input: WithholdReviewInput): AnswerReview => {
  const now = input.now ?? (() => performance.now());
  let record: ReviewRecord | undefined;
  let startedAt: number | undefined;
  let concluded: Record<string, unknown> | undefined;

  return {
    async check(answer, signal) {
      startedAt ??= now();
      const verdicts = await input.check.verdicts({
        answer,
        commitments: input.commitments,
        inference: input.inference,
        ...(signal ? { signal } : {}),
      });
      if (record) {
        record.second ??= verdicts;
        return PASS;
      }
      record = { first: verdicts };
      const broken = brokenBy(verdicts, input.commitments);
      return broken.length > 0 ? { kind: "revise", instruction: input.check.revisionInstruction(broken) } : PASS;
    },
    revisionFailed(reason) {
      if (record) {
        record.revisionFailure ??= reason;
      }
    },
    conclude() {
      if (concluded) {
        return concluded;
      }
      if (!record || startedAt === undefined) {
        concluded = {};
        return concluded;
      }
      const ending = endingOf(record);
      const broken = ending.shipped ? brokenBy(ending.shipped, input.commitments) : [];
      const kept = ending.shipped ? input.commitments.filter((commitment) => !broken.includes(commitment)) : [];
      const summary: DirectiveWithholdCheckSummary = {
        outcome: ending.outcome,
        checkedDirectives: directivesOf(input.commitments),
        brokenDirectives: directivesOf(broken),
        keptDirectives: directivesOf(kept.filter((commitment) => commitment.withholdsOnly)),
        latencyMs: Math.max(0, Math.round(now() - startedAt)),
      };
      input.onOutcome?.(summary, ending.failure);
      concluded = { [WITHHOLD_CHECK_METADATA_KEY]: summary };
      return concluded;
    },
  };
};
