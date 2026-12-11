import type { CaseOutcome } from "./baseline.js";
import type { CaseReport } from "./report.js";

/** What a suite run had finished when it stopped. */
export interface PartialSuiteResult {
  reports: CaseReport[];
  outcomes: CaseOutcome[];
}

/**
 * The model provider reported its account out of credit or quota (the typed `quota_exhausted`
 * classification). Every further call fails the same way until someone adds credit, so a live run
 * stops on the first one instead of grading the remaining cases as regressions. `partial` holds the
 * cases that finished before it.
 */
export class EvalProviderQuotaExhaustedError extends Error {
  partial: PartialSuiteResult | null = null;

  constructor(options?: { cause?: unknown }) {
    super("The model provider's quota is exhausted.", options);
    this.name = "EvalProviderQuotaExhaustedError";
  }

  /** Attaches the results finished so far; the suite loop that caught the error calls this. */
  withPartial(partial: PartialSuiteResult): this {
    this.partial = partial;
    return this;
  }
}

/** The outcomes of the reports a stopped run had finished. */
export const finishedSoFar = (reports: CaseReport[]): PartialSuiteResult => ({
  reports: [...reports],
  outcomes: reports.map(({ caseId, name, status, passRate, samples }) => ({ caseId, name, status, passRate, samples })),
});
