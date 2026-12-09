import type { ConnectorReplyDraft, ConnectorTurnFacts } from "@radioso/connector-api";
import { z } from "zod";

import type { JsonSchemaResponseFormat } from "../../../../shared/infra/llm/providerTypes.js";
import { traceOperation } from "../../../../shared/observability/tracing/operations.js";
import {
  ASK_KINDS,
  ASK_REPLIES,
  decideCompleteness,
  type CompletenessDecision,
  type JudgedAsk,
} from "./emailCompletenessDecision.js";
import {
  askStructured,
  boundText,
  errorName,
  promptWithInput,
  readRevision,
  subjectIds,
  type EmailReviewCheckDependencies,
  type EmailReviewSubject,
} from "./emailReviewChecks.js";

/**
 * Whether a reply answers everything the customer asked: what code decides on the per-ask verdict
 * `email-reply-completeness.md` returns, or `unavailable` when no verdict could be had. Only
 * `complete` lets a reply publish.
 */
export type ReplyCompleteness = CompletenessDecision["completeness"] | "unavailable";

export interface ReplyCompletenessResult {
  completeness: ReplyCompleteness;
  /** How many of the customer's asks the reply leaves unanswered; null when no verdict was had. */
  unansweredAsks: number | null;
}

/** The passages a review turn drew on, as the host recorded them on its draft. */
export interface EmailReviewGroundingReader {
  passagesFor(input: { workspaceId: string; draft: ConnectorReplyDraft }): Promise<readonly { title: string; text: string }[]>;
}

export interface EmailReplyCompletenessPort {
  /**
   * Whether `draft` answers everything the revision's customer mail asks. Never throws: a failure,
   * a timeout or nothing to judge is `unavailable`, which holds the reply.
   */
  assess(input: EmailReviewSubject & { draft: ConnectorReplyDraft }): Promise<ReplyCompletenessResult>;
}

const PROMPT = "email-reply-completeness.md";
const INPUT_TAG = "email-reply-completeness-input";
/** The passages the model sees at most, most relevant first as the turn ranked them. */
const MAX_PASSAGES = 12;
/**
 * Everything one check reads, in characters: the customer's unanswered mail and the candidate reply,
 * both whole, then as many of the turn's passages as fit in what is left. A reply that cannot be
 * read whole beside the mail it answers gets no verdict, rather than one about part of what it says.
 */
const INPUT_CHARS_BUDGET = 64_000;
/**
 * A schema bound on the asks one verdict lists, not a product limit. A list that fills it may have
 * left asks out, so it is no verdict.
 */
const MAX_ASKS = 20;
/** Room for the low hidden reasoning and a list of asks, past the one-enum default of the other check. */
const MAX_OUTPUT_TOKENS = 2_048;

const RESPONSE_FORMAT: JsonSchemaResponseFormat = {
  type: "json_schema",
  name: "email_reply_completeness",
  strict: true,
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["asks"],
    properties: {
      asks: {
        type: "array",
        maxItems: MAX_ASKS,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["ask", "kind", "business_step_first", "reply"],
          properties: {
            ask: { type: "string" },
            kind: { type: "string", enum: [...ASK_KINDS] },
            business_step_first: { type: "boolean" },
            reply: { type: "string", enum: [...ASK_REPLIES] },
          },
        },
      },
    },
  },
};

/** The model's per-ask verdict. `ask` names the ask for the model's own reference; it is dropped here and never logged. */
const verdictSchema = z.object({
  asks: z.array(z.object({
    ask: z.string(),
    kind: z.enum(ASK_KINDS),
    business_step_first: z.boolean(),
    reply: z.enum(ASK_REPLIES),
  }).strict()),
}).strict();

/** A verdict that lists as many asks as the schema allows: it may have left some out, so it is no verdict. */
class EmailCompletenessAsksAtBound extends Error {
  override name = "EmailCompletenessAsksAtBound";
}

const judgedAsksOf = (value: unknown): JudgedAsk[] => {
  const { asks } = verdictSchema.parse(value);
  if (asks.length >= MAX_ASKS) throw new EmailCompletenessAsksAtBound();
  return asks.map((ask) => ({ kind: ask.kind, businessStepFirst: ask.business_step_first, reply: ask.reply }));
};

/** The check's result with the per-ask decision behind it, for the trace; null asks when no verdict was had. */
type CheckedCompleteness = ReplyCompletenessResult & { asks: CompletenessDecision["asks"] | null };

const UNAVAILABLE: CheckedCompleteness = { completeness: "unavailable", unansweredAsks: null, asks: null };

/** The coverage a held reply shows for an incomplete verdict, so a teammate reads why it waits. */
const COVERAGE_OF_INCOMPLETE: Record<Exclude<ReplyCompleteness, "complete">, ConnectorTurnFacts["coverage"]> = {
  partial: "partial",
  not_answered: "unanswered",
  unavailable: "unavailable",
};

/**
 * The turn's facts with the completeness verdict in place of the turn's own coverage when the
 * verdict says the reply is not complete: the email check read the reply the coverage verdict did not.
 */
export const factsWithCompleteness = (facts: ConnectorTurnFacts, completeness: ReplyCompleteness | null): ConnectorTurnFacts =>
  completeness === null || completeness === "complete" ? facts : { ...facts, coverage: COVERAGE_OF_INCOMPLETE[completeness] };

const charsOf = (texts: readonly string[]): number => texts.reduce((total, text) => total + text.length, 0);

/** The turn's passages, each bounded, most relevant first, for as long as they fit in `room` characters. */
const contextWithin = (passages: readonly { title: string; text: string }[], room: number): { title: string; text: string }[] => {
  const context: { title: string; text: string }[] = [];
  let left = room;
  for (const passage of passages.slice(0, MAX_PASSAGES)) {
    const bounded = { title: passage.title, text: boundText(passage.text) };
    left -= bounded.title.length + bounded.text.length;
    if (left < 0) break;
    context.push(bounded);
  }
  return context;
};

/**
 * The completeness check (FR-020): before an automatic send, one structured call reads the
 * customer's unanswered mail and the whole candidate reply, with the passages its turn drew on as
 * the budget allows, and judges each ask the mail makes. Code decides on those judgments
 * (`decideCompleteness`). It fails closed: anything but `complete`, and any verdict outside the
 * schema, holds the reply.
 */
export class ModelEmailReplyCompleteness implements EmailReplyCompletenessPort {
  constructor(private readonly deps: EmailReviewCheckDependencies & { grounding: EmailReviewGroundingReader }) {}

  async assess(input: EmailReviewSubject & { draft: ConnectorReplyDraft }): Promise<ReplyCompletenessResult> {
    const { draft, ...subject } = input;
    let checked: CheckedCompleteness;
    try {
      checked = await traceOperation({
        name: "email.review.completeness",
        attributes: { "radioso.workspace_id": subject.workspaceId, "radioso.conversation_id": subject.conversationId },
        run: () => this.ask(subject, draft),
        resultAttributes: (result) => ({
          verdict: result.completeness,
          asks: result.asks?.length ?? 0,
          unmet_asks: result.unansweredAsks ?? 0,
          asks_needing_business: result.asks?.filter((ask) => ask.unmet === "needs_business").length ?? 0,
        }),
      });
    } catch (error) {
      checked = UNAVAILABLE;
      this.deps.logger.warn({ ...subjectIds(subject), errorName: errorName(error) }, "email_completeness_check_failed");
    }
    const { completeness, unansweredAsks, asks } = checked;
    this.deps.metrics?.incrementCounter("email_completeness_checks_total", {
      help: "Completeness checks on automatic email replies, by verdict.",
      labels: { verdict: completeness },
    });
    // Each ask as enums only: its kind, whether a business step comes first, whether the reply answers it, and why it holds.
    this.deps.logger.info({ ...subjectIds(subject), verdict: completeness, unansweredAsks, asks }, "email_completeness_checked");
    return { completeness, unansweredAsks };
  }

  private async ask(subject: EmailReviewSubject, draft: ConnectorReplyDraft): Promise<CheckedCompleteness> {
    const [{ incoming, omitted }, passages] = await Promise.all([
      readRevision(this.deps, subject),
      this.deps.grounding.passagesFor({ workspaceId: subject.workspaceId, draft }),
    ]);
    // No customer mail to measure the reply against, or not all of it readable: no verdict, so the reply waits.
    if (incoming.length === 0 || omitted !== null) return UNAVAILABLE;
    const room = INPUT_CHARS_BUDGET - charsOf(incoming) - draft.text.length;
    if (room < 0) {
      this.deps.logger.warn({ ...subjectIds(subject), omitted: "input_budget" }, "email_review_input_incomplete");
      return UNAVAILABLE;
    }
    return askStructured({
      deps: this.deps,
      subject,
      operation: "email_reply_completeness",
      prompt: promptWithInput(PROMPT, INPUT_TAG, {
        customer_messages: incoming,
        reply: draft.text,
        context: contextWithin(passages, room),
      }),
      responseFormat: RESPONSE_FORMAT,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      parse: (value) => decideCompleteness(judgedAsksOf(value)),
    });
  }
}
