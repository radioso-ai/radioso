import type { BackgroundJobContext, BackgroundJobSkipped } from "../../shared/background-jobs/index.js";
import type { MetricsRegistry } from "../../shared/observability/metrics/metricsRegistry.js";
import type { TelemetryService } from "../../shared/observability/telemetry/telemetryService.js";
import { traceOperation } from "../../shared/observability/tracing/operations.js";

/**
 * Logs, metrics, spans and telemetry for onboarding. Every field is an id, a count or an enum: no
 * prompt, completion, page or document text, answer, slot value or email address leaves here.
 */
export interface OnboardingObservability {
  readonly metrics?: Pick<MetricsRegistry, "incrementCounter" | "observeHistogram"> | null;
  readonly telemetry?: Pick<TelemetryService, "emit"> | null;
  readonly logger?: { warn(payload: Record<string, unknown>, message: string): void } | null;
}

/** Why a job ran to completion without doing its work. */
export type OnboardingSkipReason =
  | "brief_gone"
  | "source_gone"
  | "not_ready"
  | "already_done"
  | "stale_question"
  | "stale_answer"
  | "stale_conversation"
  | "limited_by_plan"
  | "usage_limit"
  | "turn_cap";

export type OnboardingJobResult = { readonly outcome: "completed" } | { readonly outcome: "skipped"; readonly reason: OnboardingSkipReason };

export const completed: OnboardingJobResult = { outcome: "completed" };
export const skipped = (reason: OnboardingSkipReason): OnboardingJobResult => ({ outcome: "skipped", reason });

/** Runs one onboarding job under its span, counting it and reporting how it ended. */
export const runOnboardingJob = async (
  observability: OnboardingObservability,
  job: { readonly kind: string; readonly workspaceId: string; readonly briefId: string },
  context: Pick<BackgroundJobContext, "attempt">,
  run: () => Promise<OnboardingJobResult>,
): Promise<BackgroundJobSkipped | void> => {
  const startedAt = Date.now();
  const finish = (outcome: string, reason: string | null) => {
    const durationMs = Date.now() - startedAt;
    observability.metrics?.incrementCounter("onboarding_jobs_total", {
      help: "Onboarding jobs by kind and how they ended.",
      labels: { job: job.kind, outcome },
    });
    observability.metrics?.observeHistogram("onboarding_job_duration_seconds", {
      help: "How long onboarding jobs ran, by kind.",
      labels: { job: job.kind },
      value: durationMs / 1000,
      buckets: [0.1, 0.5, 1, 2, 5, 10, 30, 60, 120, 180],
    });
    void observability.telemetry?.emit({
      eventType: "onboarding.job_finished",
      correlation: { workspaceId: job.workspaceId },
      metrics: { durationMs },
      metadata: { briefId: job.briefId, jobKind: job.kind, outcome, reason, attempt: context.attempt },
    }).catch(() => undefined);
  };
  return traceOperation({
    name: "onboarding.job",
    attributes: { "radioso.workspace_id": job.workspaceId, "radioso.onboarding.brief_id": job.briefId, "radioso.onboarding.job": job.kind, "radioso.onboarding.attempt": context.attempt },
    resultAttributes: (result) => ({ "radioso.onboarding.outcome": result ? `skipped:${result.skipped}` : "completed" }),
    run: async () => {
      let result: OnboardingJobResult;
      try {
        result = await run();
      } catch (error) {
        finish("failed", null);
        observability.logger?.warn(
          { workspaceId: job.workspaceId, briefId: job.briefId, job: job.kind, attempt: context.attempt, errorClass: error instanceof Error ? error.name : typeof error },
          "Onboarding job failed",
        );
        throw error;
      }
      if (result.outcome === "skipped") {
        finish("skipped", result.reason);
        return { skipped: result.reason };
      }
      finish("completed", null);
      return undefined;
    },
  });
};

/** URLs a job left out of the slot it writes for running past `SLOT_URL_MAX_LENGTH`; counted, never logged. */
export const countDroppedUrls = (observability: OnboardingObservability, input: { readonly job: string; readonly count: number }): void => {
  if (input.count === 0) return;
  observability.metrics?.incrementCounter("onboarding_urls_dropped_total", {
    help: "URLs onboarding left out of a slot for running past its length limit, by job.",
    labels: { job: input.job },
    value: input.count,
  });
};

/** A model call that failed or answered out of shape, logged by class; the job carries on without it. */
export const logModelFailure = (
  observability: OnboardingObservability,
  input: { readonly workspaceId: string; readonly briefId: string; readonly job: string; readonly failure: "model_failed" | "invalid_output"; readonly error?: unknown },
): void => {
  observability.metrics?.incrementCounter("onboarding_model_failures_total", {
    help: "Onboarding model calls that failed or answered out of shape, by job.",
    labels: { job: input.job, failure: input.failure },
  });
  observability.logger?.warn(
    {
      workspaceId: input.workspaceId,
      briefId: input.briefId,
      job: input.job,
      failure: input.failure,
      ...(input.error === undefined ? {} : { errorClass: input.error instanceof Error ? input.error.name : typeof input.error }),
    },
    "Onboarding model call gave no usable answer",
  );
};
