import type { RequestedDateRange } from "../../retrieval/public.js";
import { renderPromptTemplate } from "../../../shared/infra/prompts/promptLoader.js";

/**
 * Renders the period the conversation's previous request resolved to as a line that
 * follows today's date in the fused planner's request and the staged interpretation
 * prompt, or an empty string when there is none, so the prompt reads exactly as it
 * did. It names the period, never the request: whether a follow-up keeps it is the
 * model's call under the requestedDateRange rule.
 */
export const renderPriorRequestPeriodSection = (range?: RequestedDateRange): string =>
  range
    ? `\n${renderPromptTemplate("chat/prior-request-period-section.md", { date_from: range.dateFrom, date_to: range.dateTo })}`
    : "";
