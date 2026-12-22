import type { AnswerCoverage, AnswerCoverageReason } from "@radioso/conversation-contract";
import { z } from "zod";

import { GROUNDING_VERDICTS, type GroundingVerdict } from "./groundingDiagnostic.js";
import { TURN_DECLINE_REASONS, type TurnDeclineReason } from "./turnDeclineReason.js";

/** Where a turn left the routine it ran in: not in one, still collecting, ended in a hand-off, or ended otherwise. */
export const TEST_TURN_ROUTINE_STATES = ["none", "collecting", "handed_off", "completed"] as const;
export type TestTurnRoutineState = (typeof TEST_TURN_ROUTINE_STATES)[number];

/**
 * What a test turn knows about how it went, as typed enums the pipeline already produced: never the
 * answer, a quote or a title. The chat fills it from its replay, test execution stores it beside the
 * answer, and a caller such as onboarding decides what it means. Stored in the history jsonb, so an
 * entry written before this existed has none and reads as `null`.
 */
export interface TestTurnFacts {
  /** The coverage verdict the answer head reported; null when the turn reported none, or one it could not assess. */
  readonly coverage: { readonly coverage: AnswerCoverage; readonly reason: AnswerCoverageReason } | null;
  readonly grounding: GroundingVerdict | null;
  readonly declineReason: TurnDeclineReason | null;
  readonly routine: TestTurnRoutineState;
  readonly citationCount: number;
}

const ANSWER_COVERAGES = { answered: true, partial: true, unanswered: true, unclear: true } as const satisfies Record<AnswerCoverage, true>;
const ANSWER_COVERAGE_REASONS = {
  sufficient_evidence: true,
  insufficient_evidence: true,
  conflicting_evidence: true,
  ambiguous_request: true,
  intentional_scope_boundary: true,
} as const satisfies Record<AnswerCoverageReason, true>;

const coverageSchema = z.object({
  coverage: z.enum(Object.keys(ANSWER_COVERAGES) as [AnswerCoverage, ...AnswerCoverage[]]),
  reason: z.enum(Object.keys(ANSWER_COVERAGE_REASONS) as [AnswerCoverageReason, ...AnswerCoverageReason[]]),
});

/** A coverage verdict read off an untrusted record such as a trace stage's outputs; null unless both fields are known values. */
export const parseTestTurnCoverage = (value: unknown): NonNullable<TestTurnFacts["coverage"]> | null => {
  const parsed = coverageSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};

const testTurnFactsSchema = z.object({
  coverage: coverageSchema.nullable(),
  grounding: z.enum(GROUNDING_VERDICTS).nullable(),
  declineReason: z.enum(TURN_DECLINE_REASONS).nullable(),
  routine: z.enum(TEST_TURN_ROUTINE_STATES),
  citationCount: z.number().int().nonnegative(),
});

/** The facts a stored value holds, or null for an entry written before facts existed or one that is not a whole, known shape. */
export const parseTestTurnFacts = (value: unknown): TestTurnFacts | null => {
  const parsed = testTurnFactsSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};
