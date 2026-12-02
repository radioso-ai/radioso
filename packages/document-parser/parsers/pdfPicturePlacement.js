/**
 * Where a picture a PDF page paints falls in that page's text, worked out from geometry alone: the
 * box the picture covers and the place each run of text is drawn. Everything is compared in the
 * page's device space (its viewport at scale 1: the page's rotation applied, y growing down the
 * page), so "above" and "below" mean what a reader sees.
 */

/** `m` after `n`: the matrix that applies `n`, then `m`, in pdf.js's `[a b c d e f]` form. */
export const multiply = (m, n) => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];

const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

const finite = (...values) => values.every(Number.isFinite);

/** The device-space box a paint covers: the unit square under `transform`, then `toDevice`. */
export const paintedBox = (transform, toDevice) => {
  const matrix = multiply(toDevice, transform);
  const corners = [apply(matrix, 0, 0), apply(matrix, 1, 0), apply(matrix, 0, 1), apply(matrix, 1, 1)];
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  const box = { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
  return finite(box.left, box.right, box.top, box.bottom) ? box : null;
};

/**
 * A pdf.js text item as a run of the page's text: its `[start, end)` in that text, the device y of
 * its baseline, and the device x span from its origin along its advance. An empty item, or one
 * whose numbers are not finite, places nothing.
 */
export const textRun = (item, start, end, toDevice) => {
  const [a, b, , , x, y] = item.transform ?? [];
  if (end <= start || !finite(a, b, x, y)) return null;
  const scale = Math.hypot(a, b);
  const advance = Number.isFinite(item.width) && scale > 0 ? item.width / scale : 0;
  const [originX, baseline] = apply(toDevice, x, y);
  const [endX] = apply(toDevice, x + a * advance, y + b * advance);
  if (!finite(originX, baseline, endX)) return null;
  return { start, end, baseline, left: Math.min(originX, endX), right: Math.max(originX, endX) };
};

const sharesColumn = (run, box) => run.left < box.right && box.left < run.right;

/**
 * The offset in its page's text where a picture covering `box` sits: the start of the first run
 * below the picture's middle, else the end of the last run above it. Runs that share the picture's
 * horizontal span are its column and are read first, so a picture in one column of a two-column
 * page lands before the text under it there. Null when the page has no text to place it against.
 */
export const pictureOffsetInPage = (box, runs) => {
  if (!box || runs.length === 0) return null;
  const column = runs.filter((run) => sharesColumn(run, box));
  const candidates = column.length > 0 ? column : runs;
  const middle = (box.top + box.bottom) / 2;
  let below = null;
  let above = null;
  for (const run of candidates) {
    if (run.baseline > middle) {
      if (!below || run.baseline < below.baseline || (run.baseline === below.baseline && run.start < below.start)) below = run;
    } else if (!above || run.baseline > above.baseline || (run.baseline === above.baseline && run.end > above.end)) {
      above = run;
    }
  }
  return below?.start ?? above?.end ?? null;
};
