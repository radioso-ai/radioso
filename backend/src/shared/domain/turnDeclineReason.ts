/**
 * Why a turn declined to answer.
 *
 * `content_gap` — the request is the kind of thing this agent covers and nothing
 * supported an answer. Actionable: an operator can close it by ingesting content.
 * `out_of_scope` — the request falls outside the agent's configured remit, so
 * declining is correct behavior rather than a defect.
 * `generation_unavailable` — the system could not obtain a usable model-authored
 * reply. Ingesting content cannot fix a missing model configuration or provider
 * failure, so this must not enter the grounding-gap queue.
 *
 * `content_gap` is the default. `out_of_scope` requires positive evidence from the
 * classifying model, so an unclassifiable decline counts against the agent rather
 * than being silently excluded from its quality numbers.
 */
export const TURN_DECLINE_REASONS = ["content_gap", "out_of_scope", "generation_unavailable"] as const;

export type TurnDeclineReason = (typeof TURN_DECLINE_REASONS)[number];
