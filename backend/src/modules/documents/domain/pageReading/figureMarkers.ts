/**
 * How a read PDF's pages and figures sit in a document's stored text, and how they are found again.
 * A marker is an HTML comment, which Markdown hides and every language reads alike: a figure the
 * page reader matched to an embedded picture names the picture by the first 16 hex digits of the
 * SHA-256 its image row is keyed by, so the images job anchors that picture at its own description
 * and takes the description as its alt text.
 */

/** How many leading hex digits of a picture's SHA-256 name it in a figure marker. */
export const FIGURE_KEY_LENGTH = 16;

export const pageMarker = (pageNumber: number): string => `<!-- page ${pageNumber} -->`;

const PAGE_MARKER = /^<!-- page ([1-9][0-9]*) -->$/gm;

/** A page marker in a stored text: the page it opens, and where its line and its page's text start. */
interface PageMarkerSpan {
  pageNumber: number;
  /** Offset of the marker line. */
  start: number;
  /** Offset just past the marker line, where the page's text starts. */
  contentStart: number;
}

/** The page markers a merge wrote, in the order they stand: one opening each page after the first. */
export const readPageMarkers = (storedText: string): PageMarkerSpan[] =>
  [...storedText.matchAll(PAGE_MARKER)].map((match) => {
    const end = match.index + match[0].length;
    return { pageNumber: Number(match[1]), start: match.index, contentStart: storedText[end] === "\n" ? end + 1 : end };
  });

/** The marker opening a figure; `pictureSha256` names the embedded picture it describes, if any. */
export const figureMarker = (pictureSha256: string | null): string =>
  pictureSha256 ? `<!-- figure ${pictureSha256.slice(0, FIGURE_KEY_LENGTH)} -->` : "<!-- figure -->";

const KEYED_FIGURE = /^<!-- figure ([0-9a-f]{16}) -->\n> ([^\n]*)/gm;

interface FigureAnchor {
  /** Where the figure's description starts in the stored text. */
  textOffset: number;
  description: string;
}

/** The keyed figures in a stored text, by the 16-digit key their marker names; the first of a key wins. */
export const readFigureAnchors = (storedText: string): Map<string, FigureAnchor> => {
  const anchors = new Map<string, FigureAnchor>();
  for (const match of storedText.matchAll(KEYED_FIGURE)) {
    const [whole, key, description] = match;
    if (!key || anchors.has(key)) continue;
    const descriptionStart = match.index + whole.length - (description ?? "").length;
    anchors.set(key, { textOffset: descriptionStart - 2, description: (description ?? "").trim() });
  }
  return anchors;
};

/** The figure describing an embedded picture, by the SHA-256 its image row is keyed by. */
export const figureAnchorFor = (anchors: ReadonlyMap<string, FigureAnchor>, pictureSha256: string): FigureAnchor | undefined =>
  anchors.get(pictureSha256.slice(0, FIGURE_KEY_LENGTH));

const FIGURE_BLOCK = /^<!-- figure(?: ([0-9a-f]{16}))? -->(?:\n>[^\n]*)*/gm;

export interface FigureSpan {
  /** The key of the embedded picture the figure describes; null for a figure drawn on the page. */
  key: string | null;
  /** Offset of the marker line. */
  start: number;
  /** Offset just past the figure's last blockquoted line. */
  end: number;
  /**
   * The figure's description line, the first line after its marker, and the offset just past it;
   * null when the reading gave the figure no description (the merge writes that line bare).
   */
  opening: { line: string; end: number } | null;
}

/**
 * Each figure's block in a stored text: the marker line and the blockquoted lines after it (the
 * reading writes a bare `>` for a blank line, so a table or a paragraph break stays inside).
 */
export const readFigureSpans = (storedText: string): FigureSpan[] =>
  [...storedText.matchAll(FIGURE_BLOCK)].map((match) => {
    const [marker = "", opening] = match[0].split("\n", 2);
    return {
      key: match[1] ?? null,
      start: match.index,
      end: match.index + match[0].length,
      opening: opening?.startsWith("> ") && opening.trim().length > 1
        ? { line: opening, end: match.index + marker.length + 1 + opening.length }
        : null,
    };
  });

/**
 * A figure block's description and the Markdown it quotes, as the merge wrote them: the line after
 * the marker is the description (bare when the reading gave none), and every later line is quoted,
 * a bare `>` standing for a blank line.
 */
export const readFigureContent = (storedText: string, span: FigureSpan): { description: string; markdown: string } => {
  const [, , ...quoted] = storedText.slice(span.start, span.end).split("\n");
  const lines = quoted.map((line) => line.slice(line.startsWith("> ") ? 2 : 1));
  let first = 0;
  while (first < lines.length && lines[first] === "") first += 1;
  let end = lines.length;
  while (end > first && lines[end - 1] === "") end -= 1;
  return { description: span.opening?.line.slice(2).trim() ?? "", markdown: lines.slice(first, end).join("\n") };
};
