import { createHash } from "node:crypto";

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

/**
 * The raster images a PDF's pages paint, read through pdf.js, each decoded to pixels and keyed by
 * the SHA-256 of it as a PNG, anchored where it sits among its page's text: before the text below
 * it, else after the text above it, or at its page's start on a page with no text. Bounded: an
 * image above the pixel cap is never decoded, at most `maxImagesExamined` are decoded, at most
 * `maxImages` are kept, and reading stops when the time budget is spent. The PNG is held while the
 * byte budget lasts and the caller does not know the picture; past that a picture is listed by its
 * key alone. Images under `minShortSidePx`, stencil masks, an OCR'd page's scan and an image
 * repeated on many pages are left out.
 */
export const extractPdfImages = async ({ buffer, limits, knownImages }) => {
  const now = limits.now ?? Date.now;
  const deadline = now() + limits.timeBudgetMs;
  const document = await openPdf(buffer, deadline, now);
  if (!document) return { text: "", images: [], truncated: true };

  let text = "";
  const found = new Map();
  let examined = 0;
  const hold = heldImageBytes({ maxTotalBytes: limits.maxTotalBytes, knownImages });
  let truncated = false;
  try {
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      if (found.size >= limits.maxImages || examined >= limits.maxImagesExamined) {
        truncated = true;
        break;
      }
      text += "\n\n";
      const pageStart = text.length;
      const page = await beforeDeadline(document.getPage(pageNumber), deadline, now).catch(orElse(null));
      if (!page) continue;
      try {
        const toDevice = page.getViewport(1).transform;
        const pageText = await readPageText(page, toDevice, deadline, now);
        text += pageText.text;
        const operatorList = await beforeDeadline(page.getOperatorList(), deadline, now).catch(orElse(null));
        if (!operatorList) continue;
        const [left, bottom, right, top] = page.view;
        const { paints, invisibleText } = readPagePaints(operatorList, Math.abs((right - left) * (top - bottom)));
        for (const [objId, { share, transform, width, height }] of paints) {
          // An icon or a bullet is left out by the size its dictionary declares, before it costs a decode.
          if (Math.min(width, height) < limits.minShortSidePx) continue;
          if (examined >= limits.maxImagesExamined) break;
          examined += 1;
          const image = await beforeDeadline(decodedImage(page, objId), deadline, now);
          if (!image?.data || Math.min(image.width, image.height) < limits.minShortSidePx) continue;
          if (invisibleText && share >= PAGE_COVERING_SHARE) continue;
          const png = await encodePng({ width: image.width, height: image.height, layout: PIXEL_LAYOUTS[image.kind], pixels: image.data });
          if (!png) continue;
          const digest = createHash("sha256").update(png).digest("hex");
          const known = found.get(digest);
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
          found.set(digest, { bytes: hold(digest, png), offset: pageStart + (placed ?? 0), pages: 1 });
        }
        if (truncated) break;
      } finally {
        page.cleanup();
      }
    }
  } catch (error) {
    if (!(error instanceof BudgetSpent)) throw error;
    truncated = true;
  } finally {
    await document.destroy();
  }

  const images = [...found.entries()]
    .filter(([, image]) => image.pages < REPEATED_ON_PAGES)
    .map(([sha256, image]) => ({ kind: "embedded", sha256, bytes: image.bytes, alt: "", caption: null, offset: image.offset }));
  return { text, images, truncated };
};
