/**
 * The sampling loop of `runClassificationEvals.ts`, apart from the CLI so a test can drive it with a
 * scripted classifier. A sample that throws is an `ERROR` line carrying its failure class; a provider
 * out of quota ends the run at once as an infrastructure failure, with the cases that finished.
 */
import type { CaseOutcome } from "../../src/modules/eval/suite/index.js";
import type { ClassificationEvalCase } from "../fixtures/context-classification/cases.js";
import { describeEvalFailure, evalInfrastructureFailureOf, type EvalInfrastructureFailure } from "./evalInfrastructureFailure.js";

interface ScoredSample {
  passed: boolean;
  /** Tokens the sample used, as the line shows them ("12 in / 3 out"). */
  tokens: string;
  fields: readonly { name: string; correct: boolean; expected: unknown; observed: unknown }[];
}

export interface ClassificationRunOutcome {
  outcomes: CaseOutcome[];
  fieldsScored: number;
  fieldsCorrect: number;
  /** Set when the provider's quota ran out; `outcomes` then holds only the cases that finished. */
  infrastructure: EvalInfrastructureFailure | null;
  /** Cases skipped because the run stopped. */
  notRun: number;
}

export const runClassificationCases = async (input: {
  cases: readonly ClassificationEvalCase[];
  samples: number;
  passThreshold: number;
  sample: (evalCase: ClassificationEvalCase) => Promise<ScoredSample>;
  write: (line: string) => void;
}): Promise<ClassificationRunOutcome> => {
  const outcomes: CaseOutcome[] = [];
  let fieldsScored = 0;
  let fieldsCorrect = 0;
  for (const [caseIndex, evalCase] of input.cases.entries()) {
    let passes = 0;
    let errored = false;
    for (let sample = 0; sample < input.samples; sample += 1) {
      try {
        const score = await input.sample(evalCase);
        passes += score.passed ? 1 : 0;
        fieldsScored += score.fields.length;
        fieldsCorrect += score.fields.filter((field) => field.correct).length;
        const misses = score.fields.filter((field) => !field.correct)
          .map((field) => `${field.name}: expected ${JSON.stringify(field.expected)}, got ${JSON.stringify(field.observed)}`);
        input.write(`${score.passed ? "PASS" : "FAIL"} ${evalCase.id} [${evalCase.language}${evalCase.tags.length ? ` ${evalCase.tags.join(",")}` : ""}] (${score.tokens} tokens)${misses.length ? ` — ${misses.join("; ")}` : ""}`);
      } catch (error) {
        const infrastructure = evalInfrastructureFailureOf(error);
        if (infrastructure) {
          return { outcomes, fieldsScored, fieldsCorrect, infrastructure, notRun: input.cases.length - caseIndex };
        }
        errored = true;
        input.write(`ERROR ${evalCase.id}: ${describeEvalFailure(error)}`);
      }
    }
    const passRate = passes / input.samples;
    outcomes.push({
      caseId: evalCase.id,
      name: evalCase.id,
      status: errored && passes === 0 ? "error" : passRate >= input.passThreshold ? "pass" : "fail",
      passRate,
      samples: input.samples,
    });
  }
  return { outcomes, fieldsScored, fieldsCorrect, infrastructure: null, notRun: 0 };
};
