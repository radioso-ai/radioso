import type { JsonSchemaResponseFormat } from "../../../shared/infra/llm/providerTypes.js";
import { loadPromptTemplate } from "../../../shared/infra/prompts/promptLoader.js";
import { serializeUntrustedInput } from "./untrustedJson.js";

/** One summary is a few hundred characters; the budget is small and bounded by that. */
export const SHARE_SUMMARY_AUDIT_MAX_TOTAL_TOKENS = 1_500;
export const SHARE_SUMMARY_AUDIT_MAX_OUTPUT_TOKENS = 50;

export const SHARE_SUMMARY_AUDIT_RESPONSE_FORMAT: JsonSchemaResponseFormat = {
  type: "json_schema",
  name: "audience_pulse_share_summary_audit",
  strict: true,
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["flagged"],
    properties: {
      flagged: { type: "boolean" },
    },
  },
};

export const buildShareSummaryAuditPrompt = (summary: string): string => {
  const template = loadPromptTemplate("audience-pulse-share-summary-audit.md");
  return `${template}\n\n<summary-input>\n${serializeUntrustedInput({ summary })}\n</summary-input>`;
};
