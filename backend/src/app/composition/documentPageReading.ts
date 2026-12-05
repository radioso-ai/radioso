import { DocumentPageReadingRepository, DocumentPageReadingStage } from "../../modules/documents/composition.js";
import type { UsageEventRecorder } from "../../shared/domain/usageEventRecorder.js";
import type { UsageLimitPolicy } from "../../shared/domain/usageLimitPolicy.js";
import type { LlmCapabilityResolver } from "../../shared/infra/llm/capabilityResolver.js";
import { ContextualStructuredInferenceFactory } from "../../shared/infra/llm/contextualGateways.js";
import { imageInputCapabilityFor } from "../../shared/infra/llm/knownModels.js";
import { ModelDocumentPageReader } from "../../shared/infra/llm/modelDocumentPageReader.js";
import type { Db } from "../../shared/infra/kysely/types.js";
import { errorClassOf } from "../../shared/observability/errorClass.js";
import type { AppLogger } from "../../shared/observability/logger.js";
import type { MetricsRegistry } from "../../shared/observability/metrics/metricsRegistry.js";
import type { TelemetryService } from "../../shared/observability/telemetry/telemetryService.js";

/**
 * The workspace's chat model as `<provider>:<model>` when it reads images, decided without touching
 * keys: the same selection a reading call resolves. A selection that cannot be decided reads as a
 * model that cannot read, so the stage keeps the document's text.
 */
const imageReadingChatModel = (deps: {
  resolver: Pick<LlmCapabilityResolver, "resolveSelection">;
  logger: Pick<AppLogger, "warn">;
}) => async (workspaceId: string): Promise<string | null> => {
  try {
    const selection = await deps.resolver.resolveSelection("chat", { workspaceId });
    return imageInputCapabilityFor(selection.provider, selection.model) === "supported"
      ? `${selection.provider}:${selection.model}`
      : null;
  } catch (error) {
    deps.logger.warn({ workspaceId, errorClass: errorClassOf(error) }, "document_page_reading_model_unresolved");
    return null;
  }
};

/**
 * PDF page reading for the document worker: each selected page drawn and read by the workspace's
 * chat model, its reading kept per page in Postgres, metered against the plan as a page read.
 */
export const createDocumentPageReading = (input: {
  db: Db;
  resolver: Pick<LlmCapabilityResolver, "resolve" | "resolveSelection">;
  usageEventRecorder?: UsageEventRecorder;
  usageLimitPolicy?: Pick<UsageLimitPolicy, "reserveAnswer">;
  metrics?: MetricsRegistry | null;
  telemetry?: Pick<TelemetryService, "emit">;
  logger: AppLogger;
}): DocumentPageReadingStage => new DocumentPageReadingStage({
  reader: new ModelDocumentPageReader({
    inference: new ContextualStructuredInferenceFactory({ resolver: input.resolver }, input.usageEventRecorder),
    resolveModel: imageReadingChatModel({ resolver: input.resolver, logger: input.logger }),
  }),
  store: new DocumentPageReadingRepository(input.db),
  ...(input.usageLimitPolicy ? { usageLimits: input.usageLimitPolicy } : {}),
  ...(input.metrics ? { metrics: input.metrics } : {}),
  ...(input.telemetry ? { telemetry: input.telemetry } : {}),
  logger: input.logger,
});
