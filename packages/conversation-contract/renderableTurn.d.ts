// The turn a renderer hands back to the engine, the directive grades and the reply blocks it carries.

import type { ReplyBlock } from "./replyBlocks.js";

export type { ItemListBlock, ReplyAction, ReplyBlock, ReplyBlockLayout, ReplyButtonLabels, ReplyFact, ReplyImage, ReplyItem } from "./replyBlocks.js";

export interface RenderableTurn {
  answer: string;
  /** Sources the turn grounded on; carries `ConversationCitation[]` when present. */
  citations?: unknown[];
  suggestions?: unknown[];
  /** Structured parts of the reply a channel renders beside its text, such as picture cards. */
  blocks?: ReplyBlock[];
  metadata?: Record<string, unknown> & {
    directiveAdherence?: DirectiveAdherenceEntry[];
    /**
     * Directive names of the rules rendered into the answer prompt that the answer
     * returned no adherence grade for (#1575).
     */
    ungradedDirectives?: string[];
    /** How the independent check of the answer's withhold commitments came out (#1959). */
    withholdCheck?: DirectiveWithholdCheckSummary;
  };
  /**
   * Set when a coverage verdict sink yielded this turn before any answer text
   * was released (#1260): `answer` is empty, and the engine substitutes the
   * post-evidence routine's own result as the turn's outcome.
   */
  yielded?: true;
}

/**
 * A reply whose content is decided but not yet generated: nothing is generated until the
 * holder asks. `render()` generates it whole. `stream()`, when present, generates it as
 * text deltas, in order, and returns the finished turn `render()` would have produced. Ask
 * once, by one of the two. A reply that can only be generated whole has no `stream`.
 */
export interface PendingRenderableTurn {
  render(): Promise<RenderableTurn>;
  stream?(): AsyncGenerator<string, RenderableTurn>;
}

/** A grounded answer's self-reported result for one active directive steering rule. */
export interface DirectiveAdherenceEntry {
  directive: string;
  ruleId: string;
  /**
   * What the answer committed this rule requires of it, written before the answer
   * itself (#1575). Absent when it committed nothing for the rule.
   */
  commitment?: string;
  satisfied: boolean;
  /**
   * Whether the rule's own condition (an authored `when:` clause, or a
   * coverage verdict criteria, #1260) actually held this turn. `false` means
   * the rule rendered but never applied, so `satisfied` carries no meaning —
   * report it as not-applicable, never as a violation.
   */
  applicable: boolean;
  /** Short operator-facing rationale; never source-document content. */
  note: string;
}

/**
 * How the independent post-answer check of a grounded answer's withhold commitments came out
 * (#1959):
 * - `kept`: the answer kept them;
 * - `regenerated_kept`: it broke one, and its one regeneration kept them all;
 * - `regenerated_broken`: the shipped regeneration still breaks one;
 * - `regeneration_failed`: it broke one, the regeneration failed or came back empty, and the
 *   first answer shipped;
 * - `check_failed`: the first check returned no usable verdict, and the answer shipped as written;
 * - `regenerated_check_failed`: the check of the regeneration returned no usable verdict, and
 *   the regeneration shipped.
 */
export type DirectiveWithholdCheckOutcome =
  | "kept"
  | "regenerated_kept"
  | "regenerated_broken"
  | "regeneration_failed"
  | "check_failed"
  | "regenerated_check_failed";

/** What the withhold check of one shipped answer found; directive names and counts only. */
export interface DirectiveWithholdCheckSummary {
  outcome: DirectiveWithholdCheckOutcome;
  /** The directives whose withhold commitment was checked, each named once. */
  checkedDirectives: string[];
  /** The directives whose withhold commitment a check found the shipped answer breaks. */
  brokenDirectives: string[];
  /**
   * The directives that only withhold, whose commitment a check found the shipped answer keeps.
   * That verdict stands over the answer's own grade of them; a directive that also asks for
   * something is never listed.
   */
  keptDirectives: string[];
  /** Time spent on the check calls and any regeneration, in milliseconds. */
  latencyMs: number;
}
