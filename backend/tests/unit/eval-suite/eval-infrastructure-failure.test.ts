import { readFileSync } from "node:fs";

import OpenAI from "openai";
import { describe, expect, it, vi } from "vitest";

import { failedIngestError, failedJobCodeReader } from "../../support/documentIngestQuota.js";

import { EvalProviderQuotaExhaustedError, runConversationQualitySuite, runConversationQualitySuiteSampled, type ConversationQualityCase } from "../../../src/modules/eval/suite/index.js";
import { ProviderHttpError } from "../../../src/shared/infra/llm/providerErrors.js";
import { classificationEvalCases } from "../../fixtures/context-classification/cases.js";
import { runClassificationCases } from "../../support/classificationEvalRun.js";
import {
  describeEvalFailure,
  EVAL_INFRASTRUCTURE_EXIT_CODE,
  EVAL_INFRASTRUCTURE_MARKER,
  evalInfrastructureFailureOf,
  reportEvalInfrastructureFailure,
} from "../../support/evalInfrastructureFailure.js";
import { formatFinishedBeforeStop, runPartsKeepingFinished } from "../../../scripts/evalPartsRun.js";

const providerError = (code: string, status = 429): ProviderHttpError =>
  new ProviderHttpError({ provider: "OpenAI", operation: "responses", status, bodyJson: { error: { code, message: "private prompt text" } } });

/** A wrapper like a turn-level failure: a plain Error whose cause is the provider error. */
const wrapped = (cause: unknown): Error => new Error("RoutineActivationFailure", { cause });

const caseOf = (id: string): ConversationQualityCase => ({
  id,
  name: id,
  query: "hi",
  assertions: [{ type: "turn_route", route: "direct" }],
});

describe("evalInfrastructureFailureOf", () => {
  it("recognises quota exhaustion from the typed classification, even under a wrapper", () => {
    expect(evalInfrastructureFailureOf(providerError("credit_balance_exhausted"))?.kind).toBe("provider_quota_exhausted");
    expect(evalInfrastructureFailureOf(wrapped(providerError("insufficient_quota")))?.kind).toBe("provider_quota_exhausted");
    expect(evalInfrastructureFailureOf(new EvalProviderQuotaExhaustedError())?.kind).toBe("provider_quota_exhausted");
  });

  it("leaves a rate limit, a plain error and a non-provider status alone", () => {
    expect(evalInfrastructureFailureOf(providerError("rate_limit_exceeded"))).toBeNull();
    expect(evalInfrastructureFailureOf(new Error("insufficient_quota"))).toBeNull();
    expect(evalInfrastructureFailureOf(Object.assign(new Error("db"), { status: 429, code: "insufficient_quota" }))).toBeNull();
  });
});

describe("failedIngestError", () => {
  it("reads the failed job's typed code, not the failure text", async () => {
    const quota = await failedIngestError(async () => [null, "provider_quota_exhausted"], "d", "insufficient_quota in the text");
    expect(quota).toBeInstanceOf(EvalProviderQuotaExhaustedError);
    const other = await failedIngestError(async () => [null], "d", "provider_quota_exhausted in the text");
    expect(other).not.toBeInstanceOf(EvalProviderQuotaExhaustedError);
    expect(other.message).toContain("in the text");
  });

  it("reads the code through a database reader scoped to the workspace and document", async () => {
    const rows = [{ last_error_code: "provider_quota_exhausted" }];
    const wheres: unknown[][] = [];
    const chain: Record<string, unknown> = {};
    chain.selectFrom = () => chain;
    chain.select = () => chain;
    chain.where = (...args: unknown[]) => { wheres.push(args); return chain; };
    chain.execute = async () => rows;
    expect(await failedJobCodeReader(chain as never, "w1")("d1")).toEqual(["provider_quota_exhausted"]);
    expect(wheres).toEqual(expect.arrayContaining([["workspace_id", "=", "w1"], ["document_id", "=", "d1"], ["status", "=", "failed"]]));
  });
});

describe("a real OpenAI SDK error", () => {
  it("is infrastructure for insufficient_quota and not for a rate limit", () => {
    const quota = new OpenAI.RateLimitError(429, { code: "insufficient_quota" }, "private prompt text", new Headers());
    const rate = new OpenAI.RateLimitError(429, { code: "rate_limit_exceeded" }, "private prompt text", new Headers());
    expect(evalInfrastructureFailureOf(wrapped(quota))?.kind).toBe("provider_quota_exhausted");
    expect(evalInfrastructureFailureOf(rate)).toBeNull();
    expect(describeEvalFailure(wrapped(quota))).toContain("provider quota_exhausted, status 429, code insufficient_quota");
  });
});

describe("the nightly workflows", () => {
  const INFRASTRUCTURE_STEP_PREFIX = /INFRASTRUCTURE_STEP_PREFIX = '([^']+)'/u.exec(
    readFileSync(new URL("../../../../scripts/automation/failure-issues.mjs", import.meta.url), "utf8"),
  )?.[1] ?? "";
  const read = (name: string): string => readFileSync(new URL(`../../../../.github/workflows/${name}`, import.meta.url), "utf8");

  it.each([
    ["conversation-quality-evals.yml", ["steps.suite.outputs.infrastructure == 'true'", "steps.classification.outputs.infrastructure == 'true'"]],
    ["email-behaviour-evals.yml", ["steps.suite.outputs.infrastructure == 'true'"]],
  ])("%s ends a quota-exhausted run on the step Failure Issues recognises", (file, conditions) => {
    const text = read(file);
    const stepName = text.match(/- name: "(Infrastructure failure:[^"]*)"/u)?.[1];
    expect(INFRASTRUCTURE_STEP_PREFIX).not.toBe("");
    expect(stepName?.startsWith(INFRASTRUCTURE_STEP_PREFIX)).toBe(true);
    const step = text.slice(text.indexOf(`- name: "${stepName}"`));
    for (const condition of conditions) {
      expect(step).toContain(condition);
    }
    expect(text).toContain(`exit "$code"`);
    expect(text).toContain("-eq 75");
  });
});

describe("describeEvalFailure", () => {
  it("names the class, the provider kind, status and code, and never the message", () => {
    const line = describeEvalFailure(wrapped(providerError("credit_balance_exhausted")));
    expect(line).toContain("provider quota_exhausted, status 429, code credit_balance_exhausted");
    expect(line).not.toContain("private prompt text");
    expect(line).not.toBe("Error");
  });
});

describe("reportEvalInfrastructureFailure", () => {
  it("writes one marker line and returns the documented exit code", () => {
    const lines: string[] = [];
    const failure = evalInfrastructureFailureOf(new EvalProviderQuotaExhaustedError());
    expect(failure).not.toBeNull();
    const code = reportEvalInfrastructureFailure(failure!, (line) => lines.push(line), "3 finished");
    expect(code).toBe(EVAL_INFRASTRUCTURE_EXIT_CODE);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(new RegExp(`^${EVAL_INFRASTRUCTURE_MARKER} provider_quota_exhausted: infrastructure: model provider quota exhausted`, "u"));
    expect(lines[0]).toContain("3 finished");
  });
});

describe("the conversation-quality suite", () => {
  const quotaAfter = (okCases: number) => {
    let calls = 0;
    return {
      run: vi.fn(async () => {
        calls += 1;
        if (calls > okCases) throw wrapped(providerError("credit_balance_exhausted"));
        return { answer: "x", retrievedChunks: [] };
      }),
    };
  };

  it("stops on the first quota failure and hands back the finished cases (sampled)", async () => {
    const runner = quotaAfter(1);
    const error = await runConversationQualitySuiteSampled([caseOf("a"), caseOf("b"), caseOf("c")], runner, {
      workspaceId: "w",
      samples: 1,
      passThreshold: 0.6,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EvalProviderQuotaExhaustedError);
    expect((error as EvalProviderQuotaExhaustedError).partial?.reports.map((report) => report.caseId)).toEqual(["a"]);
    expect(runner.run).toHaveBeenCalledTimes(2);
  });

  it("stops on the first quota failure (unsampled)", async () => {
    const runner = quotaAfter(0);
    const error = await runConversationQualitySuite([caseOf("a"), caseOf("b")], runner, { workspaceId: "w" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EvalProviderQuotaExhaustedError);
    expect(runner.run).toHaveBeenCalledTimes(1);
  });

  it("still degrades an ordinary runner failure to that case's error", async () => {
    const runner = { run: vi.fn(async () => { throw new Error("boom"); }) };
    const result = await runConversationQualitySuite([caseOf("a")], runner, { workspaceId: "w" });
    expect(result.reports[0].status).toBe("error");
  });
});

describe("runPartsKeepingFinished", () => {
  const part = (id: string) => async () => ({
    reports: [{ caseId: id, name: id, status: "pass" as const, reason: "ok", verdicts: [] }],
    outcomes: [{ caseId: id, name: id, status: "pass" as const }],
  });

  it("keeps earlier parts when a later part's corpus ingest ran out of provider quota, and calls it infrastructure", async () => {
    const run = await runPartsKeepingFinished([
      part("a"),
      async () => { throw await failedIngestError(async () => ["provider_quota_exhausted"], "d", "Document d failed processing: unknown"); },
      part("c"),
    ]);
    expect(run.finished.flatMap((p) => p.reports.map((r) => r.caseId))).toEqual(["a"]);
    expect(run.interrupted?.infrastructure?.kind).toBe("provider_quota_exhausted");
    expect(run.interrupted?.partsNotRun).toBe(1);
  });

  it("keeps earlier parts when a later one crashes for its own reason, and does not call it infrastructure", async () => {
    const run = await runPartsKeepingFinished([
      part("a"),
      async () => { throw await failedIngestError(async () => ["parse_failed", null], "d", "Document d failed processing: unknown"); },
      part("c"),
    ]);
    expect(run.finished.flatMap((p) => p.reports.map((r) => r.caseId))).toEqual(["a"]);
    expect(run.interrupted?.infrastructure).toBeNull();
    expect(run.interrupted?.partsNotRun).toBe(1);
    expect(formatFinishedBeforeStop(run.finished, run.interrupted!).join("\n")).toContain("1 case(s), 1 pass");
  });

  it("keeps the cases a part finished before quota ran out, and returns the verdict", async () => {
    const quota = async () => {
      throw new EvalProviderQuotaExhaustedError().withPartial({
        reports: [{ caseId: "b1", name: "b1", status: "fail", reason: "no", verdicts: [] }],
        outcomes: [{ caseId: "b1", name: "b1", status: "fail" }],
      });
    };
    const run = await runPartsKeepingFinished([part("a"), quota, part("c")]);
    expect(run.finished.flatMap((p) => p.reports.map((r) => r.caseId))).toEqual(["a", "b1"]);
    expect(run.interrupted?.infrastructure?.kind).toBe("provider_quota_exhausted");
    expect(formatFinishedBeforeStop(run.finished, run.interrupted!).join("\n")).toContain("fail b1");
  });

  it("returns no interruption when every part finishes", async () => {
    expect((await runPartsKeepingFinished([part("a")])).interrupted).toBeNull();
  });
});

describe("the classification run", () => {
  const cases = classificationEvalCases.slice(0, 3);
  const passing = { passed: true, tokens: "1 in / 1 out", fields: [] };

  it("stops on quota exhaustion without grading any case, and reports what finished", async () => {
    const lines: string[] = [];
    let calls = 0;
    const run = await runClassificationCases({
      cases,
      samples: 3,
      passThreshold: 0.6,
      write: (line) => lines.push(line),
      sample: async () => {
        calls += 1;
        if (calls > 3) throw wrapped(providerError("credit_balance_exhausted"));
        return passing;
      },
    });
    expect(run.infrastructure?.kind).toBe("provider_quota_exhausted");
    expect(run.outcomes.map((outcome) => outcome.caseId)).toEqual([cases[0].id]);
    expect(run.notRun).toBe(2);
    expect(calls).toBe(4);
    expect(lines.some((line) => line.startsWith("ERROR"))).toBe(false);
  });

  it("prints the failure class on an ordinary error and grades the case as error", async () => {
    const lines: string[] = [];
    const run = await runClassificationCases({
      cases: cases.slice(0, 1),
      samples: 1,
      passThreshold: 0.6,
      write: (line) => lines.push(line),
      sample: async () => { throw wrapped(providerError("rate_limit_exceeded")); },
    });
    expect(run.infrastructure).toBeNull();
    expect(run.outcomes[0].status).toBe("error");
    expect(lines[0]).toMatch(/^ERROR .+: Error: provider_error, ProviderHttpError \(provider rate_limited, status 429/u);
  });
});
