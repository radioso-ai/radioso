/**
 * Untrusted material as prompt data: JSON whose `<`, `>` and `&` are escaped, so nothing inside a
 * page, a file or a question can close the block it sits in or open a new one.
 */
export const serializeForPrompt = (value: unknown): string =>
  JSON.stringify(value, null, 2)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");

const segmenter = (granularity: "sentence" | "grapheme", language: string | null): Intl.Segmenter => {
  try {
    return new Intl.Segmenter(language ?? undefined, { granularity });
  } catch {
    return new Intl.Segmenter(undefined, { granularity });
  }
};

/**
 * The longest run of whole sentences within `max` characters, by the language's own sentence rules.
 * A first sentence that is itself too long is cut at a character boundary, never inside a surrogate pair.
 */
export const clipAtSentence = (text: string, max: number, language: string | null): string => {
  if (text.length <= max) return text;
  let kept = "";
  for (const { segment } of segmenter("sentence", language).segment(text)) {
    if ((kept + segment).length > max) break;
    kept += segment;
  }
  if (kept.trim().length > 0) return kept.trimEnd();
  let cut = "";
  for (const { segment } of segmenter("grapheme", language).segment(text)) {
    if ((cut + segment).length > max) break;
    cut += segment;
  }
  return cut.trimEnd();
};
