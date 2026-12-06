/**
 * The ruled tables a page draws, from the straight rules it paints alone: each a grid of at least
 * three horizontal rules each crossed by at least three vertical ones (two rows by two columns,
 * borders included). Underlines, a lone separator or a shaded panel are not a grid.
 */

/** A rule at most this far off horizontal or vertical, in points, still counts as one. */
const AXIS_TOLERANCE = 1;
/** A rule shorter than this, in points, is a tick or a glyph's stroke, not a border. */
const MIN_RULE_LENGTH = 8;
/** Rules this close, in points, are one border drawn in pieces (Word draws each cell's edge). */
const MERGE_DISTANCE = 1.5;
/** How far past a rule's end another may still cross it, in points. */
const CROSSING_SLACK = 2;
const MIN_GRID_LINES = 3;

/** Collinear pieces of one border as one line: `at` its fixed coordinate, `from`..`to` its span. */
const mergeLines = (lines) => {
  const sorted = [...lines].sort((left, right) => left.at - right.at || left.from - right.from);
  const merged = [];
  for (const line of sorted) {
    const last = merged.at(-1);
    if (last && Math.abs(line.at - last.at) <= MERGE_DISTANCE && line.from <= last.to + CROSSING_SLACK) {
      last.to = Math.max(last.to, line.to);
      continue;
    }
    merged.push({ ...line });
  }
  return merged;
};

const crosses = (horizontal, vertical) =>
  vertical.at >= horizontal.from - CROSSING_SLACK
  && vertical.at <= horizontal.to + CROSSING_SLACK
  && horizontal.at >= vertical.from - CROSSING_SLACK
  && horizontal.at <= vertical.to + CROSSING_SLACK;

/**
 * Each grid the rules draw, as the box it covers in the rules' own space: rows that share a column
 * crossing them are one table. Empty when the page draws no grid.
 */
export const ruledTables = (rules) => {
  const horizontals = [];
  const verticals = [];
  for (const { from, to } of rules) {
    const [x1, y1] = from;
    const [x2, y2] = to;
    if (![x1, y1, x2, y2].every(Number.isFinite)) continue;
    if (Math.abs(y1 - y2) <= AXIS_TOLERANCE && Math.abs(x1 - x2) >= MIN_RULE_LENGTH) {
      horizontals.push({ at: (y1 + y2) / 2, from: Math.min(x1, x2), to: Math.max(x1, x2) });
    } else if (Math.abs(x1 - x2) <= AXIS_TOLERANCE && Math.abs(y1 - y2) >= MIN_RULE_LENGTH) {
      verticals.push({ at: (x1 + x2) / 2, from: Math.min(y1, y2), to: Math.max(y1, y2) });
    }
  }
  if (horizontals.length < MIN_GRID_LINES || verticals.length < MIN_GRID_LINES) return [];
  const columns = mergeLines(verticals);
  const gridRows = mergeLines(horizontals)
    .map((row) => ({ row, crossing: columns.filter((column) => crosses(row, column)) }))
    .filter(({ crossing }) => crossing.length >= MIN_GRID_LINES);
  // Rows joined by a column they both cross belong to one grid.
  const grids = [];
  for (const { row, crossing } of gridRows) {
    const joined = grids.filter((grid) => crossing.some((column) => grid.columns.has(column)));
    const grid = { rows: [row], columns: new Set(crossing) };
    for (const other of joined) {
      grid.rows.push(...other.rows);
      for (const column of other.columns) grid.columns.add(column);
      grids.splice(grids.indexOf(other), 1);
    }
    grids.push(grid);
  }
  return grids.filter((grid) => grid.rows.length >= MIN_GRID_LINES).map(({ rows, columns: crossing }) => {
    const sides = [...crossing];
    return {
      left: Math.min(...rows.map((row) => row.from), ...sides.map((column) => column.at)),
      right: Math.max(...rows.map((row) => row.to), ...sides.map((column) => column.at)),
      low: Math.min(...rows.map((row) => row.at)),
      high: Math.max(...rows.map((row) => row.at)),
    };
  });
};
