import type { Passage } from "./types";

/**
 * D-651: a file's tables, whole. A passage stays one row (or one item inside a long cell), so every row keeps
 * its own place, words and id; `style.table` says which table it is in and where. `tablesOf` puts the table
 * back together from those, blank rows and cells included, for whoever has to see all of it: what the buyer
 * wants filled in is what is blank.
 */

/** A merged cell: its first row and column, from 0, and how far it reaches. The shape a stored answer table uses too (D-463). */
export interface TableMerge {
  row: number;
  col: number;
  across: number;
  down: number;
}

/** Where a passage sits in its table. Rows and columns count from 1, as a person counts them. */
export interface TablePlace {
  /** The table's number in its file. */
  n: number;
  /** The row's number in its table; blank rows count, so a jump from 2 to 5 is two blank rows. */
  row: number;
  /** The column each tab-separated cell of the text starts in, when that is not simply 1, 2, 3. */
  at?: number[];
  /** Cells that start in this row and reach over more than one column or row. */
  merged?: { col: number; across: number; down: number }[];
  /** On the table's first passage only: its size, rows with no words included. */
  size?: { rows: number; columns: number };
  /** The file marks this row as a header row. */
  header?: true;
  /** The header row printed again at the top of a page; `row` is the row it repeats. */
  repeat?: true;
}

export interface TableGrid {
  n: number;
  /** The title printed above it ("Table 1-5: KPI Comparison Template"), or null. */
  caption: string | null;
  /** How many of the first rows are column headings; 0 when nothing says so. */
  header_rows: number;
  /** Every row as wide as the table. A blank cell, and a place a merged cell covers, is "". */
  rows: string[][];
  merges: TableMerge[];
  /** Which of the given passages are in it, by index. */
  passages: number[];
}

/** A cell as its file lays it out: its first column, from 1, and how far it reaches. */
export interface PlacedCell {
  col: number;
  across: number;
  down: number;
}

/** The place of a row (or of one cell of it) from the cells its text holds, in order. */
export function placeOf(n: number, row: number, cells: readonly PlacedCell[]): TablePlace {
  const merged = cells.filter((c) => c.across > 1 || c.down > 1).map(({ col, across, down }) => ({ col, across, down }));
  return { n, row, ...(cells.some((c, k) => c.col !== k + 1) ? { at: cells.map((c) => c.col) } : {}), ...(merged.length ? { merged } : {}) };
}

type Row = Pick<Passage, "text" | "shape" | "style">;

/** A title that numbers a table: "Table 1-5: …", "Exhibit B - …". */
const CAPTION = /^(table|form|exhibit|schedule|attachment|appendix|figure|matrix|worksheet)\s+[A-Z]?[\d.\-–]*[A-Z\d]?\b/i;

/** The tables of one file's passages, in reading order. */
export function tablesOf(passages: readonly Row[]): TableGrid[] {
  const own = new Map<number, number[]>();
  passages.forEach((p, k) => {
    const t = p.style.table;
    if (t) own.set(t.n, [...(own.get(t.n) ?? []), k]);
  });
  return [...own].map(([n, at]) => gridOf(passages, n, at));
}

function gridOf(passages: readonly Row[], n: number, own: number[]): TableGrid {
  const places = own.map((k) => {
    const place = passages[k].style.table!;
    const cells = passages[k].text.split("\t");
    // A row of a small table inside one cell: its words all belong to that cell.
    return { cells: place.at && place.at.length < cells.length ? [cells.join(" ")] : cells, style: passages[k].style, place };
  });
  const size = places.find((p) => p.place.size)?.place.size;
  const columns = Math.max(size?.columns ?? 1, ...places.map((p) => (p.place.at ? Math.max(...p.place.at) : p.cells.length)));
  const count = Math.max(size?.rows ?? 1, ...places.map((p) => p.place.row));
  const rows = Array.from({ length: count }, () => Array.from({ length: columns }, () => ""));
  const merges = new Map<string, TableMerge>();
  for (const { cells, place } of places) {
    if (place.repeat) continue;
    cells.forEach((words, k) => {
      const col = (place.at?.[k] ?? k + 1) - 1;
      const had = rows[place.row - 1][col];
      // A long cell cut into items: each item keeps its own line.
      rows[place.row - 1][col] = had && words ? `${had}\n${words}` : had || words;
    });
    for (const m of place.merged ?? []) merges.set(`${place.row}:${m.col}`, { row: place.row - 1, col: m.col - 1, across: m.across, down: m.down });
  }
  const printed = places.filter((p) => !p.place.repeat);
  return { n, caption: captionOf(passages, own[0]), header_rows: headerRows(printed, rows, [...merges.values()]), rows, merges: [...merges.values()], passages: own };
}

/** The title above the table: the nearest words before it, when they number it. */
function captionOf(passages: readonly Row[], first: number): string | null {
  for (let k = first - 1; k >= 0; k--) {
    const p = passages[k];
    if (p.shape === "furniture") continue;
    return !p.style.table && CAPTION.test(p.text) && p.text.length <= 200 ? p.text : null;
  }
  return null;
}

/**
 * The rows that name the columns: the ones the file marks. With no mark, the first row when each column has a name
 * and the look or the blanks below it say it is one: it is bold and the next row is not, or cells below it are blank.
 */
function headerRows(places: { style: Row["style"]; place: TablePlace }[], rows: string[][], merges: TableMerge[]): number {
  let marked = 0;
  while (places.some((p) => p.place.row === marked + 1 && p.place.header)) marked++;
  // A file that marks every row says nothing of which row is one.
  if (marked && marked < rows.length) return marked;
  // A title over the whole width sits above the row that names the columns.
  const title = merges.some((m) => m.row === 0 && m.col === 0 && m.across === rows[0].length && m.down === 1) ? 1 : 0;
  const names = rows[title];
  if (!names || rows.length < title + 2 || names.length < 2 || !names.every(Boolean)) return 0;
  const bold = (row: number) => places.filter((p) => p.place.row === row).some((p) => p.style.bold);
  const below = rows.slice(title + 1);
  const looks = bold(title + 1) && !bold(title + 2);
  return looks || below.some((r) => r.some((c) => !c)) ? title + 1 : 0;
}
