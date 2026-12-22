import { hasPlacesToFill } from "@/lib/extract/fill-tables";
import { rfpBlocks, tableAt, tableMd, type TableBlock } from "@/lib/text/rich";
import type { Merge } from "@/lib/text/table-spans";

/**
 * D-651, part 3: a question that holds a table to fill in is answered with that table. The model fills it; this
 * module holds the draft to the buyer's columns and rows, since a prompt is a request and not a guarantee.
 */

export interface TableToFill {
  /** The line right above it ("Table 1-5: KPI Comparison Template"). */
  title: string | null;
  /** The header's words, none when the table has no header. */
  columns: string[];
  /** It ends in blank rows, so the answer has as many rows as it needs. */
  grows: boolean;
  table: TableBlock;
}

/** The one table a question asks TSI to fill in, or null. With two, which one is meant is not clear. */
export function tableToFill(question: string): TableToFill | null {
  const blocks = question.includes("|") ? rfpBlocks(question) : [];
  const tables = blocks.flatMap((b, k) => (b.type === "table" && hasPlacesToFill({ ...b, header_rows: b.header ? 1 : 0 }) ? [{ b, k }] : []));
  if (tables.length !== 1) return null;
  const { b, k } = tables[0];
  const above = blocks[k - 1];
  return { title: above?.type === "words" ? above.text.split("\n").at(-1)! : null, columns: b.header ? b.rows[0] : [], grows: fixedRows(b) < b.rows.length, table: b };
}

const filled = (row: readonly string[]) => row.some((c) => c.trim());

/** How many rows, header included, come before the blank ones at the end. */
function fixedRows(t: TableBlock): number {
  let n = t.rows.length;
  while (n > (t.header ? 1 : 0) && !filled(t.rows[n - 1])) n--;
  return n;
}

/** A cell as compared: without its citations, bold marks, end colon and case. */
const plain = (cell: string) => cell.replace(/\[[^\]]*\]/g, "").replace(/[*_]+/g, "").replace(/\s+/g, " ").trim().replace(/:$/, "").trim().toLowerCase();
const same = (a: string, b: string) => plain(a) === plain(b);

const covers = (m: Merge, row: number, col: number) => (m.row !== row || m.col !== col) && row >= m.row && row < m.row + m.down && col >= m.col && col < m.col + m.across;

interface Found {
  start: number;
  end: number;
  /** The rows under the header. */
  rows: string[][];
  /** For each of the buyer's columns, the draft's column, or -1. */
  from: number[];
  dropped: string[];
  /** The draft's names for columns known only by their place, beside the buyer's. */
  renamed: string[];
}

/** The draft's column for each of the buyer's, by name; a column the draft renamed is known by its place. */
function columnsFrom(buyer: readonly string[], draft: readonly string[]): number[] {
  const used = new Set<number>();
  const named = buyer.map((name) => {
    const c = name.trim() ? draft.findIndex((x, k) => !used.has(k) && same(x, name)) : -1;
    if (c >= 0) used.add(c);
    return c;
  });
  return named.map((c, place) => (c < 0 && draft.length === buyer.length && !used.has(place) ? place : c));
}

/** The draft's own copy of the table: the one that shares the most of the buyer's column names and row labels. */
function findIn(lines: readonly string[], t: TableToFill): Found | null {
  const [top, ...under] = t.table.rows;
  const labels = (t.table.header ? under : t.table.rows).flatMap((r) => r.find((c) => c.trim()) ?? []);
  let most = 0;
  let best: Found | null = null;
  for (let start = 0; start < lines.length; start++) {
    const at = lines[start].trimStart().startsWith("|") ? tableAt(lines, start) : null;
    if (!at) continue;
    const { header, rows } = at.block;
    const names = t.columns.filter((c) => c.trim() && rows[0].some((x) => same(x, c))).length;
    // A draft may leave the header's rule line out.
    const headed = header || names > 0;
    const body = headed ? rows.slice(1) : rows;
    const shared = names + labels.filter((l) => body.some((r) => r.some((c) => same(c, l)))).length;
    const score = shared || (!headed && rows[0].length === top.length ? 0.5 : 0);
    if (score > most) {
      const from = t.table.header && headed ? columnsFrom(top, rows[0]) : top.map((_, c) => c);
      most = score;
      best = {
        start,
        end: at.end,
        rows: body,
        from,
        dropped: headed ? rows[0].filter((c, k) => c.trim() && !from.includes(k)) : [],
        renamed: t.table.header && headed ? from.flatMap((c, k) => (c >= 0 && rows[0][c].trim() && !same(rows[0][c], top[k]) ? [`${rows[0][c]} (${top[k].trim() || "no name"})`] : [])) : [],
      };
    }
    start = at.end - 1;
  }
  return best;
}

/** Whether an answer still holds the buyer's table as the buyer set it out. */
export const holdsTable = (t: TableToFill, answer: string) => findIn(answer.split("\n"), t) !== null && fitTable(t, answer).text === answer;

const MOST_NAMED = 6;
const list = (items: string[]) => (items.length > MOST_NAMED ? `${items.slice(0, MOST_NAMED).join(", ")} and ${items.length - MOST_NAMED} more` : items.join(", "));

/** The draft with the buyer's table in it: every column and labelled row, in order, and what a reviewer has to know. */
export function fitTable(t: TableToFill, answer: string): { text: string; notes: string[] } {
  const { header, merges } = t.table;
  const first = header ? 1 : 0;
  const fixed = fixedRows(t.table);
  const lines = answer.split("\n");
  const found = findIn(lines, t);
  const drafted = (found?.rows ?? []).filter(filled).map((r) => found!.from.map((c) => (c >= 0 ? (r[c] ?? "") : "")));
  const left = new Set(drafted);
  const take = (match: (r: string[]) => boolean) => {
    const mine = drafted.find((r) => left.has(r) && match(r));
    if (mine) left.delete(mine);
    return mine;
  };
  const labelled = t.table.rows.slice(first, fixed).filter(filled);
  const labelAt = (buyer: string[]) => buyer.findIndex((c) => c.trim());
  // First every row that repeats all of the buyer's words. Then a row known by its label alone, where only one has it.
  const mineFor = new Map(labelled.map((buyer) => [buyer, take((r) => buyer.every((c, col) => !c.trim() || same(r[col], c)))]));
  for (const buyer of labelled) {
    const at = labelAt(buyer);
    if (!mineFor.get(buyer) && labelled.filter((b) => same(b[at], buyer[at])).length === 1) mineFor.set(buyer, take((r) => same(r[at], buyer[at])));
  }
  const rows = t.table.rows.slice(0, fixed).map((buyer, k) => {
    const mine = mineFor.get(buyer);
    if (!mine) return buyer;
    return buyer.map((c, col) => (c.trim() || merges.some((m) => covers(m, k, col)) ? c : mine[col]));
  });
  const extra = [...left];
  if (t.grows) rows.push(...(extra.length ? extra : t.table.rows.slice(fixed)));
  const table = tableMd({ header, rows, merges: merges.filter((m) => m.row + m.down <= rows.length) });

  const notes: string[] = [];
  if (found?.dropped.length) notes.push(`The draft had columns the RFP's table does not have, so they were left out: ${list(found.dropped)}.`);
  if (found?.renamed.length) notes.push(`The draft named columns in its own words, so check that these belong under the RFP's column in brackets: ${list(found.renamed)}.`);
  if (!t.grows && extra.length) notes.push(`The draft had rows the RFP's table does not have, so they were left out: ${list(extra.map((r) => r.find((c) => c.trim())!))}.`);
  const answered = rows.some((r, k) => k >= first && r.some((c, col) => c.trim() && !t.table.rows[k]?.[col]?.trim()));
  const open = rows.flatMap((r, k) => (k < first || !filled(r) ? [] : r.flatMap((c, col) => (c.trim() || merges.some((m) => covers(m, k, col)) ? [] : [[t.columns[col], r.find((x) => x.trim())].filter(Boolean).map((x, i) => (i ? `(${x})` : x)).join(" ")]))));
  if (!answered) notes.push("The RFP's table is in the answer, but no row is filled in yet.");
  else if (open.length) notes.push(`The table still has empty cells to fill before it goes out: ${list(open)}.`);

  const text = found ? [...lines.slice(0, found.start), table, ...lines.slice(found.end)].join("\n") : `${answer.trim()}\n\n${table}`.trim();
  return { text, notes };
}
