/**
 * Live labelled set for attribute classification (#1884): the classifier's prompt, strict schema and
 * parse, against the workspace-default `rewrite`-tier model, over the conversations in
 * `tests/fixtures/context-classification/cases.ts` (Italian, German and English, against attributes
 * defined in each; cases where no option applies, a topic change, a value the classifier cleared
 * when it stopped fitting, and instructions injected into the visitor's message, one with no real
 * question). Each case and the run print the tokens the provider reported.
 *
 *   pnpm run evals:classification                          # one sample per case, gated on the baseline
 *   pnpm run evals:classification -- --samples 3
 *   pnpm run evals:classification -- --case en-injection-only --case en-shipping-tracking --samples 3
 *   pnpm run evals:classification:update-baseline          # re-record the baseline at the nightly's three samples
 *
 * A case passes when every attribute it scores holds an accepted answer; accuracy is the share of
 * cases and of scored attributes that do. A provider that is out of credit ends the run at once with
 * an infrastructure verdict (exit code 75, no baseline comparison) instead of grading cases as
 * regressions. The run exits non-zero when a case the committed baseline
 * (`tests/fixtures/context-classification/baseline.json`) records as passing no longer does, using
 * the conversation-quality suite's baseline rules. The deterministic half runs in unit CI
 * (`tests/unit/eval-suite/context-classification-cases.test.ts`).
 *
 * REQUIREMENTS: the rewrite-tier provider's credentials (LLM_PROVIDER, OPENAI_API_KEY) and the
 * application env (`node --env-file=./.env.evals`). No database: the attributes are the fixture's.
 * A rewrite model that is not mini-class needs `--allow-model <name>`.
 */
// First: Zod 4 gives `.openapi()` only to schemas built after this runs.
import "../src/app/http/openapi/zodOpenApiExtension.js";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { getEnv } from "../src/app/config/env.js";
import { buildLlmRegistry } from "../src/app/server/builders/integrations.js";
import {
  buildBaselineFile,
  diffAgainstBaseline,
  hasBaselineGateFailures,
  isBaselineInitialized,
  parseBaselineFile,
} from "../src/modules/eval/suite/index.js";
import { createLogger } from "../src/shared/observability/logger.js";
import { classificationEvalCases } from "../tests/fixtures/context-classification/cases.js";
import { runClassificationCases } from "../tests/support/classificationEvalRun.js";
import { reportEvalInfrastructureFailure } from "../tests/support/evalInfrastructureFailure.js";
import {
  classificationEvalService,
  classifyEvalCase,
  meteredInference,
  scoreEvalCase,
  type ClassificationEvalTokenUsage,
} from "../tests/support/contextClassificationEval.js";

const BASELINE_PATH = fileURLToPath(new URL("../tests/fixtures/context-classification/baseline.json", import.meta.url));
const PASS_THRESHOLD = 0.6;
/** Model names cheap enough to run on demand without `--allow-model`. */
const MINI_CLASS_MODEL = /mini|nano/u;

const flagValue = (name: string): string | null => {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? (process.argv[index + 1] ?? null) : null;
};

/** Every value a repeatable flag was given. */
const flagValues = (name: string): string[] =>
  process.argv.flatMap((arg, index) => (arg === `--${name}` && process.argv[index + 1] ? [process.argv[index + 1]] : []));

const main = async (): Promise<void> => {
  const samples = Number(flagValue("samples") ?? "1");
  if (!Number.isInteger(samples) || samples < 1) throw new Error("--samples takes a positive integer");
  const updateBaseline = process.argv.includes("--update-baseline");
  const caseIds = flagValues("case");
  if (updateBaseline && caseIds.length > 0) throw new Error("--update-baseline records the whole set, so it cannot be combined with --case");
  const unknown = caseIds.filter((id) => !classificationEvalCases.some((evalCase) => evalCase.id === id));
  if (unknown.length > 0) throw new Error(`No such case: ${unknown.join(", ")}`);
  const selected = caseIds.length === 0 ? classificationEvalCases : classificationEvalCases.filter((evalCase) => caseIds.includes(evalCase.id));

  const logger = createLogger();
  const pipeline = buildLlmRegistry(getEnv(), logger).createRewriteInferencePipeline();
  const { model } = pipeline.metadata;
  if (model !== flagValue("allow-model") && !MINI_CLASS_MODEL.test(model)) {
    throw new Error(`Refusing to run on rewrite model "${model}": live runs use a mini-class model; pass --allow-model ${model} to override.`);
  }
  const usage: ClassificationEvalTokenUsage = { calls: 0, inputTokens: 0, outputTokens: 0 };
  const classifier = classificationEvalService(meteredInference(pipeline, usage));

  const run = await runClassificationCases({
    cases: selected,
    samples,
    passThreshold: PASS_THRESHOLD,
    write: (line) => process.stderr.write(`${line}\n`),
    sample: async (evalCase) => {
      const before = { ...usage };
      const score = scoreEvalCase(evalCase, await classifyEvalCase(classifier, evalCase));
      return { ...score, tokens: `${usage.inputTokens - before.inputTokens} in / ${usage.outputTokens - before.outputTokens} out` };
    },
  });
  const { outcomes, fieldsScored, fieldsCorrect } = run;
  if (run.infrastructure) {
    // Nothing here says how the classifier behaves, so neither recording nor the baseline gate applies.
    process.exitCode = reportEvalInfrastructureFailure(
      run.infrastructure,
      (line) => process.stderr.write(`${line}\n`),
      `${outcomes.length} case(s) finished, ${run.notRun} not run; no baseline comparison made`,
    );
    return;
  }

  const casesPassed = outcomes.filter((outcome) => outcome.status === "pass").length;
  process.stderr.write(
    `\nModel ${model}, ${samples} sample(s): ${casesPassed}/${outcomes.length} cases pass; `
    + `${fieldsCorrect}/${fieldsScored} scored attributes right (${fieldsScored ? Math.round((fieldsCorrect / fieldsScored) * 100) : 0}%).\n`
    + `Tokens: ${usage.inputTokens} in, ${usage.outputTokens} out over ${usage.calls} call(s)`
    + ` (${usage.calls ? Math.round(usage.inputTokens / usage.calls) : 0} in per call on average).\n`,
  );

  if (updateBaseline) {
    writeFileSync(BASELINE_PATH, `${JSON.stringify(buildBaselineFile(outcomes, new Date().toISOString(), PASS_THRESHOLD), null, 2)}\n`);
    process.stderr.write(`Recorded ${BASELINE_PATH}\n`);
    return;
  }
  const baseline = parseBaselineFile(JSON.parse(readFileSync(BASELINE_PATH, "utf8")));
  if (!isBaselineInitialized(baseline)) throw new Error("The classification baseline is empty; record it with --update-baseline");
  const diff = diffAgainstBaseline(outcomes, baseline, { passThreshold: PASS_THRESHOLD });
  for (const regression of diff.regressions) process.stderr.write(`REGRESSED ${regression.caseId}: ${regression.from} -> ${regression.to}\n`);
  for (const fix of diff.fixes) process.stderr.write(`FIXED ${fix.caseId}: ${fix.from} -> ${fix.to}\n`);
  if (hasBaselineGateFailures(diff)) process.exitCode = 1;
};

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
