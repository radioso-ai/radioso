import { z } from "zod";

export const MAX_STRING_CHARS = 500;
export const MAX_ARRAY_ITEMS = 40;
/** What one operator MCP tool result may carry, in UTF-8 bytes; a larger one fails the call as `result_too_large`. */
export const OPERATOR_MCP_MAX_RESULT_BYTES = 256 * 1024;
/** UTF-8 spends at most three bytes on a UTF-16 code unit, so a result serialized to this many characters always fits. */
const OPERATOR_MCP_MAX_RESULT_CHARS = Math.floor(OPERATOR_MCP_MAX_RESULT_BYTES / 3);

export type TruncationReason = "string_length" | "array_length" | "budget_omitted";

export interface TruncationEntry {
  path: string;
  reason: TruncationReason;
  originalLength?: number;
  retainedLength?: number;
}

interface CompactionOptions {
  maxStringChars: number;
  maxArrayItems: number;
}

interface CompactionResult<T> {
  value: T;
  truncation: TruncationEntry[];
}

export const serializedLength = (value: unknown): number => JSON.stringify(value).length;

const appendPath = (path: string, key: string): string => `${path}.${key}`;

/**
 * Absolute compactor paths (`$.foo.bar`, matching `TruncationEntry.path`) exempt from
 * string-length compaction. A caller reaches for this when a field's write-time bound already
 * exceeds the generic per-string cap and the write that replaces it does so as one whole value —
 * `boundPayload`'s doc comment and each caller's own exemption list explain why a specific field
 * qualifies. Array-length compaction and the recursion into nested values are unaffected: an
 * exemption only says "do not shorten this string," not "do not bound anything under this path."
 */
export type FullStringPaths = ReadonlySet<string>;

const NO_FULL_STRING_PATHS: FullStringPaths = new Set();

/**
 * Absolute compactor paths (`$.variables[0].options`) exempt from array-length compaction, on the
 * same terms as `FullStringPaths`: the owning module's write contract bounds the array above the
 * generic cap, and the write that replaces it restates it whole, so a cut copy would be one a
 * reader cannot write back. Its entries are still compacted.
 */
type FullArrayPaths = ReadonlySet<string>;

const NO_FULL_ARRAY_PATHS: FullArrayPaths = new Set();

interface CompactionExemptions {
  readonly fullStringPaths: FullStringPaths;
  readonly fullArrayPaths: FullArrayPaths;
}

const compactValue = (
  value: unknown,
  options: CompactionOptions,
  path: string,
  truncation: TruncationEntry[],
  exemptions: CompactionExemptions,
): unknown => {
  if (typeof value === "string") {
    if (value.length <= options.maxStringChars || exemptions.fullStringPaths.has(path)) return value;
    truncation.push({
      path,
      reason: "string_length",
      originalLength: value.length,
      retainedLength: options.maxStringChars,
    });
    return `${value.slice(0, options.maxStringChars)}…`;
  }
  if (Array.isArray(value)) {
    const maxItems = exemptions.fullArrayPaths.has(path) ? value.length : options.maxArrayItems;
    if (value.length > maxItems) {
      truncation.push({
        path,
        reason: "array_length",
        originalLength: value.length,
        retainedLength: maxItems,
      });
    }
    return value.slice(0, maxItems).map((entry, index) =>
      compactValue(entry, options, `${path}[${index}]`, truncation, exemptions));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
      key,
      compactValue(entry, options, appendPath(path, key), truncation, exemptions),
    ]));
  }
  return value;
};

export const compactRecord = <T extends Record<string, unknown>>(
  payload: T,
  options: CompactionOptions,
  initialTruncation: ReadonlyArray<TruncationEntry> = [],
  fullStringPaths: FullStringPaths = NO_FULL_STRING_PATHS,
  fullArrayPaths: FullArrayPaths = NO_FULL_ARRAY_PATHS,
): CompactionResult<T> => {
  const truncation = [...initialTruncation];
  return {
    value: compactValue(payload, options, "$", truncation, { fullStringPaths, fullArrayPaths }) as T,
    truncation,
  };
};

export const withTruncation = <T extends Record<string, unknown>>(
  payload: T,
  truncation: ReadonlyArray<TruncationEntry>,
): T => truncation.length === 0
  ? payload
  : {
      ...payload,
      truncation: {
        truncated: true,
        entries: truncation,
      },
    };

/**
 * The shape `withTruncation` attaches, for an output schema to declare explicitly. Without this a
 * result compacted through `boundPayload` parses back to whatever the schema already named — the
 * signal that something was cut is silently stripped, and a caller with no dashboard to eyeball a
 * suspiciously short list has no way to know its result is incomplete.
 */
export const truncationRecordSchema = z.object({
  truncated: z.literal(true),
  entries: z.array(z.object({
    path: z.string(),
    reason: z.enum(["string_length", "array_length", "budget_omitted"]),
    originalLength: z.number().int().nonnegative().optional(),
    retainedLength: z.number().int().nonnegative().optional(),
  })),
}).optional();

const fitsBudget = <T extends Record<string, unknown>>(
  result: CompactionResult<T>,
  charBudget: number,
): boolean => serializedLength(withTruncation(result.value, result.truncation)) <= charBudget;

/**
 * How much of each dimension one tightening step keeps.
 *
 * Shallow enough that the first profile to fit lands near the budget rather than far under it: the
 * payloads that reach this search are the large diagnostic ones, where the difference between
 * landing at half the budget and landing near it is detail an operator asked to see. `Math.floor`
 * of any ratio below 1 strictly decreases every positive integer, so the search still terminates.
 */
const TIGHTENING_RATIO = 0.75;

/** The next profile down, or `null` once nothing is left to tighten. */
const tightened = (profile: CompactionOptions): CompactionOptions | null =>
  profile.maxStringChars === 0 && profile.maxArrayItems === 0
    ? null
    : {
        maxStringChars: Math.floor(profile.maxStringChars * TIGHTENING_RATIO),
        maxArrayItems: Math.floor(profile.maxArrayItems * TIGHTENING_RATIO),
      };

/**
 * Compacts a payload to fit `charBudget`, keeping the most generous profile that fits.
 *
 * The supplied profiles are where the search starts, not where it stops. A caller's ladder is a
 * statement about what it would *like* to keep — full strings for a diagnostic spine, say — and a
 * payload can always arrive with more collections than the ladder's author imagined. Stopping at
 * the last rung would return a payload over the budget, and the budget's whole purpose is to bound
 * what a single tool result costs the turn that reads it, so tightening continues past the ladder
 * until the payload fits.
 *
 * Post-condition: the returned value, with its truncation record attached, serializes within
 * `charBudget` for any budget large enough to hold an empty marked-truncated record.
 */
export const compactForBudget = <T extends Record<string, unknown>>(
  payload: T,
  profiles: ReadonlyArray<CompactionOptions>,
  charBudget: number,
  initialTruncation: ReadonlyArray<TruncationEntry> = [],
): CompactionResult<T> => {
  for (const profile of profiles) {
    const result = compactRecord(payload, profile, initialTruncation);
    if (fitsBudget(result, charBudget)) return result;
  }

  let profile = tightened(profiles.at(-1) ?? { maxStringChars: MAX_STRING_CHARS, maxArrayItems: MAX_ARRAY_ITEMS });
  while (profile) {
    const result = compactRecord(payload, profile, initialTruncation);
    if (fitsBudget(result, charBudget)) return result;
    profile = tightened(profile);
  }

  // Nothing of this payload's shape survives the budget — its breadth is in its keys rather than
  // in the strings and arrays compaction can shrink. Say so, rather than returning the oversized
  // payload the caller asked not to be given.
  return { value: {} as T, truncation: [{ path: "$", reason: "budget_omitted" }] };
};

/**
 * Generic model-result compaction shared by every copilot family reader. It
 * bounds scalar and collection fan-out without making the copilot depend on a
 * particular owning module's result shape.
 *
 * Attaches `truncationRecordSchema`'s shape when compaction actually cut something, the same
 * signal `boundConversationPayload`/`boundTurnTracePayload` already expose — a caller's own output
 * schema must declare `truncation: truncationRecordSchema` for it to survive validation rather than
 * being stripped as an unrecognized field.
 *
 * `fullStringPaths` opts specific absolute paths (e.g. `$.customInstruction`) out of string-length
 * compaction. It stays empty for almost every caller: only a field the owning module's write
 * contract already bounds above `MAX_STRING_CHARS`, and that a write tool replaces whole, qualifies
 * — see `agents/agentInputSchema.ts`'s `AGENT_CONFIG_FULL_TEXT_FIELD_PATHS` for the worked example
 * (issue #1352). A field with no write-time bound has no worst case to exempt against and stays
 * generically compacted like everything else. `fullArrayPaths` does the same for array length: a
 * Choice attribute's options, which a proposal restates whole, are read in full.
 */
export const boundPayload = <T extends Record<string, unknown>>(
  payload: T,
  fullStringPaths: FullStringPaths = NO_FULL_STRING_PATHS,
  fullArrayPaths: FullArrayPaths = NO_FULL_ARRAY_PATHS,
): T => {
  const { value, truncation } = compactRecord(
    payload,
    { maxStringChars: MAX_STRING_CHARS, maxArrayItems: MAX_ARRAY_ITEMS },
    [],
    fullStringPaths,
    fullArrayPaths,
  );
  return withTruncation(value, truncation);
};

/**
 * `boundPayload` for a reader whose payload has no total bound: when the bounded result still
 * serializes past {@link OPERATOR_MCP_MAX_RESULT_BYTES}, it is tightened until it fits and marked
 * truncated, rather than failing the call. A result that fits is the `boundPayload` one, unchanged.
 */
export const boundPayloadWithinResultCap = <T extends Record<string, unknown>>(payload: T): T => {
  const bounded = boundPayload(payload);
  if (Buffer.byteLength(JSON.stringify(bounded), "utf8") <= OPERATOR_MCP_MAX_RESULT_BYTES) return bounded;
  const { value, truncation } = compactForBudget(
    payload,
    [{ maxStringChars: MAX_STRING_CHARS, maxArrayItems: MAX_ARRAY_ITEMS }],
    OPERATOR_MCP_MAX_RESULT_CHARS,
  );
  return withTruncation(value, truncation);
};
