/**
 * The case loop of `runEmailBehaviourEvals.ts`, apart from the CLI so a test can drive it with a
 * scripted case runner. A provider out of quota ends the loop with the results so far and an
 * infrastructure verdict; the cases it never reached are not reported as failures.
 */
import { evalInfrastructureFailureOf, type EvalInfrastructureFailure } from "./evalInfrastructureFailure.js";
import type { CaseResult, EmailBehaviourCase } from "./emailBehaviourSuite.js";

export interface EmailRunOutcome {
  results: CaseResult[];
  infrastructure: EvalInfrastructureFailure | null;
  /** Case runs (case x sample) that never started. */
  notRun: number;
}

export const runEmailCases = async (input: {
  cases: readonly EmailBehaviourCase[];
  samples: number;
  runCase: (testCase: EmailBehaviourCase, sample: number) => Promise<CaseResult>;
  log: (line: string) => void;
}): Promise<EmailRunOutcome> => {
  const results: CaseResult[] = [];
  const total = input.cases.length * input.samples;
  for (const testCase of input.cases) {
    for (let sample = 1; sample <= input.samples; sample += 1) {
      input.log(`Running ${testCase.id}${input.samples > 1 ? ` (sample ${sample})` : ""}…`);
      let result: CaseResult;
      try {
        result = await input.runCase(testCase, sample);
      } catch (error) {
        const infrastructure = evalInfrastructureFailureOf(error);
        if (!infrastructure) {
          throw error;
        }
        return { results, infrastructure, notRun: total - results.length };
      }
      results.push(input.samples > 1 ? { ...result, id: `${result.id}#${sample}` } : result);
      input.log(`  → ${result.status}${result.error ? `: ${result.error}` : ""}`);
    }
  }
  return { results, infrastructure: null, notRun: 0 };
};
