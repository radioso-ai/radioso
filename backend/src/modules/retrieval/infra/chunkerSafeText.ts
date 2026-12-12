/**
 * A same-length stand-in for text handed to the Chonkie recursive chunker.
 *
 * Chonkie finds split points in WASM, which reports UTF-8 byte offsets, then slices the JavaScript
 * (UTF-16) string with them, so every non-ASCII character before a split moves it right of where it
 * belongs. Its whitespace level also drops empty tokens and rejoins the rest with a single space,
 * which shifts every later offset by each space it swallowed. Both land chunk boundaries inside
 * words and make a chunk's content differ from the source it points at.
 *
 * The stand-in keeps one UTF-16 unit per source unit, so offsets found on it are offsets in the
 * source:
 * - non-ASCII characters become `x`, except Unicode whitespace (a space) and the em dash (a hyphen),
 *   which are split points at the delimiter levels Chonkie ships with;
 * - tabs and vertical whitespace become spaces, the only whitespace Chonkie splits words on;
 * - the second and later space of a run become `_`, so a run of spaces yields no empty token.
 *   A piece that begins with a space still loses that token, so `realignChunks` re-finds every
 *   chunk's real position rather than trusting its offsets.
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

export interface ChunkerChunk {
  text: string;
  startIndex: number;
  endIndex: number;
}

export interface SourceRange {
  start: number;
  end: number;
}

/** How far a chunk's reported start may sit from its real start when Chonkie drops a leading space. */
const MAX_REPORTED_DRIFT = 4;

const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;

/**
 * Turns what Chonkie returned for `searched` (the stand-in, or the source when its sentence text
 * was restored) into ranges that tile `source`: ordered, touching, and covering all of it.
 *
 * Each chunk is found again by its text near the offset it reports, since a piece that starts with
 * a space is reported one character early and leaves its last character outside every chunk. Text
 * between two chunks then belongs to the earlier one, and the first and last chunk reach the edges
 * of the source, so every character lands in exactly one range. A boundary never splits a surrogate
 * pair. The scan is a bounded probe per chunk plus a forward search that only runs when the probe
 * misses, so it stays linear for text Chonkie reports faithfully.
 */
export const realignChunks = (source: string, searched: string, chunks: ChunkerChunk[]): SourceRange[] => {
  const located: SourceRange[] = [];
  let cursor = 0;

  for (const chunk of chunks) {
    if (chunk.text.length === 0) continue;
    const start = locateChunk(searched, chunk, cursor);
    const end = start === null ? clamp(chunk.endIndex, cursor, source.length) : start + chunk.text.length;
    const from = start ?? clamp(chunk.startIndex, cursor, source.length);
    if (end <= from) continue;
    located.push({ start: from, end });
    cursor = end;
  }

  if (located.length === 0) return [];

  located[0].start = 0;
  located[located.length - 1].end = source.length;
  for (let i = 0; i < located.length - 1; i += 1) {
    located[i].end = located[i + 1].start;
    keepSurrogatePairWhole(source, located[i], located[i + 1]);
  }
  return located.filter((range) => range.end > range.start);
};

const locateChunk = (searched: string, chunk: ChunkerChunk, cursor: number): number | null => {
  for (let drift = 0; drift <= MAX_REPORTED_DRIFT; drift += 1) {
    for (const candidate of drift === 0 ? [chunk.startIndex] : [chunk.startIndex + drift, chunk.startIndex - drift]) {
      if (candidate >= cursor && searched.startsWith(chunk.text, candidate)) return candidate;
    }
  }
  const found = searched.indexOf(chunk.text, cursor);
  return found === -1 ? null : found;
};

const keepSurrogatePairWhole = (source: string, left: SourceRange, right: SourceRange): void => {
  const boundary = left.end;
  if (!isHighSurrogate(source.charCodeAt(boundary - 1)) || !isLowSurrogate(source.charCodeAt(boundary))) return;
  const moved = right.end - boundary > 1 ? boundary + 1 : boundary - 1;
  left.end = moved;
  right.start = moved;
};

const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max);
