import { heldImageBytes } from "./heldImageBytes.js";
import { paintedBox, pictureOffsetInPage } from "./pdfPicturePlacement.js";
import {
  BudgetSpent,
  beforeDeadline,
  decodedImage,
  openPdf,
  orElse,
  PAGE_COVERING_SHARE,
  PIXEL_LAYOUTS,
  readPagePaints,
  readPageText,
  REPEATED_ON_PAGES,
} from "./pdfPageWalk.js";
import { encodePng } from "./pngEncode.js";

/** The share of the time budget listing leaves for holding bytes, so a file whose listing runs out of time still has its first pictures held. */
const HOLDING_TIME_SHARE = 0.25;

/**
 * The pictures a page paints that are large enough to keep, each decoded and wrapped in a PNG keyed
 * by its SHA-256, in paint order and one at a time. `mayDecode` is asked before each decode. A
 * PNG's bytes are joined only for the caller that keeps them.
 */
async function* pagePictures({ page, limits, deadline, now, mayDecode }) {
  const operatorList = await beforeDeadline(page.getOperatorList(), deadline, now).catch(orElse(null));
  if (!operatorList) return;
  const [left, bottom, right, top] = page.view;
  const { paints, invisibleText } = readPagePaints(operatorList, Math.abs((right - left) * (top - bottom)));
  for (const [objId, { share, transform, width, height }] of paints) {
    // An icon or a bullet is left out by the size its dictionary declares, before it costs a decode.
    if (Math.min(width, height) < limits.minShortSidePx) continue;
    if (!mayDecode()) return;
    const image = await beforeDeadline(decodedImage(page, objId), deadline, now);
    if (!image?.data || Math.min(image.width, image.height) < limits.minShortSidePx) continue;
    if (invisibleText && share >= PAGE_COVERING_SHARE) continue;
    const png = await encodePng({ width: image.width, height: image.height, layout: PIXEL_LAYOUTS[image.kind], pixels: image.data });
    if (png) yield { png, transform };
  }
}

/** Opens a page, hands it to `read` and lets go of what pdf.js cached for it; null when the page cannot be read. */
const withPage = async (document, pageNumber, { deadline, now }, read) => {
  const page = await beforeDeadline(document.getPage(pageNumber), deadline, now).catch(orElse(null));
  if (!page) return null;
  try {
    return await read(page);
  } finally {
    page.cleanup();
  }
};

/**
 * The text of a PDF's pages and the pictures they paint, each listed by its key with where it first
 * sits and on how many pages it is painted. No picture's bytes outlive its page.
 */
const listPictures = async (document, limits, clock) => {
  let text = "";
  const found = new Map();
  let examined = 0;
  let truncated = false;
  const mayDecode = () => {
    if (examined >= limits.maxImagesExamined) {
      truncated = true;
      return false;
    }
    examined += 1;
    return true;
  };
  try {
    for (let pageNumber = 1; pageNumber <= document.numPages && !truncated; pageNumber += 1) {
      if (found.size >= limits.maxImages || examined >= limits.maxImagesExamined) {
        truncated = true;
        break;
      }
      text += "\n\n";
      const pageStart = text.length;
      await withPage(document, pageNumber, clock, async (page) => {
        const toDevice = page.getViewport(1).transform;
        const pageText = await readPageText(page, toDevice, clock.deadline, clock.now);
        text += pageText.text;
        for await (const { png: { sha256 }, transform } of pagePictures({ page, limits, ...clock, mayDecode })) {
          const known = found.get(sha256);
          if (known) {
            // A picture read on an earlier page (a letterhead, a logo) does not count against the budget again.
            examined -= 1;
            known.pages += 1;
            continue;
          }
          if (found.size >= limits.maxImages) {
            truncated = true;
            break;
          }
          const placed = pictureOffsetInPage(paintedBox(transform, toDevice), pageText.runs);
          found.set(sha256, { offset: pageStart + (placed ?? 0), pages: 1, pageNumber });
        }
      });
    }
  } catch (error) {
    if (!(error instanceof BudgetSpent)) throw error;
    truncated = true;
  }
  return { text, found, truncated };
};

/**
 * The PNG bytes of the listed pictures `hold` takes, in reading order: each one's page is read
 * again, once for all its pictures, which it paints in the order the listing met them, until `hold`
 * turns one away, a page reads short or the time runs out. Holding never shortens the listing.
 */
const holdPictures = async (document, pictures, { limits, clock, hold }) => {
  const held = new Map();
  try {
    for (const [pageNumber, onPage] of Map.groupBy(pictures, (picture) => picture.pageNumber)) {
      const wanted = new Set(onPage.map((picture) => picture.sha256));
      await withPage(document, pageNumber, clock, async (page) => {
        for await (const { png } of pagePictures({ page, limits, ...clock, mayDecode: () => true })) {
          if (!wanted.has(png.sha256) || held.has(png.sha256)) continue;
          if (!hold(png.sha256, png.length)) return;
          held.set(png.sha256, png.bytes());
        }
      });
      if (onPage.some((picture) => !held.has(picture.sha256))) break;
    }
  } catch (error) {
    if (!(error instanceof BudgetSpent)) throw error;
  }
  return held;
};

/**
 * The raster images a PDF's pages paint, read through pdf.js, each decoded to pixels and keyed by
 * the SHA-256 of it as a PNG, anchored where it sits among its page's text: before the text below
 * it, else after the text above it, or at its page's start on a page with no text; each names the
 * page it is first painted on. Bounded: an
 * image above the pixel cap is never decoded, at most `maxImagesExamined` are decoded, at most
 * `maxImages` are kept, and reading stops when the time budget is spent. Images under
 * `minShortSidePx`, stencil masks, an OCR'd page's scan and an image repeated on many pages are
 * left out. Listing first and holding after, the read holds the PNGs only of the pictures it
 * returns that the caller does not know, in reading order while the byte budget lasts; past that a
 * picture is listed by its key alone.
 */
export const extractPdfImages = async ({ buffer, limits, knownImages }) => {
  const now = limits.now ?? Date.now;
  const deadline = now() + limits.timeBudgetMs;
  const document = await openPdf(buffer, deadline, now);
  if (!document) return { text: "", images: [], truncated: true };
  try {
    const listing = await listPictures(document, limits, { deadline: deadline - limits.timeBudgetMs * HOLDING_TIME_SHARE, now });
    const pictures = [...listing.found]
      .filter(([, picture]) => picture.pages < REPEATED_ON_PAGES)
      .map(([sha256, picture]) => ({ sha256, ...picture }));
    const held = await holdPictures(document, pictures.filter((picture) => !knownImages.has(picture.sha256)), {
      limits,
      clock: { deadline, now },
      hold: heldImageBytes({ maxTotalBytes: limits.maxTotalBytes, knownImages }),
    });
    const images = pictures.map(({ sha256, offset, pageNumber }) => ({ kind: "embedded", sha256, bytes: held.get(sha256) ?? null, alt: "", caption: null, offset, pageNumber }));
    return { text: listing.text, images, truncated: listing.truncated };
  } finally {
    await document.destroy();
  }
};
