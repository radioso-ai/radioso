/**
 * A same-length stand-in for text handed to the Chonkie recursive chunker.
 *
 * Chonkie finds split points in WASM, which reports UTF-8 byte offsets, then slices the JavaScript
 * (UTF-16) string with them, so every non-ASCII character before a split moves it left of where it
 * belongs. Its whitespace level also drops empty tokens and rejoins the rest with a single space,
 * which shifts every later offset by each space it swallowed. Both land chunk boundaries inside
 * words and make a chunk's content differ from the source it points at.
 *
 * The stand-in keeps one UTF-16 unit per source unit, so offsets found on it are offsets in the
 * source:
 * - non-ASCII characters become `x`, except Unicode whitespace (a space) and the em dash (a hyphen),
 *   which are split points at the delimiter levels Chonkie ships with;
 * - tabs and vertical whitespace become spaces, the only whitespace Chonkie splits words on;
 * - the second and later space of a run become `_`, so no split yields an empty token.
 * Line breaks stay, because they are the paragraph level's delimiters.
 */
export const toChunkerSafeText = (text: string): string => {
  const out: string[] = new Array<string>(text.length);
  let previousWasSpace = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    let mapped = char;

    if (char === "\n" || char === "\r") {
      mapped = char;
    } else if (/\s/.test(char)) {
      mapped = previousWasSpace ? "_" : " ";
    } else if (char === "—") {
      mapped = "-";
    } else if (char > "\u007f") {
      mapped = "x";
    }

    previousWasSpace = mapped === " " || (previousWasSpace && mapped === "_");
    out[index] = mapped;
  }

  return out.join("");
};
