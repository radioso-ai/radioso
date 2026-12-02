import { loadDependency } from "./loadDependency.js";
import { multiply, textRun } from "./pdfPicturePlacement.js";

/** The pdf.js build `pdf-parse` reads text with: the same parser, so page text joins the same way. */
const pdfjs = loadDependency("pdf-parse/lib/pdf.js/v1.10.100/build/pdf.js");

/**
 * An image declaring more pixels than this is dropped by pdf.js before it is decoded, so a
 * decompression bomb never allocates. A 300 dpi scan of a full page fits.
 */
const MAX_IMAGE_PIXELS = 12_000_000;
/** An image covering this share of its page is the page itself: a scan, under the text layer OCR added. */
export const PAGE_COVERING_SHARE = 0.9;
/** An image painted on this many pages is the document's letterhead or logo, not a picture of its content. */
export const REPEATED_ON_PAGES = 3;
/** pdf.js `ImageKind`: how a decoded image's pixels are laid out. */
export const PIXEL_LAYOUTS = { 1: "gray1", 2: "rgb8", 3: "rgba8" };
/** Text rendering mode 3 draws nothing: the invisible text OCR lays over a scanned page. */
const INVISIBLE_TEXT = 3;

// pdf.js reads its settings from one process-wide object, which `pdf-parse` shares. No worker
// thread: pdf.js runs in this process, as it does for `pdf-parse`. Nothing is rendered, so no font
// is attached and no font program is compiled into a function.
const settings = pdfjs.PDFJS;
settings.disableWorker = true;
settings.disableFontFace = true;
settings.isEvalSupported = false;
settings.maxImageSize = MAX_IMAGE_PIXELS;
settings.verbosity = settings.VERBOSITY_LEVELS.errors;

export class BudgetSpent extends Error {}

/** Settles with `promise`, or rejects with `BudgetSpent` once the deadline passes. */
export const beforeDeadline = (promise, deadline, now) => {
  const remaining = deadline - now();
  if (remaining <= 0) return Promise.reject(new BudgetSpent());
  let timer;
  return Promise.race([
    promise,
    new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new BudgetSpent()), remaining);
    }),
  ]).finally(() => clearTimeout(timer));
};

/** A failure that is not the budget running out leaves the step's result empty, as `pdf-parse` leaves a page's text. */
export const orElse = (fallback) => (error) => {
  if (error instanceof BudgetSpent) throw error;
  return fallback;
};

const NO_TEXT = { text: "", runs: [] };

/**
 * A page's text as `pdf-parse` renders it (items on one line run together, a new line starts a new
 * row), with where each item sits in that text and on the page.
 */
const renderPageText = (textContent, toDevice) => {
  let lastY;
  let text = "";
  const runs = [];
  for (const item of textContent.items) {
    // pdf-parse's own test, loose equality and all, so the text matches what it stores.
    if (lastY && lastY != item.transform[5]) text += "\n";
    const start = text.length;
    text += item.str;
    lastY = item.transform[5];
    const run = textRun(item, start, text.length, toDevice);
    if (run) runs.push(run);
  }
  return { text, runs };
};

/** The page's text as `pdf-parse` stores it, with its runs; an unreadable text layer is empty. */
export const readPageText = (page, toDevice, deadline, now) =>
  beforeDeadline(
    page.getTextContent({ normalizeWhitespace: false, disableCombineTextItems: false })
      .then((textContent) => renderPageText(textContent, toDevice)),
    deadline,
    now,
  ).catch(orElse(NO_TEXT));

const PAINTS = new Set([20, 21, 22, 23, 24, 25, 26, 27]);
const FILLS_ONLY = new Set([22, 23]);

/** The straight segments a `constructPath` draws, in user space under `transform`. Curves are not rules. */
const pathSegments = (args, transform) => {
  const { OPS } = pdfjs;
  const [ops, coords] = args ?? [];
  if (!Array.isArray(ops) || !coords) return [];
  const point = (x, y) => [transform[0] * x + transform[2] * y + transform[4], transform[1] * x + transform[3] * y + transform[5]];
  const segments = [];
  let at = 0;
  let current = null;
  let start = null;
  for (const op of ops) {
    switch (op) {
      case OPS.moveTo:
        current = point(coords[at], coords[at + 1]);
        start = current;
        at += 2;
        break;
      case OPS.lineTo: {
        const next = point(coords[at], coords[at + 1]);
        if (current) segments.push({ from: current, to: next, filledRectangle: false });
        current = next;
        at += 2;
        break;
      }
      case OPS.curveTo:
        current = point(coords[at + 4], coords[at + 5]);
        at += 6;
        break;
      case OPS.curveTo2:
      case OPS.curveTo3:
        current = point(coords[at + 2], coords[at + 3]);
        at += 4;
        break;
      case OPS.closePath:
        if (current && start) segments.push({ from: current, to: start, filledRectangle: false });
        current = start;
        break;
      case OPS.rectangle: {
        const [x, y, width, height] = [coords[at], coords[at + 1], coords[at + 2], coords[at + 3]];
        const corners = [point(x, y), point(x + width, y), point(x + width, y + height), point(x, y + height)];
        corners.forEach((corner, index) => {
          segments.push({ from: corner, to: corners[(index + 1) % 4], filledRectangle: true, rectangle: corners });
        });
        current = corners[0];
        start = current;
        at += 4;
        break;
      }
      default:
        break;
    }
  }
  return segments;
};

/**
 * A painted path's straight segments as rules: a stroked segment is a rule as it is; a filled
 * rectangle is a rule only when it is thin (Word draws a table's borders as thin filled boxes), and
 * then it is its long middle line. Fills of anything else (shading, backgrounds) draw no rule.
 */
const rulesOf = (segments, fillOnly) => {
  if (!fillOnly) return segments.map(({ from, to }) => ({ from, to }));
  const rules = [];
  const seen = new Set();
  for (const segment of segments) {
    if (!segment.filledRectangle || seen.has(segment.rectangle)) continue;
    seen.add(segment.rectangle);
    const xs = segment.rectangle.map(([x]) => x);
    const ys = segment.rectangle.map(([, y]) => y);
    const [left, right, bottom, top] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    if (top - bottom <= THIN_RULE) rules.push({ from: [left, (top + bottom) / 2], to: [right, (top + bottom) / 2] });
    else if (right - left <= THIN_RULE) rules.push({ from: [(left + right) / 2, bottom], to: [(left + right) / 2, top] });
  }
  return rules;
};

/** A filled box at most this thick, in points, is a drawn line. */
const THIN_RULE = 2;

/**
 * The images a page paints, each once, with the size its dictionary declares, the share of the
 * page it covers (the unit square under the transform in force) and the transform of its largest
 * paint; whether the page draws invisible text; and the straight rules it strokes or fills, in user
 * space. Stencil masks and inline images (tiny by construction) are not images of the page's
 * content and are not listed.
 */
export const readPagePaints = (operatorList, pageArea) => {
  const { OPS } = pdfjs;
  const paints = new Map();
  const rules = [];
  let pending = [];
  let invisibleText = false;
  let transform = [1, 0, 0, 1, 0, 0];
  const saved = [];
  for (let index = 0; index < operatorList.fnArray.length; index += 1) {
    const args = operatorList.argsArray[index];
    const fn = operatorList.fnArray[index];
    if (PAINTS.has(fn)) {
      rules.push(...rulesOf(pending, FILLS_ONLY.has(fn)));
      pending = [];
      continue;
    }
    switch (fn) {
      case OPS.save:
        saved.push(transform);
        break;
      case OPS.restore:
        transform = saved.pop() ?? transform;
        break;
      case OPS.transform:
        transform = multiply(transform, args);
        break;
      case OPS.constructPath:
        pending.push(...pathSegments(args, transform));
        break;
      case OPS.endPath:
        pending = [];
        break;
      case OPS.paintFormXObjectBegin:
        saved.push(transform);
        if (Array.isArray(args?.[0]) && args[0].length === 6) transform = multiply(transform, args[0]);
        break;
      case OPS.paintFormXObjectEnd:
        transform = saved.pop() ?? transform;
        break;
      case OPS.setTextRenderingMode:
        invisibleText ||= args?.[0] === INVISIBLE_TEXT;
        break;
      case OPS.paintImageXObject: {
        const [objId, width, height] = args;
        const share = pageArea > 0 ? Math.abs(transform[0] * transform[3] - transform[1] * transform[2]) / pageArea : 0;
        const known = paints.get(objId);
        if (!known || share > known.share) paints.set(objId, { share, transform, width, height });
        break;
      }
      default:
        break;
    }
  }
  return { paints, invisibleText, rules };
};

export const decodedImage = (page, objId) => new Promise((resolve) => {
  page.objs.get(objId, resolve);
});

/** Opens a PDF for walking its pages, within the deadline; null when the deadline passed first. */
export const openPdf = async (buffer, deadline, now) => {
  // `none`: pdf.js decodes every image itself, JPEG included, rather than handing it to a browser.
  // A copy with its own memory: pdf.js reads past a small Buffer's view into the pool it shares.
  const loading = pdfjs.getDocument({ data: new Uint8Array(buffer), nativeImageDecoderSupport: "none" });
  // Destroying the load a spent budget gave up on rejects its promise once more; that is expected.
  loading.promise.catch(() => undefined);
  return beforeDeadline(loading.promise, deadline, now).catch(async (error) => {
    await loading.destroy();
    if (error instanceof BudgetSpent) return null;
    throw error;
  });
};
