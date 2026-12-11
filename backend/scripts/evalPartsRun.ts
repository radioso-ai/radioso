/**
 * Runs the conversation-quality suite's corpus parts one after another so a part that crashes, or a
 * provider that runs out of quota, does not discard the parts already finished. `runEvals.ts` reports
 * what finished and then the failure, instead of printing nothing.
 */
import { EvalProviderQuotaExhaustedError, type PartialSuiteResult } from "../src/modules/eval/suite/index.js";
import { describeEvalFailure, evalInfrastructureFailureOf, type EvalInfrastructureFailure } from "../tests/support/evalInfrastructureFailure.js";

export interface InterruptedRun {
  error: unknown;
  /** Set when the failure is the environment's (provider quota), not the product's. */
  infrastructure: EvalInfrastructureFailure | null;
  /** Parts that never started. */
  partsNotRun: number;
}

export interface PartsRun {
  /** Every part that finished, plus the cases a part finished before it was interrupted. */
  finished: PartialSuiteResult[];
  interrupted: InterruptedRun | null;
}

export const runPartsKeepingFinished = async (parts: readonly (() => Promise<PartialSuiteResult>)[]): Promise<PartsRun> => {
  const finished: PartialSuiteResult[] = [];
  for (const [index, part] of parts.entries()) {
    try {
      finished.push(await part());
    } catch (error) {
      if (error instanceof EvalProviderQuotaExhaustedError && error.partial) {
        finished.push(error.partial);
      }
      return {
        finished,
        interrupted: { error, infrastructure: evalInfrastructureFailureOf(error), partsNotRun: parts.length - index - 1 },
      };
    }
  }
  return { finished, interrupted: null };
};

/** What finished before the run stopped: the counts, and the cases that did not pass. */
export const formatFinishedBeforeStop = (finished: readonly PartialSuiteResult[], interrupted: InterruptedRun): string[] => {
  const reports = finished.flatMap((part) => part.reports);
  const count = (status: string): number => reports.filter((report) => report.status === status).length;
  return [
    `The run stopped early (${describeEvalFailure(interrupted.error)}); ${interrupted.partsNotRun} later part(s) did not run.`,
    `Finished before it stopped: ${reports.length} case(s), ${count("pass")} pass, ${count("fail")} fail, ${count("error")} error. No baseline comparison was made.`,
    ...reports.filter((report) => report.status !== "pass").map((report) => `  ${report.status} ${report.caseId}`),
  ];
};
