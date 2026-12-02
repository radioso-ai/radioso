import { createHash } from "node:crypto";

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
import { ruledTables } from "./pdfRuledTables.js";
import { encodePng } from "./pngEncode.js";

const DEFAULT_LIMITS = { minShortSidePx: 0, timeBudgetMs: 60_000 };

const box = ({ left, top, right, bottom }) => ({ left, top, right, bottom });

/** A grid found in the page's own space, as the box it covers in device space. */
const tableBox = ({ left, right, low, high }, toDevice) => {
  const [a, b, c, d, e, f] = toDevice;
  const corners = [[left, low], [right, high]].map(([x, y]) => [a * x + c * y + e, b * x + d * y + f]);
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
};

/** The pictures a page paints that are its own content, each keyed by the SHA-256 of its PNG. */
const readPictures = async ({ page, operatorList, toDevice, runs, limits, deadline, now }) => {
  const [left, bottom, right, top] = page.view;
  const { paints, invisibleText, rules } = readPagePaints(operatorList, Math.abs((right - left) * (top - bottom)));
  const pictures = [];
  for (const [objId, { share, transform, width, height }] of paints) {
    // An icon or a bullet is left out by the size its dictionary declares, before it costs a decode.
    if (Math.min(width, height) < limits.minShortSidePx) continue;
    if (invisibleText && share >= PAGE_COVERING_SHARE) continue;
    const image = await beforeDeadline(decodedImage(page, objId), deadline, now);
    if (!image?.data || Math.min(image.width, image.height) < limits.minShortSidePx) continue;
    const png = await encodePng({ width: image.width, height: image.height, layout: PIXEL_LAYOUTS[image.kind], pixels: image.data });
    const painted = png ? paintedBox(transform, toDevice) : null;
    if (!painted) continue;
    pictures.push({
      key: createHash("sha256").update(png).digest("hex"),
      box: box(painted),
      textOffset: pictureOffsetInPage(painted, runs) ?? 0,
    });
  }
  const tables = ruledTables(rules).map((grid) => tableBox(grid, toDevice)).sort((upper, lower) => upper.top - lower.top || upper.left - lower.left);
  return { pictures, tables };
};

/**
 * The pages of a PDF as layout: each page's text layer exactly as `pdf-parse` stores it (so the
 * pages joined by a blank line are the document's text), where each run of that text sits, the
 * pictures that are the page's own content (no letterhead painted on three or more pages, no scan
 * under OCR text, none under `minShortSidePx`) with the box each covers and its place in the text,
 * and the ruled tables the page draws, each by the box its grid covers. Positions are in the page's device space at scale 1
 * (points, y growing down the page). Stops when the time budget is spent, and says so.
 */
export const readPdfPages = async ({ buffer, limits: given = {} }) => {
  const limits = { ...DEFAULT_LIMITS, ...given };
  const now = limits.now ?? Date.now;
  const deadline = now() + limits.timeBudgetMs;
  const document = await openPdf(buffer, deadline, now);
  if (!document) return { pages: [], truncated: true };

  const pages = [];
  let truncated = false;
  try {
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await beforeDeadline(document.getPage(pageNumber), deadline, now).catch(orElse(null));
      if (!page) {
        pages.push({ pageNumber, text: "", width: 0, height: 0, runs: [], pictures: [], tables: [] });
        continue;
      }
      try {
        const viewport = page.getViewport(1);
        const toDevice = viewport.transform;
        const { text, runs } = await readPageText(page, toDevice, deadline, now);
        const operatorList = await beforeDeadline(page.getOperatorList(), deadline, now).catch(orElse(null));
        const content = operatorList
          ? await readPictures({ page, operatorList, toDevice, runs, limits, deadline, now })
          : { pictures: [], tables: [] };
        pages.push({ pageNumber, text, width: viewport.width, height: viewport.height, runs, ...content });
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

  const pagesPainting = new Map();
  for (const page of pages) {
    for (const key of new Set(page.pictures.map((picture) => picture.key))) {
      pagesPainting.set(key, (pagesPainting.get(key) ?? 0) + 1);
    }
  }
  for (const page of pages) {
    page.pictures = page.pictures.filter((picture) => (pagesPainting.get(picture.key) ?? 0) < REPEATED_ON_PAGES);
  }
  return { pages, truncated };
};
