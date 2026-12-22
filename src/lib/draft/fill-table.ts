import { hasPlacesToFill } from "@/lib/extract/fill-tables";
import { rfpBlocks, rowsAsWords, tableAt, tableMd, type TableBlock } from "@/lib/text/rich";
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
  around: string;
  table: TableBlock;
}

/** The one table a question asks TSI to fill in, or null, with the question's words `around` it. With two, which one is meant is not clear. */
export function tableToFill(question: string): TableToFill | null {
  const blocks = question.includes("|") ? rfpBlocks(question) : [];
  const tables = blocks.flatMap((b, k) => (b.type === "table" && hasPlacesToFill({ ...b, header_rows: b.header ? 1 : 0 }) ? [{ b, k }] : []));
  if (tables.length !== 1) return null;
  const { b, k } = tables[0];
  const above = blocks[k - 1];
  return { title: above?.type === "words" ? above.text.split("\n").at(-1)! : null, columns: b.header ? b.rows[0] : [], grows: fixedRows(b) < b.rows.length, around: blocks.flatMap((x) => (x === b ? [] : [x.type === "words" ? x.text : rowsAsWords(tableMd(x))])).join("\n"), table: b };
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

/** The rows as a person reads them: a cell under a merged one says what the merged one says. */
const read = (t: Pick<TableBlock, "rows" | "merges">) => t.rows.map((r, row) => r.map((c, col) => {
  const m = t.merges.find((x) => covers(x, row, col));
  return m ? t.rows[m.row][m.col] : c;
}));

interface Found {
  start: number;
  end: number;
  /** The rows under the header, as read. */
  rows: string[][];
  /** For each of the buyer's columns, the draft's column, or -1. Null when the draft does not say which is which. */
  from: number[] | null;
  names: string[] | null;
}

/** The draft's column for each of the buyer's. A name used more than once counts only when the draft has it as often: any other match is a guess. */
function columnsFrom(buyer: readonly string[], draft: readonly string[]): number[] {
  const at = (names: readonly string[], name: string) => names.flatMap((x, k) => (same(x, name) ? [k] : []));
  const named = buyer.map((name, k) => {
    const [mine, theirs] = [at(buyer, name), at(draft, name)];
    return name.trim() && mine.length === theirs.length ? theirs[mine.indexOf(k)] : -1;
  });
  return named.map((c, place) => (c < 0 && draft.length === buyer.length && !named.includes(place) ? place : c));
}

/** The draft's own copy of the table: the one that shares the most of the buyer's column names and row labels. */
function findIn(lines: readonly string[], t: TableToFill): Found | null {
  const width = t.table.rows[0].length;
  const labels = (t.table.header ? t.table.rows.slice(1) : t.table.rows).flatMap((r) => r.find((c) => c.trim()) ?? []);
  let most = 0;
  let best: Found | null = null;
  for (let start = 0; start < lines.length; start++) {
    const at = lines[start].trimStart().startsWith("|") ? tableAt(lines, start) : null;
    if (!at) continue;
    const rows = read(at.block);
    const shares = t.columns.filter((c) => c.trim() && rows[0].some((x) => same(x, c))).length;
    // A draft may leave out the line under the header, or draw one where the buyer has no header.
    const headed = t.table.header && (at.block.header || shares > 0);
    const body = headed ? rows.slice(1) : rows;
    const shared = shares + labels.filter((l) => body.some((r) => r.some((c) => same(c, l)))).length;
    const score = shared || (!at.block.header && rows[0].length === width ? 0.5 : 0);
    if (score > most) {
      most = score;
      const byPlace = rows[0].length === width ? rows[0].map((_, c) => c) : null;
      best = { start, end: at.end, rows: body, from: headed ? columnsFrom(read(t.table)[0], rows[0]) : byPlace, names: headed ? rows[0] : null };
    }
    start = at.end - 1;
  }
  return best;
}

/** Whether an answer's table shows every word of the buyer's, each under its own column and in its own row. `findIn` alone is a best guess. The fullest row is placed first, since a row with one word fits many. */
export function showsTable(t: TableToFill, answer: string): boolean {
  const found = findIn(answer.split("\n"), t);
  const from = found?.from;
  if (!found || !from) return false;
  if (!t.columns.every((name, k) => !name.trim() || (from[k] >= 0 && same(found.names?.[from[k]] ?? "", name)))) return false;
  const words = (row: string[]) => row.filter((c) => c.trim()).length;
  const left = [...found.rows];
  return read(t.table).slice(t.table.header ? 1 : 0).filter(filled).sort((a, b) => words(b) - words(a)).every((row) => {
    const at = left.findIndex((r) => row.every((c, k) => !c.trim() || same(r[from[k]] ?? "", c)));
    return at >= 0 && left.splice(at, 1).length > 0;
  });
}

/** Whether an answer still holds the buyer's table as the buyer set it out. */
export const holdsTable = (t: TableToFill, answer: string) => findIn(answer.split("\n"), t) !== null && fitTable(t, answer).text === answer;

/** Which drafted row answers each of the buyer's labelled rows. A row that could be one of two answers neither. */
function rowsFrom(buyer: readonly string[][], merges: readonly Merge[], drafted: readonly string[][]): { mine: Map<string[], string[]>; left: string[][] } {
  // Under a label the buyer merged over several rows, a draft may leave the cell blank: it still means that label.
  const down = new Set(merges.filter((m) => m.down > 1).map((m) => m.col));
  const meant = new Map<string[], string[]>();
  drafted.forEach((r, k) => meant.set(r, r.map((c, col) => c.trim() || !down.has(col) || k === 0 ? c : meant.get(drafted[k - 1])![col])));
  const fixed = (row: string[]) => row.flatMap((c, col) => (c.trim() ? [col] : []));
  const agrees = (row: string[], r: string[]) => fixed(row).every((col) => same(meant.get(r)![col], row[col]));
  const alike = (row: string[]) => buyer.filter((b) => b.every((c, col) => same(c, row[col])));
  // The buyer's row with the most words that a drafted row repeats: "Calls, inbound" is never taken for "Calls".
  const most = [...buyer].sort((x, y) => fixed(y).length - fixed(x).length);
  const kind = new Map<string[], string[]>();
  for (const b of buyer) kind.set(b, alike(b)[0]);
  for (const r of drafted) {
    const row = most.find((b) => agrees(b, r));
    if (row) kind.set(r, alike(row)[0]);
  }
  const twice = new Set(buyer.filter((b) => alike(b).length > 1));
  const repeated = (r: string[]) => twice.has(kind.get(r)!);

  const mine = new Map<string[], string[]>();
  const taken = new Set<string[]>();
  const place = (row: string[], theirs: string[][]) => {
    if (theirs.length !== 1) return;
    mine.set(row, theirs[0]);
    taken.add(theirs[0]);
  };
  const single = buyer.filter((b) => !repeated(b));
  for (const row of single) place(row, drafted.filter((r) => kind.get(r) === row));
  // A row known by its label alone, when the draft left the buyer's other words out and one row on each side has it.
  for (const row of single) {
    const [label] = fixed(row);
    if (mine.has(row) || buyer.filter((b) => same(b[label], row[label])).length !== 1) continue;
    const theirs = drafted.filter((r) => !taken.has(r) && same(meant.get(r)![label], row[label]));
    place(row, theirs.filter((r) => theirs.length === 1 && fixed(row).every((col) => !meant.get(r)![col].trim() || same(meant.get(r)![col], row[col]))));
  }
  // A repeated row is known by its section: the row above that is not repeated, and every row between the two.
  const sections = (rows: readonly string[][]) => {
    const all = new Map<string[], { head?: string[]; rows: string[][]; at: number }>();
    let now: { head?: string[]; rows: string[][] } = { rows: [] };
    for (const r of rows) {
      if (repeated(r)) all.set(r, { ...now, at: now.rows.push(r) - 1 });
      else now = { head: r, rows: [] };
    }
    return all;
  };
  const [ours, theirs] = [sections(buyer), sections(drafted)];
  const alikeIn = (rows: string[][], row: string[]) => rows.filter((r) => kind.get(r) === kind.get(row)).length;
  for (const [row, own] of ours) {
    place(row, [...theirs].flatMap(([r, its]) => {
      const placed = kind.get(r) === kind.get(row) && its.at === own.at && its.head === (own.head && (mine.get(own.head) ?? own.head));
      return placed && own.rows.slice(0, own.at).every((b, k) => kind.get(b) === kind.get(its.rows[k])) && alikeIn(own.rows, row) === alikeIn(its.rows, r) ? [r] : [];
    }));
  }
  return { mine, left: drafted.filter((r) => !taken.has(r)) };
}

const MOST_NAMED = 6;
const list = (items: string[], between = ", ") => (items.length > MOST_NAMED ? `${items.slice(0, MOST_NAMED).join(between)} and ${items.length - MOST_NAMED} more` : items.join(between));
const inWords = ([label, ...cells]: string[]) => (cells.length ? `${label}: ${cells.join(", ")}` : label);

/**
 * The draft with the buyer's table in it: every column and labelled row, in order, and what a reviewer has to know.
 * A value goes in a cell only when its row and its column are certain. Any other is named in a note.
 */
export function fitTable(t: TableToFill, answer: string): { text: string; notes: string[] } {
  const { header, merges } = t.table;
  const first = header ? 1 : 0;
  const fixed = fixedRows(t.table);
  const words = read(t.table);
  const labelled = words.slice(first, fixed).filter(filled);
  const lines = answer.split("\n");
  const found = findIn(lines, t);
  const from = found?.from ?? null;
  const drafted = (found?.rows ?? []).filter(filled);
  const { mine, left } = rowsFrom(labelled, merges.filter((m) => m.row >= first), from ? drafted.map((r) => from.map((c) => (c >= 0 ? r[c] : ""))).filter(filled) : []);

  const rows = t.table.rows.slice(0, fixed).map((buyer, k) => {
    const answered = mine.get(words[k]);
    return answered ? buyer.map((c, col) => (c.trim() || merges.some((m) => covers(m, k, col)) ? c : answered[col])) : buyer;
  });
  const isEntry = (r: string[]) => t.grows && !labelled.some((b) => b.some((c, col) => c.trim() && same(c, r[col])));
  const entries = left.filter(isEntry);
  if (t.grows) rows.push(...(entries.length ? entries : t.table.rows.slice(fixed)));
  const table = tableMd({ header, rows, merges: merges.filter((m) => m.row + m.down <= rows.length) });

  const notes: string[] = [];
  const names = found?.names;
  if (from && names) {
    const unused = names.flatMap((name, c) => (from.includes(c) ? [] : [[name.trim() || "(no name)", ...drafted.map((r) => r[c].trim()).filter(Boolean)]])).filter((x) => x.length > 1);
    if (unused.length) notes.push(`The draft had columns that do not match one column of the RFP's table, so they were left out: ${list(unused.map(inWords), "; ")}.`);
    const renamed = from.flatMap((c, k) => (c >= 0 && names[c].trim() && !same(names[c], words[0][k]) ? [`${names[c]} (${words[0][k].trim() || "no name"})`] : []));
    if (renamed.length) notes.push(`The draft named columns in its own words, so check that these belong under the RFP's column in brackets: ${list(renamed)}.`);
  }
  const unplaced = from ? left.filter((r) => !isEntry(r)) : drafted;
  if (unplaced.length) notes.push(`The draft had rows that do not match one row of the RFP's table, so they were left out: ${list(unplaced.map((r) => inWords(r.filter((c) => c.trim()))), "; ")}.`);
  const answered = rows.some((r, k) => k >= first && r.some((c, col) => c.trim() && !t.table.rows[k]?.[col]?.trim()));
  const open = rows.flatMap((r, k) => {
    if (k < first || !filled(r)) return [];
    const label = k < fixed ? words[k].filter((c) => c.trim()).join(", ") : r.find((c) => c.trim())!;
    return r.flatMap((c, col) => (c.trim() || merges.some((m) => covers(m, k, col)) ? [] : [t.columns[col]?.trim() ? `${t.columns[col]} (${label})` : label]));
  });
  if (!answered) notes.push("The RFP's table is in the answer, but no row is filled in yet.");
  else if (open.length) notes.push(`The table still has empty cells to fill before it goes out: ${list(open)}.`);

  const text = found ? [...lines.slice(0, found.start), table, ...lines.slice(found.end)].join("\n") : `${answer.trim()}\n\n${table}`.trim();
  return { text, notes };
}
