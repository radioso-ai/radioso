import type { MessageRecord } from "../../../db/repositories/messageRepository.js";
import { type Clock, formatPromptDate, systemClock } from "../../../shared/domain/clock.js";
import { loadPromptTemplate, renderPromptTemplate } from "../../../shared/infra/prompts/promptLoader.js";
import type { ResponseIdentity } from "../../../shared/domain/responseIdentity.js";
import type { FinalPromptContext, ResponseLanguagePolicy } from "../domain/retrievalPipelineTypes.js";
import type { RequestedDateRange } from "../domain/temporal/requestedDateRange.js";
import { resolveContextSourceUrl } from "../domain/contextSourceUrl.js";
import { type AnswerLayout, DEFAULT_QUESTION_SHAPE_LAYOUT } from "../domain/answerLayout.js";
import { renderPromptAttributeLine } from "./searchTextRenderer.js";
import { SharedAnswerInstructionBuilder } from "./sharedAnswerInstructionBuilder.js";

const ANSWER_LAYOUT_TEMPLATES: Record<AnswerLayout, string> = {
  written: "retrieval/answer-layout-written.md",
  procedure: "retrieval/answer-layout-procedure.md",
  procedure_without_tables: "retrieval/answer-layout-procedure-without-tables.md",
  spoken: "retrieval/answer-layout-spoken.md",
};

export interface PromptBuildResult {
  systemPrompt: string;
  prompt: string;
  citations: Array<{ documentId: string; chunkId: string; title: string }>;
}

export class PromptBuilder {
  constructor(
    private readonly sharedAnswerInstructionBuilder = new SharedAnswerInstructionBuilder(),
    private readonly clock: Clock = systemClock,
  ) {}

  build(input: {
    query: string;
    retrievalQuery?: string;
    history: MessageRecord[];
    contexts: FinalPromptContext[];
    /** The period the question asks about, when the rewrite resolved one. */
    requestedDateRange?: RequestedDateRange;
    /** The zone today's date is read in. */
    timeZone: string;
    /** How the answer is laid out; the written layout when absent. */
    answerLayout?: AnswerLayout;
    settings: {
      responseIdentity?: ResponseIdentity | null;
      customInstruction?: string;
      responseLanguagePolicy?: ResponseLanguagePolicy;
      responseLanguage?: string;
    };
  }): PromptBuildResult {
    const historySection = input.history
      .map((message) => `${message.role.toUpperCase()}: ${message.content}`)
      .join("\n");
    const contextsSection = input.contexts
      .map((context, index) => {
        // Sanitize to prevent prompt injection via newlines or control characters.
        const rawSourceUrl = resolveContextSourceUrl(context.metadata) ?? "";
        const sanitizedSourceUrl = rawSourceUrl.replace(/[\n\r\t\x00-\x1f]/g, "").slice(0, 2048);
        // Bounded and folded onto one line; context selection already charged it to the passage.
        const attributeLine = renderPromptAttributeLine(context.metadata);
        const metadataLines = [
          sanitizedSourceUrl ? `Source: ${sanitizedSourceUrl}` : "",
          attributeLine,
        ].filter((line) => line.length > 0);
        const metadataSection = metadataLines.length > 0 ? `${metadataLines.join("\n")}\n` : "";
        return `Result ${index + 1} (${context.title}): ${metadataSection}${context.content}`;
      })
      .join("\n\n");
    const answerInstructionBlocks = this.sharedAnswerInstructionBuilder.build({
      responseIdentity: input.settings.responseIdentity,
      customInstruction: input.settings.customInstruction,
      responseLanguagePolicy: input.settings.responseLanguagePolicy,
      responseLanguage: input.settings.responseLanguage,
    });

    return {
      systemPrompt: renderPromptTemplate("retrieval/answer.md", {
        response_identity_block: answerInstructionBlocks.responseIdentityBlock
          ? `${answerInstructionBlocks.responseIdentityBlock}\n`
          : "",
        custom_instruction_block: answerInstructionBlocks.customInstructionBlock
          ? `${answerInstructionBlocks.customInstructionBlock}\n`
          : "",
        conversation_mode_instruction_block: "",
        response_language_instruction: answerInstructionBlocks.responseLanguageInstruction,
        today: formatPromptDate(this.clock(), input.timeZone),
        // A loaded template drops its trailing newline; the layout's last rule ends its own line.
        layout_block: `${loadPromptTemplate(ANSWER_LAYOUT_TEMPLATES[input.answerLayout ?? DEFAULT_QUESTION_SHAPE_LAYOUT])}\n`,
        // The grounded answer prompt answers or declines inline; it carries only the
        // compact guard-case essentials. The full decline ruleset stays scoped to the
        // dedicated focused-miss path (#863 split-by-turn-type).
        decline_rules: loadPromptTemplate("chat/grounded-inline-decline.md"),
        // The one rule every reply that can answer a request to write the user's message carries,
        // so no reply's own action guidance (here, offering information instead) reaches it.
        message_writing_rule: loadPromptTemplate("chat/message-writing-rule.md"),
      }),
      prompt: renderPromptTemplate("retrieval/answer-user.md", {
        history_section: historySection || "No prior history",
        contexts_section: contextsSection || "No retrieved context",
        original_query: input.query,
        query: input.query,
        retrieval_query: input.retrievalQuery ?? input.query,
        // Per-turn, so it renders in the request and leaves the standing instructions, and
        // their reusable prefix, unchanged.
        requested_period_section: input.requestedDateRange
          ? `${renderPromptTemplate("retrieval/answer-requested-period.md", {
              period: formatRequestedPeriod(input.requestedDateRange),
            })}

`
          : "",
      }),
      citations: input.contexts.map((context) => ({
        documentId: context.documentId,
        chunkId: context.chunkId,
        title: context.title,
      })),
    };
  }
}

// "2026-10-24 (Saturday) to 2026-10-25 (Sunday)", or the one day for a single-day period. The
// range's dates are calendar dates already, so each is read at its own UTC midnight.
const formatRequestedPeriod = (range: RequestedDateRange): string => {
  const day = (date: string) => formatPromptDate(new Date(`${date}T00:00:00.000Z`));
  return range.dateFrom === range.dateTo ? day(range.dateFrom) : `${day(range.dateFrom)} to ${day(range.dateTo)}`;
};
