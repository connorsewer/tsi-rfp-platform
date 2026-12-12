import type ExcelJS from "exceljs";
import { cellText } from "@/lib/ingest/text/workbook";
import { sheetLayout, type QuestionnaireLayout } from "@/lib/ingest/text/xlsx";
import { parseRef } from "./xlsx-cells";

/**
 * D-505. Where a working copy's sheet went in the file that came back. Columns are found by the
 * header's words, so an inserted or deleted column moves the answers with it; rows by the
 * question's words, so inserted, deleted and sorted rows still match. Anything that cannot be
 * placed for certain is null, and the caller lists it rather than guess.
 */
export interface SheetMatch {
  /** The column in the file that came back for a column of the copy; null when it is gone or cannot be told apart. */
  col(ours: number): number | null;
  /** The copy's column for a column of the file that came back; null for a new one. */
  ourCol(theirs: number): number | null;
  /** The row in the file that came back for a question row of the copy; null when it cannot be placed for certain. */
  row(ours: number): number | null;
  /** The copy's row a row of the file that came back stands for, by its nearest placed neighbour; null for a new row. */
  ourRow(theirs: number): number | null;
}

export const sameWords = (text: string) => text.normalize("NFKC").replace(/ /g, " ").replace(/\s+/g, " ").trim().toLowerCase();

const words = (sheet: ExcelJS.Worksheet, row: number, col: number) => sameWords(cellText(sheet.getRow(row).getCell(col)));

/** The buyer's X columns (D-451), as numbers: they are answers, never words that tell a row apart. */
function markColumns(l: QuestionnaireLayout): number[] {
  const m = l.mark_columns;
  if (!m) return [];
  return [m.partial, m.fully, m.no, m.cost].flatMap((letter) => {
    const at = letter ? parseRef(`${letter}1`) : null;
    return at ? [at.col] : [];
  });
}

/** Each distinct header's column, 1-based; a header that repeats, or is empty, places no column. */
function byHeader(header: string[]): Map<string, number> {
  const seen = new Map<string, number[]>();
  header.forEach((h, i) => {
    const w = sameWords(h);
    if (w) seen.set(w, [...(seen.get(w) ?? []), i + 1]);
  });
  return new Map([...seen].filter(([, at]) => at.length === 1).map(([w, at]) => [w, at[0]]));
}

const trimmed = (header: string[]) => {
  const h = header.map(sameWords);
  while (h.length && !h[h.length - 1]) h.pop();
  return h;
};

/**
 * Null when the copy's sheet has no question column to match on, or the file that came back lost it.
 * D-592: a sheet with no questionnaire header (a form table) is matched by its rows' own words outside
 * `answerCells`, the columns that hold answer cells there.
 */
export function matchSheet(ours: ExcelJS.Worksheet, theirs: ExcelJS.Worksheet, answerCells: ReadonlySet<number> = new Set()): SheetMatch | null {
  const a = sheetLayout(ours);
  if (!a) return answerCells.size ? matchRows(ours, theirs, answerCells) : null;
  const b = sheetLayout(theirs);
  if (!b) return null;

  // Columns: the same header is the same columns; otherwise each one by its header's words.
  const ha = trimmed(a.header);
  const hb = trimmed(b.header);
  const same = ha.length === hb.length && ha.every((w, i) => w === hb[i]);
  const ourHeads = byHeader(a.header);
  const theirHeads = byHeader(b.header);
  const forward = new Map<number, number>();
  if (!same) for (const [w, c] of ourHeads) if (theirHeads.has(w)) forward.set(c, theirHeads.get(w)!);
  const backward = new Map([...forward].map(([o, t]) => [t, o]));
  const col = (c: number) => (same ? c : (forward.get(c) ?? null));
  const ourCol = (c: number) => (same ? c : (backward.get(c) ?? null));

  const q = { ours: a.question_column, theirs: col(a.question_column) };
  if (q.theirs === null) return null;
  const id = { ours: a.id_column, theirs: a.id_column ? col(a.id_column) : null };

  // Rows: every question row of the copy, by its words.
  const rowsOf = (sheet: ExcelJS.Worksheet, c: number) => {
    const out = new Map<string, number[]>();
    sheet.eachRow((_, n) => {
      const w = words(sheet, n, c);
      if (w) out.set(w, [...(out.get(w) ?? []), n]);
    });
    return out;
  };
  const ourRows = rowsOf(ours, q.ours);
  const theirRows = rowsOf(theirs, q.theirs);
  const placed = new Map<number, number>();
  const repeats: Array<[string, number]> = [];
  for (const [asked, at] of ourRows) {
    if (at.length > 1) {
      for (const r of at) repeats.push([asked, r]);
      continue;
    }
    const r = at[0];
    const there = theirRows.get(asked) ?? [];
    const t = words(theirs, r, q.theirs) === asked ? r : there.length === 1 ? there[0] : null;
    if (t !== null) placed.set(r, t);
  }
  // A question asked on more than one row ("Comments"; PECO's "Please identify one individual" over four
  // rows, each naming what goes in it) is placed by its id, else by the rest of the row's words, else only
  // where no row moved.
  const still = [...ourRows.values()].filter((at) => at.length === 1).every((at) => placed.get(at[0]) === at[0]);
  const answers = new Set([a.answer_column, a.yes_no_column, ...markColumns(a)].filter((c): c is number => c != null));
  /** The rows of `there` whose cells hold every word the copy's row holds outside its answers: typing in an empty cell does not unsettle it. */
  const sameRow = (r: number, there: number[]) => {
    const kept: Array<[number, string]> = [];
    for (let c = 1; c <= ours.columnCount; c++) {
      const w = answers.has(c) ? "" : words(ours, r, c);
      if (!w) continue;
      const tc = col(c);
      if (tc === null) return [];
      kept.push([tc, w]);
    }
    return there.filter((x) => kept.every(([tc, w]) => words(theirs, x, tc) === w));
  };
  for (const [asked, r] of repeats) {
    const there = theirRows.get(asked) ?? [];
    let t: number | null = null;
    const byId = id.ours && id.theirs && words(ours, r, id.ours) ? there.filter((x) => words(theirs, x, id.theirs!) === words(ours, r, id.ours!)) : [];
    const byRow = byId.length === 1 ? byId : sameRow(r, there);
    if (byRow.length === 1) t = byRow[0];
    else if (still && words(theirs, r, q.theirs) === asked) t = r;
    if (t !== null && ![...placed.values()].includes(t)) placed.set(r, t);
  }

  return { col, ourCol, row: (r) => placed.get(r) ?? null, ourRow: ourRowOf(placed, [[a.header_row, b.header_row]]) };
}

/** A row between placed rows stands for the copy's row at the same distance from its nearest placed neighbour. */
function ourRowOf(placed: ReadonlyMap<number, number>, fixed: Array<readonly [number, number]>): (n: number) => number | null {
  const anchors = [...fixed, ...[...placed].map(([o, t]) => [o, t] as const)].sort((x, y) => x[1] - y[1]);
  const fromTheirs = new Map([...placed].map(([o, t]) => [t, o]));
  return (n) => {
    if (fromTheirs.has(n)) return fromTheirs.get(n)!;
    const before = anchors.filter(([, t]) => t <= n).at(-1);
    const after = anchors.find(([, t]) => t > n);
    const from = before ? before[0] + (n - before[1]) : after ? after[0] - (after[1] - n) : n;
    // The copy's row there is a question that went elsewhere, or is not there at all: this row is new.
    return from < 1 || placed.has(from) ? null : from;
  };
}

/**
 * D-592: a sheet with no header to match columns by. Its columns are where they were; each row is placed by
 * every word it holds outside the answer columns (a form's labels), where those words are on one row only.
 * A row whose words repeat is placed only where it still is.
 */
function matchRows(ours: ExcelJS.Worksheet, theirs: ExcelJS.Worksheet, answers: ReadonlySet<number>): SheetMatch {
  const keyOf = (sheet: ExcelJS.Worksheet, n: number) => {
    const out: string[] = [];
    for (let c = 1; c <= Math.max(ours.columnCount, theirs.columnCount); c++) {
      if (answers.has(c)) continue;
      const w = words(sheet, n, c);
      if (w) out.push(`${c}:${w}`);
    }
    return out.join("\u0000");
  };
  const rowsOf = (sheet: ExcelJS.Worksheet) => {
    const out = new Map<string, number[]>();
    sheet.eachRow((_, n) => {
      const k = keyOf(sheet, n);
      if (k) out.set(k, [...(out.get(k) ?? []), n]);
    });
    return out;
  };
  const theirRows = rowsOf(theirs);
  const placed = new Map<number, number>();
  for (const [k, at] of rowsOf(ours)) {
    const there = theirRows.get(k) ?? [];
    for (const r of at) {
      const t = at.length === 1 && there.length === 1 ? there[0] : there.includes(r) ? r : null;
      if (t !== null) placed.set(r, t);
    }
  }
  const same = (c: number) => c;
  return { col: same, ourCol: same, row: (r) => placed.get(r) ?? null, ourRow: ourRowOf(placed, []) };
}
