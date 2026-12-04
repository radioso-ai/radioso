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
/**
 * The inline images a page, a connector's document or an uploaded file keeps from the addresses it
 * names: a page's own pictures with room for the icons among them, which capture drops only once it
 * has fetched them. Far below the document limit, so a page keeps every one that is big enough.
 */
const MAX_PAGE_INLINE_IMAGES = 24;
/**
 * The pictures an uploaded file carries itself, the addresses it links aside: twice what a document
 * keeps, so a picture past the limit is listed as over it, and a file's icons, which capture drops
 * only once it has decoded them, never crowd out its pictures.
 */
export const MAX_FILE_IMAGES = 2 * MAX_STORED_IMAGES_PER_DOCUMENT;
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

/** The SHA-256 an embedded picture's source key carries; null for an address. */
export const embeddedImageDigest = (sourceUrl: string): string | null =>
  EMBEDDED_SOURCE.test(sourceUrl) ? sourceUrl.slice(EMBEDDED_SOURCE_PREFIX.length) : null;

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
 * metadata images first, both kinds capped (inline ones by the page's cap, or the file's when the
 * candidates come from it), alt text and captions cleaned, and each inline image's
 * offset moved from the ingested content into the stored text the chunks are cut from. An embedded
 * picture's key, and the page a PDF paints it on, are kept only when `embedded` says the candidates
 * come from the document's own file: a page or a connector can never name one. An embedded picture
 * a page reading described is anchored at its figure's description in the stored text, which
 * becomes its alt text when the file gave it none.
 */
/**
 * The inline images a document keeps, in the order given: an uploaded file's own pictures up to
 * `MAX_FILE_IMAGES`, counted apart from the addresses it links, which the page cap bounds wherever
 * they are named.
 */
const withinInlineCaps = <T extends { sourceUrl: string }>(images: readonly T[]): T[] => {
  const kept = { embedded: 0, linked: 0 };
  return images.filter((image) => isEmbeddedImageSource(image.sourceUrl)
    ? (kept.embedded += 1) <= MAX_FILE_IMAGES
    : (kept.linked += 1) <= MAX_PAGE_INLINE_IMAGES);
};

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
  const inline = withinInlineCaps(accepted.filter((candidate) => candidate.role === "inline"));
  return [...primary, ...inline].map((candidate, position) => {
    const caption = cleanText(candidate.caption, MAX_CAPTION_LENGTH);
    const alt = cleanText(candidate.alt, MAX_ALT_LENGTH);
    const ownPicture = candidate.role === "inline" && isEmbeddedImageSource(candidate.sourceUrl);
    const figure = ownPicture ? figureAnchorFor(figures, candidate.sourceUrl.slice(EMBEDDED_SOURCE_PREFIX.length)) : undefined;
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
      pageNumber: ownPicture && Number.isInteger(candidate.pageNumber) && Number(candidate.pageNumber) > 0 ? Number(candidate.pageNumber) : null,
    };
  });
};

/** A document's image as its limit counts it: its place in document order and its row's status. */
interface LimitedImage {
  position: number;
  status: DocumentImageStatus;
}

/**
 * Where an image stands against the per-document limit: `held` is a stored image holding one of the
 * places, `admitted` a pending one capture fetches, `over_limit` any image met once every place is
 * held, and `skipped` one that holds none.
 */
type ImageLimitPlace = "held" | "admitted" | "over_limit" | "skipped";

/** The walk against the limit, one image at a time in document order. */
interface ImageLimitWalk {
  /** The place an image of this status takes, judged on the images settled before it. */
  place(status: DocumentImageStatus): ImageLimitPlace;
  /** Records the status an image settled at: a stored one holds a place while one is left. */
  settle(status: DocumentImageStatus): void;
}

/**
 * The walk capture makes: in document order, a stored image holds a place while fewer than
 * `MAX_STORED_IMAGES_PER_DOCUMENT` are held, a pending one met while a place is left is fetched,
 * and every image met after that is over the limit. Capture settles each image before asking the
 * next one's place; a document's detail and the decision to queue capture walk the rows as they
 * are (`imageLimitPlaces`), so the three never disagree.
 */
export const imageLimitWalk = (): ImageLimitWalk => {
  let held = 0;
  return {
    place: (status) => {
      if (status === "skipped") return "skipped";
      if (held >= MAX_STORED_IMAGES_PER_DOCUMENT) return "over_limit";
      return status === "stored" ? "held" : "admitted";
    },
    settle: (status) => {
      if (status === "stored" && held < MAX_STORED_IMAGES_PER_DOCUMENT) held += 1;
    },
  };
};

/** Each image's place, in the order given, by the walk capture makes over the images as they are. */
const imageLimitPlaces = (images: readonly LimitedImage[]): ImageLimitPlace[] => {
  const places = new Array<ImageLimitPlace>(images.length);
  const walk = imageLimitWalk();
  const inDocumentOrder = images.map((image, index) => ({ image, index })).sort((left, right) => left.image.position - right.image.position);
  for (const { image, index } of inDocumentOrder) {
    places[index] = walk.place(image.status);
    walk.settle(image.status);
  }
  return places;
};

/**
 * Whether capture still has work among a document's images: a pending one it would fetch, because
 * it is new, its last fetch timed out, the codec was busy, or the job's budget ran out first.
 */
export const hasPendingKeptImage = (images: readonly LimitedImage[]): boolean => imageLimitPlaces(images).includes("admitted");

/**
 * Whether a capture of an uploaded file would fetch any of the images recorded for it: the walk
 * against the limit over the rows its placement keeps, as capture records the file again before it
 * walks them. False once a capture has settled them, so an upload is queued again only while it
 * has work.
 */
export const uploadHasImageToCapture = (images: readonly (LimitedImage & { sourceUrl: string; role: string })[]): boolean => {
  const inDocumentOrder = [...images].sort((left, right) => left.position - right.position);
  return hasPendingKeptImage([
    ...inDocumentOrder.filter((image) => image.role !== "inline"),
    ...withinInlineCaps(inDocumentOrder.filter((image) => image.role === "inline")),
  ]);
};

/**
 * Each image with its status as a document's detail lists it, in the order given: a pending image
 * past the limit is `over_limit`, unfetched until a place frees up.
 */
export const listedImageStatuses = <T extends LimitedImage>(
  images: readonly T[],
): Array<Omit<T, "status"> & { status: ListedDocumentImageStatus }> => {
  const places = imageLimitPlaces(images);
  return images.map((image, index) => (image.status === "pending" && places[index] === "over_limit" ? { ...image, status: "over_limit" as const } : image));
};

/**
 * The pending images a capture run left that capture would still fetch, once the run has settled
 * the rest. With these skipped, none is left for a capture to fetch, and what stays pending is over
 * the limit.
 */
export const unfinishedKeptImages = <T extends LimitedImage>(images: readonly T[]): T[] => {
  const places = imageLimitPlaces(images);
  return images.filter((_image, index) => places[index] === "admitted");
};
