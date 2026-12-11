import type { EvalLlmJudgePort } from "../services/evalJudge.js";
import type { EvalRunStatus } from "../domain/types.js";
import type { CaseOutcome } from "./baseline.js";
import {
  conversationQualityCaseTurnText,
  ZERO_TOLERANCE_JUDGE_TAG,
  type ConversationQualityCase,
} from "./caseSchema.js";
import type { CaseReport } from "./report.js";
import { EvalProviderQuotaExhaustedError, finishedSoFar } from "./providerQuotaExhausted.js";
import { observeCase, type ConversationQualityRunnerPort } from "./runnerPort.js";
import { scoreObservedOutput, type SuiteAssertionVerdict } from "./scoring.js";

interface RunSampledOptions {
  workspaceId: string;
  /** Grader for `llm_judge` assertions; omit to run the deterministic layer only. */
  judge?: EvalLlmJudgePort;
  /** Number of times to run each case (K). Clamped to >= 1. */
  samples: number;
  /**
   * A case's reduced status is `pass` iff its per-sample pass rate is >= this threshold.
   * Default 1.0 (unanimous) makes the baseline conservative: only a case that passes
   * every sample is recorded as `pass`, so a flaky case can never sit in the baseline as
   * `pass` and later false-regress. Lower it to tolerate known variance.
   */
  passThreshold: number;
  runIdPrefix?: string;
}

/**
 * One scored run of one case. Generic in its verdict type so both committed suites reduce with the
 * same rule: the reduction is arithmetic over statuses and never inspects a verdict.
 */
export interface SampleScore<TVerdict = SuiteAssertionVerdict> {
  status: EvalRunStatus;
  reason: string | null;
  verdicts: TVerdict[];
}

interface SampleReduction<TVerdict = SuiteAssertionVerdict> {
  status: EvalRunStatus;
  passCount: number;
  /** Fraction of *scored* (non-`recorded`) samples that passed, in [0, 1]. */
  passRate: number;
  flaky: boolean;
  reason: string | null;
  verdicts: TVerdict[];
  statusCounts: Record<EvalRunStatus, number>;
}

/**
 * Collapses K per-sample scores into one stable verdict. A case with no assertions is
 * `recorded`. A case where every scored sample errored is `error` — decided first, so no
 * threshold can turn an outage into a pass. Otherwise it is `pass` when its pass rate
 * clears the threshold and `fail` below it. `flaky` means the samples disagreed — the
 * signal that tells you a `pass`/`fail` was not unanimous.
 */
export const reduceSamples = <TVerdict>(
  samples: ReadonlyArray<SampleScore<TVerdict>>,
  passThreshold: number,
): SampleReduction<TVerdict> => {
  const statusCounts: Record<EvalRunStatus, number> = { pass: 0, fail: 0, error: 0, recorded: 0 };
  for (const sample of samples) {
    statusCounts[sample.status] += 1;
  }

  const total = samples.length;
  if (total === 0 || statusCounts.recorded === total) {
    return { status: "recorded", passCount: 0, passRate: 1, flaky: false, reason: null, verdicts: [], statusCounts };
  }

  const scored = total - statusCounts.recorded;
  const passCount = statusCounts.pass;
  const passRate = passCount / scored;

  // An outage is classified before the threshold is applied, never by it. The threshold says how
  // often a case has to pass; it is not a licence to call "every sample errored" a pass, which is
  // exactly what `0 >= 0` did at `--pass-threshold 0`.
  let status: EvalRunStatus;
  if (statusCounts.fail === 0 && statusCounts.pass === 0) {
    status = "error";
  } else if (passRate >= passThreshold) {
    status = "pass";
  } else {
    status = "fail";
  }

  const flaky = passCount > 0 && passCount < scored;
  // Prefer a failing/erroring sample for the report so the reason is actionable.
  const representative =
    samples.find((sample) => sample.status === "fail") ??
    samples.find((sample) => sample.status === "error") ??
    samples.find((sample) => sample.status === "pass") ??
    samples[0];

  return {
    status,
    passCount,
    passRate,
    flaky,
    reason: representative.reason,
    verdicts: representative.verdicts,
    statusCounts,
  };
};

const judgeFailed = (score: SampleScore): boolean =>
  score.verdicts.some((verdict) => verdict.assertion.type === "llm_judge" && verdict.status === "fail");

/**
 * For a case tagged {@link ZERO_TOLERANCE_JUDGE_TAG}: the fraction of scored samples in which no
 * `llm_judge` verdict failed. Only a judge that read the reply and failed it counts; a judge or
 * run error measures nothing about the reply and stays with the case's own pass rate.
 */
const zeroToleranceJudgePassRate = (
  evalCase: ConversationQualityCase,
  scores: readonly SampleScore[],
): number | undefined => {
  if (!evalCase.tags?.includes(ZERO_TOLERANCE_JUDGE_TAG)) {
    return undefined;
  }
  const scored = scores.filter((score) => score.status !== "recorded");
  if (scored.length === 0) {
    return undefined;
  }
  return 1 - scored.filter(judgeFailed).length / scored.length;
};

interface SampledSuiteResult {
  reports: CaseReport[];
  outcomes: CaseOutcome[];
}

/**
 * Runs every case K times and records the reduced (threshold-gated) status. This is the
 * gate-worthy path: sampling both when recording the baseline and when checking against
 * it means only reliably-passing cases are baseline-`pass`, so LLM run-to-run variance
 * stops producing false regressions. Runs are sequential to avoid tripping provider rate
 * limits; a throwing runner degrades that single sample to an `error`.
 */
export const runConversationQualitySuiteSampled = async (
  cases: ConversationQualityCase[],
  runner: ConversationQualityRunnerPort,
  options: RunSampledOptions,
): Promise<SampledSuiteResult> => {
  const samples = Math.max(1, Math.floor(options.samples));
  const reports: CaseReport[] = [];
  const judgeRates = new Map<string, number>();

  for (const evalCase of cases) {
    const sampleScores: SampleScore[] = [];
    const firstSpeechSamples: number[] = [];
    for (let index = 0; index < samples; index += 1) {
      const output = await observeCase(runner, evalCase).catch((error: unknown) => {
        throw error instanceof EvalProviderQuotaExhaustedError ? error.withPartial(finishedSoFar(reports)) : error;
      });
      if (typeof output.voiceTurn?.firstSpeechMs === "number") {
        firstSpeechSamples.push(output.voiceTurn.firstSpeechMs);
      }
      const score = await scoreObservedOutput(evalCase.assertions, output, {
        workspaceId: options.workspaceId,
        question: conversationQualityCaseTurnText(evalCase),
        runId: `${options.runIdPrefix ?? "cq"}:${evalCase.id}:${index}`,
        judge: options.judge,
      });
      sampleScores.push(score);
    }

    const reduced = reduceSamples(sampleScores, options.passThreshold);
    const judgeRate = zeroToleranceJudgePassRate(evalCase, sampleScores);
    if (judgeRate !== undefined) {
      judgeRates.set(evalCase.id, judgeRate);
    }
    const averageFirstSpeechMs = firstSpeechSamples.length === 0
      ? undefined
      : Math.round(firstSpeechSamples.reduce((total, ms) => total + ms, 0) / firstSpeechSamples.length);
    reports.push({
      caseId: evalCase.id,
      name: evalCase.name,
      status: reduced.status,
      reason: reduced.reason,
      verdicts: reduced.verdicts,
      samples,
      passCount: reduced.passCount,
      passRate: reduced.passRate,
      flaky: reduced.flaky,
      ...(averageFirstSpeechMs === undefined ? {} : { firstSpeechMs: averageFirstSpeechMs }),
    });
  }

  const outcomes: CaseOutcome[] = reports.map(({ caseId, name, status, passRate, samples }) => {
    const judgeRate = judgeRates.get(caseId);
    return {
      caseId,
      name,
      status,
      passRate,
      samples,
      ...(judgeRate === undefined ? {} : { zeroToleranceJudgePassRate: judgeRate }),
    };
  });
  return { reports, outcomes };
};
