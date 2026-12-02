import {
  MAX_STORED_IMAGES_PER_DOCUMENT,
  type DocumentImageCandidate,
  type DocumentImageStatus,
  type ListedDocumentImageStatus,
  type PlacedDocumentImage,
} from "../contracts/documentImages.js";
import { figureAnchorFor, readFigureAnchors } from "./pageReading/figureMarkers.js";

/** A document names one picture for itself; a few addresses leave room for one being a site banner. */
const MAX_PRIMARY_IMAGES = 3;
/** More than capture keeps, because capture drops small images only once it has decoded them. */
export const MAX_INLINE_IMAGES = 24;
/** The `document_images.source_url` bound. */
const MAX_SOURCE_URL_LENGTH = 2048;
const MAX_ALT_LENGTH = 300;
const MAX_CAPTION_LENGTH = 500;
/** How many letters before an image place it: enough to be unique, few enough to survive a cropped line. */
const ANCHOR_LETTERS = 32;

const CONTROL_CHARACTERS = /\p{Cc}+/gu;

const cleanText = (value: unknown, max: number): string =>
  typeof value === "string"
    ? value.replace(CONTROL_CHARACTERS, " ").replace(/\s+/g, " ").trim().slice(0, max).trimEnd()
    : "";

/**
 * A picture embedded in an uploaded file has no address: it is named by `embedded:` and the
 * SHA-256 of its bytes, so the same picture keeps its row across re-processing, and a picture used
 * twice in a file is one image.
 */
const EMBEDDED_SOURCE_PREFIX = "embedded:";
const EMBEDDED_SOURCE = /^embedded:[0-9a-f]{64}$/;

/** The source key of a picture embedded in an uploaded file, from the SHA-256 of its bytes. */
export const embeddedImageSource = (sha256: string): string => `${EMBEDDED_SOURCE_PREFIX}${sha256}`;

/** Whether a row's source names a picture embedded in its document's file rather than an address. */
export const isEmbeddedImageSource = (sourceUrl: string): boolean => sourceUrl.startsWith(EMBEDDED_SOURCE_PREFIX);

/**
 * An absolute http(s) address within the column's bound that is not an SVG file, or, where the
 * caller reads pictures from the document's own file, an embedded picture's key; else null.
 */
const acceptedSourceUrl = (value: unknown, acceptEmbedded: boolean): string | null => {
  if (typeof value !== "string" || value.length > MAX_SOURCE_URL_LENGTH) return null;
  if (EMBEDDED_SOURCE.test(value)) return acceptEmbedded ? value : null;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.pathname.toLowerCase().endsWith(".svg") ? null : value;
  } catch {
    return null;
  }
};

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/** The letters and digits of a text, with the offset just past each: whitespace and markup differences drop out. */
const projectLetters = (text: string): { letters: string; ends: number[] } => {
  let letters = "";
  const ends: number[] = [];
  for (let index = 0; index < text.length;) {
    const character = String.fromCodePoint(text.codePointAt(index) ?? 0);
    index += character.length;
    if (LETTER_OR_DIGIT.test(character)) {
      letters += character;
      for (let unit = 0; unit < character.length; unit += 1) ends.push(index);
    }
  }
  return { letters, ends };
};

/** Punctuation closing the word an image follows stays before the image. */
const pastTrailingPunctuation = (text: string, offset: number): number => {
  let end = offset;
  while (end < text.length && !/\s/u.test(text[end] ?? " ") && !LETTER_OR_DIGIT.test(text[end] ?? " ")) end += 1;
  return end;
};

/**
 * Where an offset into the ingested content falls in the stored text, which ingestion may have
 * normalised or cropped: the letters before it are found in the stored text, at the same count when
 * the two agree, else by their last letters. Null when the passage is not there.
 */
const placeInStoredText = (content: string, offset: number, storedText: string): number | null => {
  if (!Number.isInteger(offset) || offset < 0 || offset > content.length) return null;
  // The stored text, or its start when a reader stopped early: the offset holds as it is.
  if (storedText.startsWith(content)) return offset;
  const before = projectLetters(content.slice(0, offset)).letters;
  if (before.length === 0) return 0;
  const stored = projectLetters(storedText);
  const tail = before.slice(-ANCHOR_LETTERS);
  const found = stored.letters.slice(before.length - tail.length, before.length) === tail
    ? before.length - tail.length
    : stored.letters.indexOf(tail);
  const end = found < 0 ? undefined : stored.ends[found + tail.length - 1];
  return end === undefined ? null : pastTrailingPunctuation(storedText, end);
};

/**
 * The images a document keeps from what its source named: valid addresses only, each once,
 * metadata images first, both kinds capped, alt text and captions cleaned, and each inline image's
 * offset moved from the ingested content into the stored text the chunks are cut from. An embedded
 * picture's key is kept only when `embedded` says the candidates come from the document's own
 * file: a page or a connector can never name one. An embedded picture a page reading described is
 * anchored at its figure's description in the stored text, which becomes its alt text when the
 * file gave it none.
 */
export const placeDocumentImages = (input: {
  candidates: readonly DocumentImageCandidate[];
  content: string;
  storedText: string;
  embedded?: boolean;
}): PlacedDocumentImage[] => {
  const seen = new Set<string>();
  // Sources are typed, but a crawler provider's pages arrive as data: an entry that is not an object is dropped.
  const accepted = input.candidates.flatMap((candidate: DocumentImageCandidate | null | undefined) => {
    if (!candidate || typeof candidate !== "object") return [];
    const sourceUrl = acceptedSourceUrl(candidate.sourceUrl, input.embedded === true);
    if (!sourceUrl || seen.has(sourceUrl) || (candidate.role !== "primary" && candidate.role !== "inline")) return [];
    seen.add(sourceUrl);
    return [{ ...candidate, sourceUrl }];
  });
  const figures = input.embedded === true ? readFigureAnchors(input.storedText) : new Map();
  const primary = accepted.filter((candidate) => candidate.role === "primary").slice(0, MAX_PRIMARY_IMAGES);
  const inline = accepted.filter((candidate) => candidate.role === "inline").slice(0, MAX_INLINE_IMAGES);
  return [...primary, ...inline].map((candidate, position) => {
    const caption = cleanText(candidate.caption, MAX_CAPTION_LENGTH);
    const alt = cleanText(candidate.alt, MAX_ALT_LENGTH);
    const figure = candidate.role === "inline" && isEmbeddedImageSource(candidate.sourceUrl)
      ? figureAnchorFor(figures, candidate.sourceUrl.slice(EMBEDDED_SOURCE_PREFIX.length))
      : undefined;
    return {
      sourceUrl: candidate.sourceUrl,
      role: candidate.role,
      alt: alt || cleanText(figure?.description, MAX_ALT_LENGTH),
      caption: caption || null,
      position,
      textOffset: figure
        ? figure.textOffset
        : candidate.role === "inline" && typeof candidate.textOffset === "number"
          ? placeInStoredText(input.content, candidate.textOffset, input.storedText)
          : null,
    };
  });
};

/** A document's image as its limit counts it: its place in document order and its row's status. */
interface LimitedImage {
  position: number;
  status: DocumentImageStatus;
}

const inDocumentOrder = <T extends LimitedImage>(images: readonly T[]): T[] =>
  [...images].sort((left, right) => left.position - right.position);

/** The images a document keeps: the first `MAX_STORED_IMAGES_PER_DOCUMENT` in document order that are not skipped. */
const keptImages = <T extends LimitedImage>(images: readonly T[]): T[] =>
  inDocumentOrder(images).filter((image) => image.status !== "skipped").slice(0, MAX_STORED_IMAGES_PER_DOCUMENT);

/**
 * Whether capture still has work among a document's images: one it keeps that is pending, because
 * it is new, its last fetch timed out, the codec was busy, or the job's budget ran out first.
 */
export const hasPendingKeptImage = (images: readonly LimitedImage[]): boolean =>
  keptImages(images).some((image) => image.status === "pending");

/**
 * Each image with its status as a document's detail lists it, in the order given: a pending image
 * the document does not keep is `over_limit`, unfetched until a place frees up.
 */
export const listedImageStatuses = <T extends LimitedImage>(
  images: readonly T[],
): Array<Omit<T, "status"> & { status: ListedDocumentImageStatus }> => {
  const kept = new Set(keptImages(images));
  return images.map((image) => (image.status === "pending" && !kept.has(image) ? { ...image, status: "over_limit" as const } : image));
};

/**
 * The pending images a capture run left among those the document keeps, once the run has settled
 * the rest: in document order, each one met while fewer than `MAX_STORED_IMAGES_PER_DOCUMENT` are
 * stored. With these skipped, every image the document keeps is stored, and what stays pending is
 * over the limit.
 */
export const unfinishedKeptImages = <T extends LimitedImage>(images: readonly T[]): T[] => {
  let stored = 0;
  return inDocumentOrder(images).filter((image) => {
    if (image.status === "stored") stored += 1;
    return image.status === "pending" && stored < MAX_STORED_IMAGES_PER_DOCUMENT;
  });
};
