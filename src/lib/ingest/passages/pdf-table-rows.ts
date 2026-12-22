import { attachMarkers, buildLines, CLOSED, lineFrom, lineText, right, segments, ws, type Block, type Line, type PdfPageRuns, type PdfRun } from "./pdf-lines";
import { leadingLabel } from "./labels";
import { cellFinder, pageGrids, sameColumns, type Grid, type GridCell } from "./pdf-tables";
import { placeOf } from "./tables";
import { countChars } from "./types";

/**
 * D-651: puts a page's words into the cells of the tables it draws, and joins a table that goes on over
 * a page break. Each row with words is one block with its cells kept apart, blank ones included, so a
 * column name printed on two lines stays one name. A row whose cell holds a long list is cut into the
 * list's items, each still marked with its row and column.
 */

interface CellBlocks {
  at: GridCell;
  lines: Line[];
  /** What the cell alone is cut into; used when its row is cut. */
  cuts: Block[];
  /** The cell's own blocks, in a row that is cut. */
  blocks: Block[];
  /** Its last block when that one started before the page break. */
  from?: Block;
}

export interface TableRowBlocks {
  cells: CellBlocks[];
  /** The row as one block, unless a cell in it was cut into items. */
  whole: Block | null;
  blocks: Block[];
}

export interface PageTable {
  grid: Grid;
  rows: TableRowBlocks[];
  /** Place of its first words in the file's drawing order; null when every cell is blank. */
  order: number | null;
}

export interface PageParts {
  page: number;
  /** Where the page's text can end: from a usual one inch margin up to a fifth of the page. */
  margin: [low: number, high: number];
  /** The page's lines that are in no table. */
  lines: Line[];
  tables: PageTable[];
}

/** Cuts lines into blocks as on any page. */
type Cut = (lines: Line[]) => Block[];
/** Whether a block carries on the one before the page break. */
type CarriesOn = (a: Block, b: Block) => boolean;

/** A run may reach this far over its cell's border, in points, before it counts as crossing it. */
const OVER = 4;
/** Points a row may miss the bottom of its page by and still be said to have had no room there. */
const ROOM = 12;
/** A cell with a list shorter than this, in characters, stays in its row: a few choices, not requirements. */
const LONG_LIST = 400;
/** A cell of several paragraphs longer than this is cut like any page: the model is shown only the start of a very long passage. */
const LONG_CELL = 1200;

/** The page's tables with their words, and the lines left over. A page that draws no table keeps its lines as they are. */
export function tablesOnPage(page: PdfPageRuns, lines: Line[], cut: Cut): PageParts {
  const none = { page: page.page, margin: [0.09, 0.2].map((share) => (page.bottom ?? 0) + share * page.height) as [number, number], lines, tables: [] };
  const grids = pageGrids(page.rules);
  if (!grids.length) return none;
  const furniture = new Set(lines.filter((l) => l.furniture).flatMap((l) => l.runs));
  const taken = new Set<PdfRun>();
  const tables: PageTable[] = [];
  for (const drawn of grids) {
    if (isFrame(drawn, page)) continue;
    const printed = headerCells(drawn, furniture);
    const filled = fill(drawn, page.runs.filter((r) => (!furniture.has(r) || printed.has(r)) && !taken.has(r)));
    if (!filled) continue;
    const { grid, own } = unmerged(page, drawn, filled);
    const words = [...own.values()].flat().filter((r) => !ws(r.str));
    // The page's own header box: nothing in it but what every page prints.
    if (furniture.size && words.every((r) => furniture.has(r)) && holds(drawn, furniture)) continue;
    for (const runs of own.values()) for (const r of runs) taken.add(r);
    tables.push({ grid, rows: rowsOf(page, grid, own, cut), order: words.length ? words.reduce((n, r) => Math.min(n, r.i), Infinity) : null });
  }
  if (!tables.length) return none;
  if (!taken.size) return { ...none, tables };
  const rest = attachMarkers(buildLines({ ...page, runs: page.runs.filter((r) => !taken.has(r)) }));
  for (const l of rest) if (l.runs.some((r) => !ws(r.str) && furniture.has(r))) l.furniture = true;
  return { ...none, lines: rest, tables };
}

/** A border around the page, its words in one cell from side to side: the page reads as any other. */
const isFrame = (g: Grid, page: PdfPageRuns) => g.cells.some((c) => c.across === g.xs.length - 1 && c.box[3] - c.box[1] > 0.5 * page.height);

const holds = (g: Grid, runs: Set<PdfRun>) => {
  const cellAt = cellFinder(g);
  return [...runs].some((r) => cellAt(r.x, r.y + 0.3 * r.size));
};

/**
 * A table's header row printed at the top of page after page looks like the page's own header. Repeated words in two
 * or more cells of one row are the table's.
 */
function headerCells(g: Grid, furniture: Set<PdfRun>): Set<PdfRun> {
  const cellAt = cellFinder(g);
  const rows = new Map<number, { columns: Set<number>; runs: PdfRun[] }>();
  for (const r of furniture) {
    const cell = ws(r.str) ? null : cellAt(r.x + r.w / 2, r.y + 0.3 * r.size);
    if (!cell) continue;
    const row = rows.get(cell.row) ?? { columns: new Set(), runs: [] };
    row.columns.add(cell.col);
    row.runs.push(r);
    rows.set(cell.row, row);
  }
  return new Set([...rows.values()].filter((r) => r.columns.size > 1).flatMap((r) => r.runs));
}

/** Each cell's runs, or null when the words do not sit in the cells: then the lines are not this text's borders. */
function fill(grid: Grid, runs: PdfRun[]): Map<GridCell, PdfRun[]> | null {
  const own = new Map<GridCell, PdfRun[]>(grid.cells.map((c) => [c, []]));
  const cellAt = cellFinder(grid);
  let words = 0;
  let crossing = 0;
  let turned = 0;
  for (const r of runs) {
    const y = r.y + (r.upright ? 0.3 * r.size : 0);
    const fits = (c: GridCell | null) => !!c && r.x >= c.box[0] - OVER && right(r) <= c.box[2] + OVER;
    const middle = r.upright ? cellAt(r.x + r.w / 2, y) : null;
    const cell = fits(middle) ? middle : cellAt(r.x + (r.upright ? Math.min(r.w / 2, 0.3 * r.size) : 0), y);
    if (!cell) continue;
    own.get(cell)!.push(r);
    if (ws(r.str)) continue;
    words++;
    if (!r.upright) turned++;
    else if (!fits(cell)) crossing++;
  }
  // A page printed sideways has its rows where this would see columns.
  return crossing > Math.max(1, 0.05 * words) || turned > words / 2 ? null : own;
}

/**
 * Rows with the lines between their cells left out, drawn as one long cell. One is a row of cells when its words
 * stand under two or more of the table's columns. Then so is a blank one, and one with words under a single column.
 * A title over the whole table has words across the columns' edges, or is the only such row.
 */
function unmerged(page: PdfPageRuns, grid: Grid, own: Map<GridCell, PdfRun[]>): { grid: Grid; own: Map<GridCell, PdfRun[]> } {
  const columnOf = (edges: number[]) => (x0: number, x1: number) => edges.slice(1).findIndex((e, k) => x0 >= edges[k] - OVER && x1 <= e + OVER);
  const long = [...own].filter(([cell]) => cell.across > 1).map(([cell, runs]) => {
    const edges = grid.xs.slice(cell.col, cell.col + cell.across + 1);
    const column = columnOf(edges);
    return { cell, runs, edges, column, columns: new Set(cellLines(page, runs).flatMap(segments).map((s) => column(s.x0, s.x1))) };
  });
  const apart = (l: (typeof long)[number]) => l.columns.size > 1 && !l.columns.has(-1);
  const lineless = long.some((l) => apart(l) && l.cell.across === grid.xs.length - 1);
  const split = new Map(long.filter((l) => apart(l) || (l.cell.across === grid.xs.length - 1 && !l.columns.has(-1) && (lineless || !l.columns.size))).map((l) => [l.cell, l]));
  if (!split.size) return { grid, own };
  const out = new Map<GridCell, PdfRun[]>();
  for (const [cell, runs] of own) {
    const l = split.get(cell);
    if (!l) out.set(cell, runs);
    else
      for (let k = 0; k < cell.across; k++)
        out.set({ ...cell, col: cell.col + k, across: 1, box: [l.edges[k], cell.box[1], l.edges[k + 1], cell.box[3]] }, runs.filter((r) => Math.max(l.column(r.x, right(r)), 0) === k));
  }
  return { grid: { ...grid, cells: [...out.keys()] }, own: out };
}

/** A cell's lines, top to bottom, whatever order the file draws them in. */
function cellLines(page: PdfPageRuns, runs: PdfRun[]): Line[] {
  if (!runs.some((r) => !ws(r.str))) return [];
  const lines = buildLines({ ...page, runs });
  if (runs.some((r) => !r.upright && !ws(r.str))) return lines;
  const out: Line[] = [];
  for (const l of lines.sort((a, b) => b.y - a.y || a.x0 - b.x0)) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.y - l.y) <= 0.4 * Math.max(last.size, l.size)) out[out.length - 1] = lineFrom(page.page, [...last.runs, ...l.runs].sort((a, b) => a.x - b.x));
    else out.push(l);
  }
  return out;
}

/** Whether a cell holds so much that each part of it has to be its own passage. */
function toCut({ cuts, lines }: CellBlocks): boolean {
  const chars = lines.reduce((n, l) => n + countChars(lineText(l)), 0);
  if (cuts.length < 2 || chars < LONG_LIST) return false;
  return chars >= LONG_CELL || cuts.filter((b) => b.labelled || b.detached).length >= 2 || cuts.filter((b) => b.shape === "table_row").length >= 2;
}

function rowsOf(page: PdfPageRuns, grid: Grid, own: Map<GridCell, PdfRun[]>, cut: Cut): TableRowBlocks[] {
  return Array.from({ length: grid.ys.length - 1 }, (_, row) => {
    const cells = grid.cells
      .filter((c) => c.row === row)
      .map((at): CellBlocks => {
        const lines = cellLines(page, own.get(at)!);
        return { at, lines, cuts: lines.length ? cut(lines) : [], blocks: [] };
      });
    const lines = cells.flatMap((c) => c.lines);
    if (!lines.length) return { cells, whole: null, blocks: [] };
    const whole: Block = { page: page.page, lines, shape: "table_row", x0: lines[0].x0, size: lines[0].size, labelled: false, cells: cells.map((c) => c.lines) };
    const out: TableRowBlocks = { cells, whole, blocks: [whole] };
    if (cells.some(toCut)) cutRow(out);
    return out;
  });
}

function cutRow(row: TableRowBlocks): void {
  for (const c of row.cells) c.blocks = c.cuts;
  row.whole = null;
  row.blocks = row.cells.flatMap((c) => c.blocks);
}

/** A table being put together over the file's pages. */
interface OpenTable {
  n: number;
  columns: number;
  rows: number;
  /** The rows it starts with, to know a header printed again on the next page. */
  start: TableRowBlocks[];
  first: TableRowBlocks;
  /** The words above it on its first page: its title, when they are printed again. */
  above: Set<string>;
  part: PageTable;
}

/** A title that says the table goes on: "Table 3 (continued)". */
const CONTINUED = /\bcont(inued|[\u2019']d|\.)/i;

const rowWords = (r: TableRowBlocks) => r.cells.map((c) => c.lines.map(lineText).join(" ")).join("\t");

/** Numbers the file's tables and their rows, and joins a table, and a row, that a page break cuts in two. */
export function linkTables(pages: PageParts[], carriesOn: CarriesOn): void {
  const { runsHead, floor } = pageEdges(pages);
  let count = 0;
  let open: OpenTable | null = null;
  const all: OpenTable[] = [];
  pages.forEach((page, k) => {
    const goesOn: OpenTable | null = open && k > 0 && pages[k - 1].page === page.page - 1 && !pages[k - 1].lines.some((l) => !runsHead(l) && l.y < bottomOf(open!.part.grid)) ? open : null;
    open = null;
    page.tables.forEach((part, j) => {
      const above = page.lines.filter((l) => !runsHead(l) && l.y > part.grid.ys[0]).map(lineText);
      const toTop = above.every((t) => CONTINUED.test(t) || goesOn?.above.has(t));
      const again: number = j === 0 && goesOn && toTop && sameColumns(goesOn.part.grid, part.grid) ? repeated(goesOn, part, bottomOf(goesOn.part.grid) - Math.min(Math.max(floor, page.margin[0]), page.margin[1])) : -1;
      const table: OpenTable | null = again >= 0 ? goesOn : part.order === null ? null : { n: ++count, columns: part.grid.xs.length - 1, rows: 0, start: part.rows, first: part.rows.find((r) => r.blocks.length)!, above: new Set(above), part };
      if (!table) return;
      if (again < 0) all.push(table);
      part.rows.slice(0, Math.max(again, 0)).forEach((r, i) => number(r, table.n, i + 1, true));
      const rest = part.rows.slice(Math.max(again, 0));
      const last = table.part.rows[table.part.rows.length - 1];
      if (again >= 0 && rest.length && joinSplitRow(last, rest[0], carriesOn)) for (const r of [last, rest.shift()!]) number(r, table.n, table.rows, false);
      for (const r of rest) number(r, table.n, ++table.rows, false);
      table.part = part;
      open = table;
    });
  });
  for (const { first, ...t } of all) first.blocks[0].place = { ...first.blocks[0].place!, size: { rows: t.rows, columns: t.columns } };
}

const bottomOf = (g: Grid) => g.ys[g.ys.length - 1];

/**
 * What the file's pages have in common: the lines printed at one place on page after page (a header drawn too low
 * to be taken for one), and how far down its pages are filled.
 */
function pageEdges(pages: PageParts[]): { runsHead: (l: Line) => boolean; floor: number } {
  const key = (l: Line) => `${Math.round(l.y)}|${lineText(l).replace(/\d+/g, "#")}`;
  const seen = new Map<string, number>();
  const bottoms: number[] = [];
  for (const p of pages) {
    for (const k of new Set(p.lines.map(key))) seen.set(k, (seen.get(k) ?? 0) + 1);
    const body = [...p.lines.filter((l) => !l.furniture).map((l) => l.y), ...p.tables.map((t) => bottomOf(t.grid))];
    if (body.length) bottoms.push(Math.min(...body));
  }
  const often = Math.max(3, Math.ceil(pages.length * 0.3));
  bottoms.sort((a, b) => a - b);
  return { runsHead: (l) => !!l.furniture || (seen.get(key(l)) ?? 0) >= often, floor: bottoms[Math.floor(bottoms.length * 0.1)] ?? 0 };
}

/**
 * How many rows at the top of `part` print the table's header again, or -1 when it is a table of its own: a second
 * copy of the same form, or one that had room to start on the page before (`left`, the space under the table there).
 */
function repeated(table: OpenTable, part: PageTable, left: number): number {
  let k = 0;
  while (k < part.rows.length && k < table.start.length && part.rows[k].blocks.length && rowWords(part.rows[k]) === rowWords(table.start[k])) k++;
  // The same rows all over again, not only the header with blank rows under it.
  if (k === part.rows.length || (k > 2 && !part.rows.slice(k).some((r) => r.blocks.length))) return -1;
  // The same labels down the first column under other values ("Name", "Role"): the next person's form.
  const label = (r: TableRowBlocks | undefined) => (r?.cells[0]?.at.col === 0 ? r.cells[0].lines.map(lineText).join(" ") : "");
  const labels = new Set([k, k + 1, k + 2].map((i) => (label(part.rows[i]) === label(table.start[i]) ? label(part.rows[i]) : "")).filter(Boolean));
  if (labels.size >= 2) return -1;
  const { ys } = part.grid;
  return left > ys[k] - ys[k + 1] + ROOM ? -1 : k;
}

function number(row: TableRowBlocks, n: number, at: number, repeat: boolean): void {
  const again = repeat ? { repeat: true as const } : {};
  if (row.whole) {
    // Joined to the row before the page break: that row has its number.
    if (!row.blocks.length) return;
    row.whole.place = { ...placeOf(n, at, row.cells.map((c) => ({ ...c.at, col: c.at.col + 1 }))), ...again };
    return;
  }
  for (const c of row.cells) for (const b of c.blocks) b.place = { ...placeOf(n, at, [{ ...c.at, col: c.at.col + 1 }]), at: [c.at.col + 1], ...again };
}

/**
 * A row cut in two by a page break: the first column is blank on the new page, or starts mid sentence, and the words carry
 * on a cell of the row before. A new row under a merged first cell also starts blank, so the words themselves have to say so.
 */
function joinSplitRow(before: TableRowBlocks | undefined, after: TableRowBlocks, carriesOn: CarriesOn): boolean {
  if (!before || !after.blocks.length || after.cells[0].at.col !== 0) return false;
  const first = after.cells[0].lines[0];
  if (first && !/^[a-z&]/.test(lineText(first))) return false;
  const pairs = after.cells.filter((c) => c.lines.length).map((c) => ({ after: c, before: before.cells.find((b) => b.at.col === c.at.col && b.at.across === c.at.across) }));
  if (pairs.some((p) => !p.before?.lines.length)) return false;
  if (before.whole && after.whole) {
    if (before.cells.length !== after.cells.length || !pairs.some((p) => runsOn(p.before!, p.after))) return false;
    let end = before.whole;
    while (end.carried) end = end.carried;
    end.carried = after.whole;
    // A third page's part of the same row finds the row's start here.
    after.whole = before.whole;
    after.blocks = [];
    return true;
  }
  // One side is cut into its parts, so the other is too, unless pages before have already joined it as one row.
  if (before.whole?.carried || (before.whole && !before.blocks.length)) return false;
  if (!pairs.some((p) => p.before && (runsOn(p.before, p.after) || goesOnList(p.before, p.after)))) return false;
  if (before.whole) cutRow(before);
  if (after.whole) cutRow(after);
  for (const p of pairs) {
    const a = p.before!.blocks[p.before!.blocks.length - 1] ?? p.before!.from;
    const b = p.after.blocks[0];
    let end = a;
    while (end?.carried) end = end.carried;
    if (!end || !b || !carriesOn(end, b)) continue;
    end.carried = b;
    p.after.blocks = p.after.blocks.slice(1);
    if (!p.after.blocks.length) p.after.from = a;
  }
  after.blocks = after.cells.flatMap((c) => c.blocks);
  return true;
}

/** Whether a cell's list goes on after the page break: another bullet, or the next number or letter. */
function goesOnList(a: CellBlocks, b: CellBlocks): boolean {
  const labels = a.cuts.map((c) => leadingLabel(lineText(c.lines[0]))).filter((l) => !!l);
  const [last, next] = [labels[labels.length - 1], leadingLabel(lineText(b.lines[0]))];
  if (!last || !next) return false;
  if (last.bullet || next.bullet) return last.bullet && next.bullet;
  const end = (l: string) => /(\d+|[a-z])$/i.exec(l)?.[0] ?? "";
  const [x, y] = [end(last.label!), end(next.label!)];
  return /^\d+$/.test(x) ? Number(y) === Number(x) + 1 : y.length === 1 && x.length === 1 && y.charCodeAt(0) === x.charCodeAt(0) + 1;
}

/** Whether a cell's last line runs on into the next page's: it stops mid sentence at the cell's edge, or the next starts in lower case. */
function runsOn(a: CellBlocks, b: CellBlocks): boolean {
  const last = a.lines[a.lines.length - 1];
  if (CLOSED.test(lineText(last))) return false;
  if (/^[a-z]/.test(lineText(b.lines[0]))) return true;
  const [x0, , x1] = a.at.box;
  return a.lines.length > 1 && last.x1 - x0 >= 0.8 * (x1 - x0);
}
