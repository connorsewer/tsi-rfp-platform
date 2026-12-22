/**
 * D-651: finds the tables a PDF page draws, from the lines of their borders. Pure geometry: it takes the
 * page's straight lines and gives back grids of cells. A blank cell and a blank row have borders like any
 * other, so they are here even though no text is in them. Tables with no borders are not found here;
 * `pdf-layout.ts` still reads those from text that lines up.
 */

/** A page's straight lines in PDF user space, `h` as [x0, x1, y] and `v` as [y0, y1, x], and its shaded boxes as [x0, y0, x1, y1]. */
export interface PageRules {
  h: [number, number, number][];
  v: [number, number, number][];
  fills?: [number, number, number, number][];
}

/** One cell as drawn: its first row and column, how far it reaches, and its box [x0, y0, x1, y1]. */
export interface GridCell {
  /** From 0, the top row first. */
  row: number;
  col: number;
  across: number;
  down: number;
  box: [number, number, number, number];
}

export interface Grid {
  /** Column edges, left to right: one more than there are columns. */
  xs: number[];
  /** Row edges, top to bottom. */
  ys: number[];
  cells: GridCell[];
}

/** Lines this close, in points, are one border (a double line, or each cell's own border side by side). */
const SAME = 3;
/** The shortest line that can be a border: a dash or a tick is shorter. */
const SHORTEST = 6;
/** More columns than this is a form ruled into one box per letter, or a chart. */
const MAX_COLUMNS = 40;
const MAX_ROWS = 400;
/** More separate lines than this on a page is a drawing. */
const MAX_LINES = 2500;

type Rule = [from: number, to: number, at: number];

/** Pieces of one border drawn apart (one per cell, or dashes) become one line. */
function joined(rules: readonly Rule[]): Rule[] {
  const sorted = [...rules].sort((a, b) => a[2] - b[2] || a[0] - b[0]);
  const out: Rule[] = [];
  for (let k = 0; k < sorted.length; ) {
    // One border's pieces: each within half a point of the last, so a slow drift never joins two borders.
    let end = k + 1;
    while (end < sorted.length && sorted[end][2] - sorted[end - 1][2] <= 0.5 && sorted[end][2] - sorted[k][2] <= SAME / 2) end++;
    out.push(...flat(sorted.slice(k, end)));
    k = end;
  }
  return out.filter((r) => r[1] - r[0] >= SHORTEST);
}

/** The lines that touch each other, as groups: one table's borders each. */
function connected(h: Rule[], v: Rule[]): { h: Rule[]; v: Rule[] }[] {
  const parent = [...h, ...v].map((_, k) => k);
  const root = (k: number): number => {
    while (parent[k] !== k) k = parent[k] = parent[parent[k]];
    return k;
  };
  h.forEach(([x0, x1, y], i) =>
    v.forEach(([y0, y1, x], j) => {
      if (x >= x0 - SAME && x <= x1 + SAME && y >= y0 - SAME && y <= y1 + SAME) parent[root(i)] = root(h.length + j);
    }),
  );
  const groups = new Map<number, { h: Rule[]; v: Rule[] }>();
  const at = (k: number) => {
    const r = root(k);
    if (!groups.has(r)) groups.set(r, { h: [], v: [] });
    return groups.get(r)!;
  };
  h.forEach((r, i) => at(i).h.push(r));
  v.forEach((r, j) => at(h.length + j).v.push(r));
  return [...groups.values()].filter((g) => g.h.length && g.v.length);
}

/** Places within `SAME` of each other as one edge. */
function edges(places: number[]): number[] {
  const out: number[][] = [];
  for (const p of [...places].sort((a, b) => a - b)) {
    const last = out[out.length - 1];
    if (last && p - last[0] <= SAME) last.push(p);
    else out.push([p]);
  }
  return out.map((g) => g.reduce((n, p) => n + p, 0) / g.length);
}

/** The lines at each edge, pieces joined, so that a cell looks only at its own edges. */
const nearEdges = (rules: readonly Rule[], at: number[]): Rule[][] => at.map((e) => flat(rules.filter((r) => Math.abs(r[2] - e) <= SAME)));

/** Stretches along one edge that touch, as one. */
function flat(rules: Rule[]): Rule[] {
  const out: Rule[] = [];
  for (const r of rules.sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1] + SAME) last[1] = Math.max(last[1], r[1]);
    else out.push([...r]);
  }
  return out;
}

/** Whether lines cover at least half of [from, to]. */
const bordered = (rules: Rule[], from: number, to: number) => rules.reduce((n, r) => n + Math.max(0, Math.min(r[1], to) - Math.max(r[0], from)), 0) >= (to - from) / 2;

/**
 * Rows with no line between them. Word draws a table's side borders one piece a row, so where the pieces on both
 * sides end at one height, and no line is near, a row ends.
 */
function rowBreaks(raw: readonly Rule[], xs: number[], g: { h: Rule[]; v: Rule[] }): number[] {
  const [bottom, top] = [Math.min(...g.v.map((r) => r[0])), Math.max(...g.v.map((r) => r[1]))];
  const ends = (x: number) => raw.filter((r) => Math.abs(r[2] - x) <= SAME && r[1] - r[0] >= SHORTEST && r[0] >= bottom - SAME && r[1] <= top + SAME);
  const [left, right] = [ends(xs[0]), ends(xs[xs.length - 1])];
  const meets = (rules: Rule[], y: number) => rules.some((r) => Math.abs(r[1] - y) <= 1) && rules.some((r) => Math.abs(r[0] - y) <= 1);
  return edges(left.map((r) => r[0]).filter((y) => meets(left, y) && meets(right, y) && !g.h.some((r) => Math.abs(r[2] - y) <= SAME)));
}

/** One group of touching lines as a grid, or null when it is not a table (one box, an L shape, a drawing). */
function gridOf(g: { h: Rule[]; v: Rule[] }, raw: PageRules): Grid | null {
  // A table drawn with no line down its sides still ends where its rows' lines end, and one with no top line where its columns' do.
  const xs = edges([...g.v.map((r) => r[2]), Math.min(...g.h.map((r) => r[0])), Math.max(...g.h.map((r) => r[1]))]);
  const breaks = rowBreaks(raw.v, xs, g);
  const ys = edges([...g.h.map((r) => r[2]), ...breaks, Math.min(...g.v.map((r) => r[0])), Math.max(...g.v.map((r) => r[1]))]).reverse();
  const columns = xs.length - 1;
  const rows = ys.length - 1;
  if (columns < 2 || rows < 1 || columns > MAX_COLUMNS || rows > MAX_ROWS) return null;

  // Boxes with no border between them are one cell.
  const owner = Array.from({ length: rows * columns }, (_, k) => k);
  const root = (k: number): number => {
    while (owner[k] !== k) k = owner[k] = owner[owner[k]];
    return k;
  };
  const join = (a: number, b: number) => {
    const [p, q] = [root(a), root(b)];
    owner[Math.max(p, q)] = Math.min(p, q);
  };
  // Where a border is not drawn, the edge of a cell's shade stands for it; a shade alone never makes a row or a column.
  const fills = (raw.fills ?? []).filter(([x0, y0, x1, y1]) => x1 > xs[0] && x0 < xs[columns] && y1 > ys[rows] && y0 < ys[0]);
  const h = nearEdges([...g.h, ...fills.flatMap(([x0, y0, x1, y1]): Rule[] => [[x0, x1, y0], [x0, x1, y1]]), ...breaks.map((y): Rule => [xs[0], xs[columns], y])], ys);
  const v = nearEdges([...g.v, ...fills.flatMap(([x0, y0, x1, y1]): Rule[] => [[y0, y1, x0], [y0, y1, x1]])], xs);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < columns; c++) {
      if (c + 1 < columns && !bordered(v[c + 1], ys[r + 1], ys[r])) join(r * columns + c, r * columns + c + 1);
      if (r + 1 < rows && !bordered(h[r + 1], xs[c], xs[c + 1])) join(r * columns + c, (r + 1) * columns + c);
    }
  const places = new Map<number, [number, number][]>();
  for (let k = 0; k < owner.length; k++) {
    const r = root(k);
    if (!places.has(r)) places.set(r, []);
    places.get(r)!.push([Math.floor(k / columns), k % columns]);
  }
  const cells: GridCell[] = [];
  for (const own of places.values()) {
    const [row, col] = own[0];
    const down = Math.max(...own.map((p) => p[0])) - row + 1;
    const across = Math.max(...own.map((p) => p[1])) - col + 1;
    if (down * across !== own.length || own.some((p) => p[1] < col)) return null;
    cells.push({ row, col, across, down, box: [xs[col], ys[row + down], xs[col + across], ys[row]] });
  }
  return withoutEmptyEdges({ xs, ys, cells });
}

/** A row or column edge that no cell starts at (a line's stray end) is dropped, so the counts are the ones a person sees. */
function withoutEmptyEdges(g: Grid): Grid | null {
  const cols = [...new Set(g.cells.map((c) => c.col))].sort((a, b) => a - b);
  const rows = [...new Set(g.cells.map((c) => c.row))].sort((a, b) => a - b);
  if (cols.length < 2) return null;
  const span = (starts: number[], from: number, n: number) => starts.filter((s) => s >= from && s < from + n).length;
  return {
    xs: [...cols.map((c) => g.xs[c]), g.xs[g.xs.length - 1]],
    ys: [...rows.map((r) => g.ys[r]), g.ys[g.ys.length - 1]],
    cells: g.cells
      .map((c) => ({ ...c, col: cols.indexOf(c.col), row: rows.indexOf(c.row), across: span(cols, c.col, c.across), down: span(rows, c.row, c.down) }))
      .sort((a, b) => a.row - b.row || a.col - b.col),
  };
}

const inside = (a: Grid, b: Grid) => a !== b && a.xs[0] >= b.xs[0] - SAME && a.xs.at(-1)! <= b.xs.at(-1)! + SAME && a.ys[0] <= b.ys[0] + SAME && a.ys.at(-1)! >= b.ys.at(-1)! - SAME;

/** The tables a page draws, top to bottom. A table drawn inside another table's cell is part of that cell. */
export function pageGrids(rules: PageRules | undefined): Grid[] {
  if (!rules) return [];
  const h = joined(rules.h);
  const v = joined(rules.v);
  if (h.length + v.length > MAX_LINES) return [];
  const grids = connected(h, v).map((g) => gridOf(g, rules)).filter((g): g is Grid => !!g);
  return grids.filter((g) => !grids.some((o) => inside(g, o))).sort((a, b) => b.ys[0] - a.ys[0] || a.xs[0] - b.xs[0]);
}

/** Finds the cell that holds a place on the page; null outside the table. */
export function cellFinder(g: Grid): (x: number, y: number) => GridCell | null {
  const columns = g.xs.length - 1;
  const at: GridCell[] = [];
  for (const c of g.cells) for (let r = c.row; r < c.row + c.down; r++) for (let k = c.col; k < c.col + c.across; k++) at[r * columns + k] = c;
  return (x, y) => {
    const col = g.xs.findIndex((e, k) => k < columns && x >= e && x < g.xs[k + 1]);
    const row = g.ys.findIndex((e, k) => k + 1 < g.ys.length && y < e && y >= g.ys[k + 1]);
    return col < 0 || row < 0 ? null : (at[row * columns + col] ?? null);
  };
}

/** Whether two grids have the same columns: how a table that goes on over the page is known. */
export function sameColumns(a: Grid, b: Grid): boolean {
  return a.xs.length === b.xs.length && a.xs.every((x, k) => Math.abs(x - b.xs[k]) <= SAME);
}
