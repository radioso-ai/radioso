import { randomUUID } from "node:crypto";

import type { ModelCallUsageContext } from "../../../shared/domain/modelCallUsageContext.js";
import type { ModelInferencePipeline } from "../../../shared/infra/llm/modelInferencePipeline.js";
import type { ProviderDispatchRecord } from "../../../shared/infra/llm/providerTypes.js";
import type { AudiencePulseShareSummaryAuditPort } from "../contracts/share.js";
import { parseTopicLabelPrivacyAuditOutput } from "../domain/topicLabelPrivacyAudit.js";
import {
  SHARE_SUMMARY_AUDIT_MAX_OUTPUT_TOKENS,
  SHARE_SUMMARY_AUDIT_MAX_TOTAL_TOKENS,
  SHARE_SUMMARY_AUDIT_RESPONSE_FORMAT,
  buildShareSummaryAuditPrompt,
} from "../services/shareSummaryAuditPrompt.js";

/** Workspace-scoped structured inference, narrowed to what the summary review needs. */
export interface ShareSummaryAuditInferenceFactory {
  create(input: {
    workspaceContext: { workspaceId: string };
    modelCallContext: ModelCallUsageContext;
  }): Promise<ModelInferencePipeline>;
}

const parseVerdict = (text: string): { flagged: boolean } => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("Share summary audit model response was not valid JSON");
  }
  return parseTopicLabelPrivacyAuditOutput(parsed);
};

/**
 * `AudiencePulseShareSummaryAuditPort` over the cheap rewrite-tier model: a narrow binary judgement
 * over one short sentence, the same shape as the census's topic-label audit. Composition chooses
 * the tier by which `inferenceFactory` it passes in.
 */
export class ModelShareSummaryAuditGateway implements AudiencePulseShareSummaryAuditPort {
  constructor(private readonly deps: { inferenceFactory: ShareSummaryAuditInferenceFactory }) {}

  async review(input: { workspaceId: string; text: string }, signal?: AbortSignal): Promise<{ flagged: boolean }> {
    const modelCallContext: ModelCallUsageContext = {
      workspaceId: input.workspaceId,
      surface: "audience_pulse_share",
      operation: "share_summary_privacy_audit",
      attemptKey: randomUUID(),
    };
    const inference = await this.deps.inferenceFactory.create({
      workspaceContext: { workspaceId: input.workspaceId },
      modelCallContext,
    });
    const completion = await inference.complete({
      prompt: buildShareSummaryAuditPrompt(input.text),
      maxInputTokens: SHARE_SUMMARY_AUDIT_MAX_TOTAL_TOKENS,
      maxOutputTokens: SHARE_SUMMARY_AUDIT_MAX_OUTPUT_TOKENS,
      responseFormat: SHARE_SUMMARY_AUDIT_RESPONSE_FORMAT,
      signal,
      operation: modelCallContext,
      dispatchRecord: { dispatched: false } satisfies ProviderDispatchRecord,
      validateResult(result) {
        parseVerdict(result.text);
      },
    });
    return parseVerdict(completion.text);
  }
}
