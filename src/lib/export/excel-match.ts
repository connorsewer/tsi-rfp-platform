import type ExcelJS from "exceljs";
import { cellText } from "@/lib/ingest/text/workbook";
import { sheetLayout } from "@/lib/ingest/text/xlsx";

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

/** Null when the copy's sheet has no question column to match on, or the file that came back lost it. */
export function matchSheet(ours: ExcelJS.Worksheet, theirs: ExcelJS.Worksheet): SheetMatch | null {
  const a = sheetLayout(ours);
  const b = sheetLayout(theirs);
  if (!a || !b) return null;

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
  // A question asked on more than one row ("Comments") is placed by its id, or else only where no row moved.
  const still = [...ourRows.values()].filter((at) => at.length === 1).every((at) => placed.get(at[0]) === at[0]);
  for (const [asked, r] of repeats) {
    const there = theirRows.get(asked) ?? [];
    let t: number | null = null;
    if (id.ours && id.theirs) {
      const mine = words(ours, r, id.ours);
      const hits = mine ? there.filter((x) => words(theirs, x, id.theirs!) === mine) : [];
      t = hits.length === 1 ? hits[0] : null;
    } else if (still && words(theirs, r, q.theirs) === asked) t = r;
    if (t !== null) placed.set(r, t);
  }

  // A row between placed rows stands for the copy's row at the same distance from its nearest placed neighbour.
  const anchors = [[a.header_row, b.header_row] as const, ...[...placed].map(([o, t]) => [o, t] as const)].sort((x, y) => x[1] - y[1]);
  const fromTheirs = new Map([...placed].map(([o, t]) => [t, o]));
  const ourRow = (n: number): number | null => {
    if (fromTheirs.has(n)) return fromTheirs.get(n)!;
    const before = anchors.filter(([, t]) => t <= n).at(-1);
    const after = anchors.find(([, t]) => t > n);
    const from = before ? before[0] + (n - before[1]) : after ? after[0] - (after[1] - n) : n;
    // The copy's row there is a question that went elsewhere, or is not there at all: this row is new.
    return from < 1 || placed.has(from) ? null : from;
  };

  return { col, ourCol, row: (r) => placed.get(r) ?? null, ourRow };
}
