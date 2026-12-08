import type { EvalRunStatus } from "../domain/types.js";
import type { BaselineDiff, CaseOutcome } from "./baseline.js";
import type { SuiteAssertionVerdict } from "./scoring.js";
import { stringifyUnknown } from "../../../shared/text/stringifyUnknown.js";

interface SuiteRunSummary {
  total: number;
  pass: number;
  fail: number;
  error: number;
  recorded: number;
  /** Fraction of *scored* (non-`recorded`) cases that passed, in [0, 1]. */
  passRate: number;
}

export interface CaseReport extends CaseOutcome {
  reason: string | null;
  verdicts: SuiteAssertionVerdict[];
  /** Set by the sampled runner: how many times the case ran, and how many passed. */
  samples?: number;
  passCount?: number;
  /** The samples disagreed — the reduced status was not unanimous. */
  flaky?: boolean;
  /**
   * A voice case's elapsed ms to first speech, averaged over its samples. Report-only: nothing
   * gates on it, so run-to-run latency variance never fails the suite the way a behaviour
   * regression does.
   */
  firstSpeechMs?: number;
}

export const summarizeRun = (outcomes: CaseOutcome[]): SuiteRunSummary => {
  const summary: SuiteRunSummary = { total: outcomes.length, pass: 0, fail: 0, error: 0, recorded: 0, passRate: 0 };
  for (const outcome of outcomes) {
    summary[outcome.status] += 1;
  }
  const scored = summary.pass + summary.fail + summary.error;
  summary.passRate = scored === 0 ? 1 : summary.pass / scored;
  return summary;
};

const STATUS_GLYPH: Record<EvalRunStatus, string> = {
  pass: "PASS",
  fail: "FAIL",
  error: "ERR ",
  recorded: "REC ",
};

const describeAssertion = (verdict: SuiteAssertionVerdict): string => {
  const assertion = verdict.assertion as { type: string } & Record<string, unknown>;
  const detail =
    assertion.documentId ??
    assertion.skillName ??
    assertion.routineId ??
    assertion.route ??
    assertion.verdict ??
    assertion.pattern ??
    assertion.stepId ??
    "";
  return detail ? `${assertion.type}(${stringifyUnknown(detail)})` : assertion.type;
};

/**
 * A plain-text report suitable for CI logs. Shows the headline pass rate, the
 * baseline diff (regressions first — that is what the exit code keys on), then a
 * per-case breakdown with the failing assertion reasons so a red run is actionable
 * without re-running anything by hand.
 */
export const formatReport = (
  cases: CaseReport[],
  diff: BaselineDiff,
  summary: SuiteRunSummary,
): string => {
  const lines: string[] = [];
  const pct = (summary.passRate * 100).toFixed(0);
  lines.push(`Conversation-quality suite: ${summary.pass}/${summary.pass + summary.fail + summary.error} scored cases passing (${pct}%).`);
  lines.push(
    `  pass=${summary.pass} fail=${summary.fail} error=${summary.error} recorded=${summary.recorded} total=${summary.total}`,
  );
  lines.push("");

  if (diff.thresholdMismatch) {
    lines.push("BASELINE THRESHOLD MISMATCH — these fail the run:");
    lines.push(
      `  ✗ baseline ${(diff.thresholdMismatch.baseline * 100).toFixed(0)}% → current ${(diff.thresholdMismatch.current * 100).toFixed(0)}%`,
    );
    lines.push("");
  }
  if (diff.regressions.length > 0) {
    lines.push(`REGRESSIONS (${diff.regressions.length}) — these fail the run:`);
    for (const regression of diff.regressions) {
      lines.push(`  ✗ ${regression.caseId} "${regression.name}": ${regression.from} → ${regression.to}`);
    }
    lines.push("");
  }
  if (diff.rateRegressions.length > 0) {
    lines.push(`RATE REGRESSIONS (${diff.rateRegressions.length}) — these fail the run:`);
    for (const regression of diff.rateRegressions) {
      lines.push(
        `  ✗ ${regression.caseId} "${regression.name}": ${(regression.from * 100).toFixed(0)}% → ${(regression.to * 100).toFixed(0)}% pass rate`,
      );
    }
    lines.push("");
  }
  if (diff.judgeRegressions.length > 0) {
    lines.push(`ZERO-TOLERANCE JUDGE REGRESSIONS (${diff.judgeRegressions.length}) — these fail the run:`);
    for (const regression of diff.judgeRegressions) {
      lines.push(
        `  ✗ ${regression.caseId} "${regression.name}": ${(regression.from * 100).toFixed(0)}% → ${(regression.to * 100).toFixed(0)}% judge pass rate`,
      );
    }
    lines.push("");
  }
  if (diff.underSampled.length > 0) {
    lines.push(`UNDER-SAMPLED REGRESSIONS (${diff.underSampled.length}) — these fail the run:`);
    for (const regression of diff.underSampled) {
      lines.push(
        `  ✗ ${regression.caseId} "${regression.name}": ${regression.from} → ${regression.to} (${regression.samples}/${regression.baselineSamples} samples)`,
      );
    }
    lines.push("");
  }
  if (diff.withinTolerance.length > 0) {
    lines.push(`Below the pass bar within sampling noise (${diff.withinTolerance.length}) — these do not fail the run:`);
    for (const entry of diff.withinTolerance) {
      lines.push(
        `  ~ ${entry.caseId} "${entry.name}": ${(entry.from * 100).toFixed(0)}% → ${(entry.to * 100).toFixed(0)}% pass rate`,
      );
    }
    lines.push("");
  }
  if (diff.fixes.length > 0) {
    lines.push(`Fixes (${diff.fixes.length}):`);
    for (const fix of diff.fixes) {
      lines.push(`  ✓ ${fix.caseId} "${fix.name}": ${fix.from} → ${fix.to}`);
    }
    lines.push("");
  }
  if (diff.newCases.length > 0) {
    lines.push(`MISSING BASELINE ENTRIES (${diff.newCases.length}) — these fail the run:`);
    for (const entry of diff.newCases) {
      lines.push(`  ✗ ${entry.caseId} "${entry.name}": observed ${entry.status}`);
    }
    lines.push("");
  }
  if (diff.removed.length > 0) {
    lines.push(`Removed (in baseline, not run): ${diff.removed.join(", ")}`);
  }
  lines.push("");

  const flakyCount = cases.filter((report) => report.flaky).length;
  if (flakyCount > 0) {
    lines.push(`Flaky (samples disagreed): ${cases.filter((report) => report.flaky).map((report) => report.caseId).join(", ")}`);
    lines.push("");
  }

  lines.push("Per-case results:");
  for (const report of cases) {
    const sampleTag =
      report.samples && report.samples > 1
        ? ` (${report.passCount ?? 0}/${report.samples}${report.flaky ? ", flaky" : ""})`
        : "";
    const latencyTag = report.firstSpeechMs === undefined ? "" : ` [first speech ${report.firstSpeechMs}ms]`;
    lines.push(`  [${STATUS_GLYPH[report.status]}] ${report.caseId}${sampleTag}${latencyTag} — ${report.name}`);
    if (report.status !== "pass") {
      const turnError = report.verdicts.find((verdict) => verdict.origin === "turn");
      if (turnError) {
        lines.push(`        · turn error: ${turnError.reason ?? ""}`);
      }
      for (const verdict of report.verdicts) {
        if (verdict.status !== "pass" && verdict.origin !== "turn") {
          lines.push(`        · ${verdict.status}: ${describeAssertion(verdict)} — ${verdict.reason ?? ""}`);
        }
      }
    }
  }

  return lines.join("\n");
};
