import type { TestTurnFacts } from "../../../shared/domain/testTurnFacts.js";
import type { TurnWhy } from "../contracts/slots.js";

/**
 * Why a turn answered as it did, read from the typed facts its pipeline produced; the first match
 * wins, and no text is read. An entry stored before turns reported facts (`null`) reads by
 * `citedWithoutFacts`, the citations it stored, alone; with facts, their own `citationCount` counts. A turn whose coverage was not assessed still reads as answered when it cites a
 * source, since nothing says it did not.
 */
export const whyOfTurn = (facts: TestTurnFacts | null, citedWithoutFacts: number): TurnWhy => {
  if (!facts) return citedWithoutFacts > 0 ? "answered" : "answered_without_sources";
  const { coverage, declineReason, grounding, routine } = facts;
  if (declineReason === "generation_unavailable") return "failed";
  if (routine === "handed_off") return "handed_off";
  if (routine === "collecting") return "took_details";
  if (coverage?.reason === "conflicting_evidence") return "material_disagrees";
  if (declineReason === "out_of_scope" || coverage?.reason === "intentional_scope_boundary") return "out_of_scope";
  if (coverage?.reason === "ambiguous_request" || coverage?.coverage === "unclear") return "unclear_question";
  if (coverage?.coverage === "unanswered" || declineReason === "content_gap" || grounding === "no_support") return "not_in_material";
  if (coverage?.coverage === "partial") return "partly_answered";
  // Only answered or unassessed coverage reaches here: every other verdict returned above.
  return facts.citationCount > 0 ? "answered" : "answered_without_sources";
};
