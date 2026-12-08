import type { DirectiveWithholdCheckOutcome, DirectiveWithholdCheckSummary } from "@radioso/conversation-contract";

import type { AnswerReview, AnswerReviewFinding, AnswerReviewInference } from "./answerSideChannel.js";

/** A commitment the answer wrote before itself to keep something out of it, by the rule that asked. */
export interface WithholdCommitment {
  ruleId: string;
  directive: string;
  commitment: string;
}

/** Why a check returned no usable verdict. */
export type WithholdCheckFailure = "provider_error" | "invalid_output" | "verdict_mismatch";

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

/** The metadata key the summary rides on the shipped answer. */
export const WITHHOLD_CHECK_METADATA_KEY = "withholdCheck";

/** Told once per checked answer what the check found, with why a check failed (never in the trace). */
export type WithholdCheckObserver = (summary: DirectiveWithholdCheckSummary, failure?: WithholdCheckFailure) => void;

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

/**
 * Code decides what a check means; the model only says which commitments the answer kept. The
 * first broken finding asks for one regeneration; the second check's finding is recorded, never
 * acted on. A check with no usable verdict passes the answer (fail open: holding or regenerating
 * a reply on no evidence of a break costs good answers).
 */
const outcomeOf = (results: readonly WithholdVerdicts[]): DirectiveWithholdCheckOutcome => {
  const last = results.at(-1);
  if (!last || last.kind === "failed") {
    return "check_failed";
  }
  const brokeNow = last.brokenRuleIds.length > 0;
  if (results.length === 1) {
    // A first finding that asked for a regeneration which never came back still describes the shipped answer.
    return brokeNow ? "regenerated_broken" : "kept";
  }
  return brokeNow ? "regenerated_broken" : "regenerated_kept";
};

/**
 * Builds the review one answer gets for its withhold commitments: check, at most one revision
 * naming the broken commitments, check again, conclude. The summary carries directive names,
 * the outcome, and time only — never the answer, the commitments, or the check's output.
 */
export const createWithholdReview = (input: WithholdReviewInput): AnswerReview => {
  const now = input.now ?? (() => performance.now());
  const results: WithholdVerdicts[] = [];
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
      results.push(verdicts);
      const broken = brokenBy(verdicts, input.commitments);
      return results.length === 1 && broken.length > 0
        ? { kind: "revise", instruction: input.check.revisionInstruction(broken) }
        : PASS;
    },
    conclude() {
      if (concluded) {
        return concluded;
      }
      if (startedAt === undefined) {
        concluded = {};
        return concluded;
      }
      const last = results.at(-1);
      const outcome = outcomeOf(results);
      const summary: DirectiveWithholdCheckSummary = {
        outcome,
        checkedDirectives: directivesOf(input.commitments),
        brokenDirectives: outcome === "regenerated_broken" && last ? directivesOf(brokenBy(last, input.commitments)) : [],
        latencyMs: Math.max(0, Math.round(now() - startedAt)),
      };
      input.onOutcome?.(summary, last?.kind === "failed" ? last.failure : undefined);
      concluded = { [WITHHOLD_CHECK_METADATA_KEY]: summary };
      return concluded;
    },
  };
};
