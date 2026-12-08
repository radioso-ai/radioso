import type { Routine, RoutineSelectionTrace, RoutineStep } from "@radioso/conversation-contract";
import { isIsoCalendarDate } from "@radioso/conversation-contract";
import { checkSlotValue, collectedSlotsForStep } from "@radioso/conversation-engine";

/**
 * A date the visitor gives relative to one the routine already holds (#1931): "when the course
 * ends", "the day after it". The selector's model names the held date slot and a whole number of
 * days, and code computes the date, so the day a reference gives never rests on the model's
 * calendar arithmetic, and a reference that names anything but an offered held date fills nothing.
 *
 * A `date` slot holds one calendar date, so a held period is two date slots (its first and last
 * day) and the anchor's key says which end a reference counts from.
 */

/** What the selector offers the model this turn; `null` from {@link relativeDateOffer} when there is nothing to offer. */
export interface RelativeDateOffer {
  /** The date slots the current step collects: the only slots a reference may fill. */
  targets: ReadonlySet<string>;
  /** The held dates shown to the model as ones a reference may count from, by slot key, in declared order. */
  anchors: ReadonlyMap<string, string>;
  /** Every slot a reference may count from: the declared `date` slots that are not sensitive. */
  anchorKeys: ReadonlySet<string>;
}

/** One slot's record on the selection trace: its key and what became of its reference. */
export type RelativeDateTrace = NonNullable<RoutineSelectionTrace["relativeDates"]>[number];

type RelativeDateResolution =
  | { outcome: "resolved"; date: string }
  | { outcome: Exclude<RelativeDateTrace["outcome"], "resolved"> };

const DAY_MS = 86_400_000;
// Structural: a whole number as the model may write one in a string ("2", "+1", "-3").
const WHOLE_NUMBER_PATTERN = /^[+-]?\d+$/u;

const hasOwn = (variables: Record<string, unknown>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(variables, key);

/**
 * The step's date slots, and the held dates they may be given relative to: declared `date` slots
 * that hold a calendar date, are not sensitive, and that the current step does not collect. A held
 * date the step collects is the one the visitor is answering or correcting now, so it is no fixed
 * point to count from; a date the reply gives for it is ({@link replyAnchors}). A sensitive date is
 * never shown or counted from, and a date computed from it would copy it into a slot that is not
 * sensitive.
 */
export const relativeDateOffer = (
  routine: Routine,
  step: RoutineStep,
  variables: Record<string, unknown>,
): RelativeDateOffer | null => {
  const collected = new Set(collectedSlotsForStep(step));
  const dateSlots = (routine.slots ?? []).filter((slot) => slot.type === "date");
  const targets = new Set(dateSlots.filter((slot) => collected.has(slot.key)).map((slot) => slot.key));
  const anchorKeys = new Set(dateSlots.filter((slot) => slot.sensitivity !== "sensitive").map((slot) => slot.key));
  const anchors = new Map<string, string>();
  for (const key of anchorKeys) {
    const value = hasOwn(variables, key) ? variables[key] : undefined;
    if (!collected.has(key) && typeof value === "string" && isIsoCalendarDate(value)) {
      anchors.set(key, value);
    }
  }
  return targets.size > 0 && anchors.size > 0 ? { targets, anchors, anchorKeys } : null;
};

/**
 * The dates the references in one reply count from: the offered held dates, each replaced by a
 * date the same reply gives for its slot, and any other anchor slot's date the reply gives. That
 * date is the one the visitor means now: they corrected the held one, or gave both dates in one
 * message, such as an arrival and a departure two days later. It counts even for a slot the
 * current step collects, since it is checked here like the runner checks it. A value that is not a
 * calendar date, a reference among them, leaves nothing to count from (`null`): counting from the
 * held date would fill a slot from a date the visitor just replaced. A null or blank value is the
 * model saying "not given", and keeps the held date.
 */
export const replyAnchors = (
  offer: RelativeDateOffer,
  variables: Record<string, unknown>,
): ReadonlyMap<string, string | null> => {
  const anchors = new Map<string, string | null>(offer.anchors);
  for (const key of offer.anchorKeys) {
    const value = hasOwn(variables, key) ? variables[key] : undefined;
    if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) {
      continue;
    }
    const checked = checkSlotValue("date", value);
    anchors.set(key, checked.ok && typeof checked.value === "string" ? checked.value : null);
  }
  return anchors;
};

const wholeDays = (value: unknown): number | null => {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) ? value : null;
  }
  if (typeof value === "string" && WHOLE_NUMBER_PATTERN.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
};

const plusDays = (isoDate: string, days: number): string | null => {
  const date = new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * DAY_MS);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
};

/**
 * Reads `{ anchor, offsetDays }` against the dates a reply may count from ({@link replyAnchors}).
 * `malformed` when it is not an anchor key with a whole number of days, `anchor_not_offered` when
 * the key holds no date to count from, `anchor_not_a_date` when the same reply gave that slot a
 * value that is not a calendar date, `invalid_date` when the date it computes fails a date slot's
 * own check.
 */
export const resolveRelativeDate = (
  reference: unknown,
  anchors: ReadonlyMap<string, string | null>,
): RelativeDateResolution => {
  if (typeof reference !== "object" || reference === null || Array.isArray(reference)) {
    return { outcome: "malformed" };
  }
  const { anchor, offsetDays } = reference as { anchor?: unknown; offsetDays?: unknown };
  const days = wholeDays(offsetDays);
  if (typeof anchor !== "string" || days === null) {
    return { outcome: "malformed" };
  }
  const held = anchors.get(anchor);
  if (held === undefined) {
    return { outcome: "anchor_not_offered" };
  }
  if (held === null) {
    return { outcome: "anchor_not_a_date" };
  }
  const computed = plusDays(held, days);
  const checked = computed === null ? null : checkSlotValue("date", computed);
  return checked?.ok && typeof checked.value === "string"
    ? { outcome: "resolved", date: checked.value }
    : { outcome: "invalid_date" };
};
