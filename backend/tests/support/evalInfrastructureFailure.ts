/**
 * The infrastructure verdict the live eval runners share. A run whose model provider is out of
 * credit measures nothing about the product, so it stops, says so, and exits with
 * {@link EVAL_INFRASTRUCTURE_EXIT_CODE} instead of grading the cases it could not run as regressions.
 * `runEvals.ts`, `runClassificationEvals.ts` and `runEmailBehaviourEvals.ts` all report through here;
 * the nightly workflows and `scripts/automation/failure-issues.mjs` read the marker and exit code.
 */
import { appendFileSync } from "node:fs";

import { EvalProviderQuotaExhaustedError } from "../../src/modules/eval/suite/index.js";
import { describeLlmFailureCause } from "../../src/shared/infra/llm/failureCause.js";
import { classifyLlmProviderFailure } from "../../src/shared/infra/llm/llmProviderFailureClassification.js";

/** sysexits EX_TEMPFAIL: a failure of the environment, not of what the run measures. */
export const EVAL_INFRASTRUCTURE_EXIT_CODE = 75;

/** First token of the verdict line; the workflows grep the log for it. */
export const EVAL_INFRASTRUCTURE_MARKER = "EVAL_INFRASTRUCTURE_FAILURE";

export interface EvalInfrastructureFailure {
  readonly kind: "provider_quota_exhausted";
  /** One human line, e.g. "infrastructure: model provider quota exhausted". */
  readonly reason: string;
}

const QUOTA_EXHAUSTED: EvalInfrastructureFailure = {
  kind: "provider_quota_exhausted",
  reason: "infrastructure: model provider quota exhausted (add credit, then rerun)",
};

/**
 * The infrastructure failure `error` stands for, or null when it is an ordinary failure. Decided from
 * the typed provider classification over the cause chain, never from message text.
 */
export const evalInfrastructureFailureOf = (error: unknown): EvalInfrastructureFailure | null => {
  if (error instanceof EvalProviderQuotaExhaustedError) {
    return QUOTA_EXHAUSTED;
  }
  return classifyLlmProviderFailure(error)?.kind === "quota_exhausted" ? QUOTA_EXHAUSTED : null;
};

/**
 * `ErrorName: reason, InnermostClass[ (provider <kind>, status <n>, code <c>)]` for a failed case or
 * sample. Built from classes and the provider's machine codes only, so it never carries a prompt,
 * completion, or document content.
 */
export const describeEvalFailure = (error: unknown): string => {
  if (!(error instanceof Error)) {
    return "non-Error value thrown";
  }
  const cause = describeLlmFailureCause(error);
  const provider = classifyLlmProviderFailure(error);
  const providerDetail = provider
    ? ` (provider ${provider.kind}${provider.status === undefined ? "" : `, status ${provider.status}`}${provider.code ? `, code ${provider.code}` : ""})`
    : "";
  return `${error.name}: ${cause.reason}, ${cause.errorClass}${providerDetail}`;
};

/** The single log line that states the verdict. */
export const infrastructureVerdictLine = (failure: EvalInfrastructureFailure, context?: string): string =>
  `${EVAL_INFRASTRUCTURE_MARKER} ${failure.kind}: ${failure.reason}${context ? ` — ${context}` : ""}`;

/**
 * Prints the verdict (and adds it to the job's step summary when running in GitHub Actions) and
 * returns the exit code the run must end with. `context` says what finished or was skipped.
 */
export const reportEvalInfrastructureFailure = (
  failure: EvalInfrastructureFailure,
  write: (line: string) => void,
  context?: string,
): number => {
  const line = infrastructureVerdictLine(failure, context);
  write(line);
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) {
    appendFileSync(summaryPath, `### Infrastructure failure, not a product regression\n\n${failure.reason}${context ? `\n\n${context}` : ""}\n`);
  }
  return EVAL_INFRASTRUCTURE_EXIT_CODE;
};
