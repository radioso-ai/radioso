import { DocumentParserError } from "@radioso/document-parser";

import { AppError } from "../../../shared/domain/errors.js";
import { classifyLlmProviderFailure } from "../../../shared/infra/llm/llmProviderFailureClassification.js";

/** Code for a provider account out of credit: it does not clear with retries, and tells an operator what to fix. */
export const PROVIDER_QUOTA_EXHAUSTED_CODE = "provider_quota_exhausted";

/**
 * An application error's own code, a parser refusal's code (`empty_content` for a file with no text
 * layer, `invalid_archive`, ...), else the typed provider classification's code; null when none applies.
 */
export const jobFailureCode = (error: unknown): string | null => {
  if (error instanceof AppError) return error.code;
  if (error instanceof DocumentParserError) return error.code;
  return classifyLlmProviderFailure(error)?.kind === "quota_exhausted" ? PROVIDER_QUOTA_EXHAUSTED_CODE : null;
};
