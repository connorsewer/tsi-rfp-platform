import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Principal } from "@/lib/actions/principal";
import { isActionRefusal } from "@/lib/actions/refusal";
import type { Db } from "@/lib/domain/db";
import { ask_parts } from "@/lib/domain/schema";
import { BLOCK_KINDS, type Cell, type TableBlock } from "./block-shape";
import { appHref } from "./markdown";
import { pinsRead } from "./pins";
import { readWords, sourcesIn, UNTRUSTED_SOURCES, type Outside, type UntrustedSource } from "./untrusted";
import { matchRoute, type ColumnType, type Memo, type View, type ViewList } from "./view";
import { readView, type ViewRead } from "./views";

/**
 * Ask, Drawn (behind ASK_BLOCKS): `ask_show` turns a list Ask read into a
 * table the app draws. The model points (a page it read this turn, a list that page declares, the
 * columns it wants); the server fills every cell from the same `readView` result `page_read`
 * returned, for the same person, through the list's declared columns. The model never writes a value, a colour, markup or a button. Text from outside TSI stays
 * its `outside()` object through the fill and into the saved part, so the step that shows it marks
 * the conversation, as reading it did.
 */

export const BLOCKS_PER_TURN = 2;
/** Fewer rows than this is a sentence, not a table. */
export const MIN_ROWS = 4;
export const ROWS_SHOWN = 12;
export const ROWS_MAX = 25;
export const COLUMNS_MAX = 5;
export const TITLE_MAX = 80;

/** A key as views name their lists and columns: plain, so a refusal can say it back. */
const Key = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "A key as the page's data names it, such as rows or label.");

/** `ask_show`'s input: one flat object, as a function's arguments must be. */
export const ShowInput = z.object({
  block: z.enum(BLOCK_KINDS).describe("The kind of block: table."),
  from: z.string().min(1).max(500).describe("The page you read this turn with page_read, by the same path and query, such as /rfps/<rfp_id>/requirements?kind=question."),
  list: Key.describe("The list in that page's data to show, such as rows. The manual names each page's lists."),
  columns: z.array(Key).min(1).max(COLUMNS_MAX).describe("The list's columns to show, in order, by key. The manual names them."),
  title: z.string().min(1).max(TITLE_MAX).describe("A short plain title for the table, such as Section 3, waiting on an expert. No links or markup."),
  sort: z.object({ by: Key, dir: z.enum(["asc", "desc"]) }).optional().describe("Order the rows by one of the list's columns. Without it the rows keep the page's order."),
  limit: z.number().int().min(MIN_ROWS).max(ROWS_MAX).optional().describe(`How many rows to show, ${MIN_ROWS} to ${ROWS_MAX}. Defaults to ${ROWS_SHOWN}; the table says how many there are in all.`),
});
export type ShowInput = z.infer<typeof ShowInput>;

export type Shown = { ok: true; block: TableBlock } | { ok: false; error: string; fix: string };

const failed = (error: string, fix: string): Shown => ({ ok: false, error, fix });

/** page_read's own fix, for a page readView refuses: a block is exactly as contained as a read. */
export const PAGE_FIX = "Use a path from the manual's list of pages, with real ids from an earlier result, such as /rfps/<rfp_id>/plan.";
const SENTENCES = "Answer in a sentence or two, citing the page.";

/** A page as reads of it are matched: its path and its query, in any order. */
export function pageKey(path: string): string {
  const url = new URL(path, "http://app.local");
  const pathname = url.pathname.replace(/(.)\/$/, "$1");
  const query = [...url.searchParams].sort(([a, x], [b, y]) => a.localeCompare(b) || x.localeCompare(y));
  return query.length ? `${pathname}?${new URLSearchParams(query)}` : pathname;
}

/** A title as the panel prints it: one plain line, or null when it carries a link or markup. */
const LINK = /https?:\/\/|www\.|\]\(|<\/?[a-z]/i;
export function plainTitle(title: string): string | null {
  if (LINK.test(title)) return null;
  const line = title.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return line || null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isOutside = (v: unknown): v is Outside => isRecord(v) && v.untrusted === true && typeof v.text === "string" && typeof v.source === "string" && Object.hasOwn(UNTRUSTED_SOURCES, v.source);
const BARE_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A row's value as its column's cell, or undefined when it isn't that column's kind. `text` is TSI's
 * own words, so an `outside()` object there is refused rather than flattened; an `outside` column
 * holds outside text or TSI's own words, each as it came.
 */
export function cellOf(value: unknown, type: ColumnType): Cell | undefined {
  if (value === null || value === undefined) return null;
  switch (type) {
    case "outside":
      return isOutside(value) ? value : typeof value === "string" ? value : undefined;
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? value : undefined;
    case "date":
      return typeof value === "string" && (BARE_DAY.test(value) || !Number.isNaN(Date.parse(value))) ? value : undefined;
    default:
      return typeof value === "string" ? value : undefined;
  }
}

/** The value at a row's column: its own key, or the declared path to a nested one. */
function valueAt(row: Record<string, unknown>, key: string, at: readonly string[] | undefined): unknown {
  let v: unknown = row;
  for (const k of at ?? [key]) v = isRecord(v) ? v[k] : undefined;
  return v;
}

/** The words a cell sorts by. */
const sortWord = (c: Cell): string => (c === null ? "" : typeof c === "object" ? c.text : String(c));

function compare(type: ColumnType): (a: Cell, b: Cell) => number {
  return (a, b) => {
    // Empty cells go last whichever way the table runs; `dir` flips the rest.
    if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
    if (type === "number") return (a as number) - (b as number);
    if (type === "date") return Date.parse(a as string) - Date.parse(b as string);
    return sortWord(a).localeCompare(sortWord(b), "en-US", { numeric: true, sensitivity: "base" });
  };
}

/** Why a list is declared as it is: the keys a view's list offers, as a refusal names them. */
const keysOf = (list: ViewList) => Object.keys(list.columns).join(", ");
const listsOf = (lists: Readonly<Record<string, ViewList>>) =>
  Object.entries(lists)
    .map(([key, l]) => `${key} (${l.label.toLowerCase()})`)
    .join(", ");

/**
 * Fills a block for the person, from a page they read this turn (`read` holds `pageKey`s), or says
 * why not in the app's words with a fix the model can follow.
 */
export async function fillBlock(db: Db, principal: Principal, input: ShowInput, opts: { views: readonly View[]; memo: Memo; read: ReadonlySet<string> }): Promise<Shown> {
  const title = plainTitle(input.title);
  if (!title) return failed("A table's title is plain words.", "Take out the links and markup.");
  const opens = appHref(input.from);
  if (!opens) return failed("A table shows a page in this app.", PAGE_FIX);
  // D-199. A table shows only rows the model read, in this turn, for this person. It never reads on its own.
  if (!opts.read.has(pageKey(input.from))) return failed("A table shows a page you read in this turn, and you have not read that one.", `Read ${input.from} with page_read first, say the answer in a sentence, then show it.`);

  const read = await readView(db, principal, input.from, opts.views, opts.memo);
  if (isActionRefusal(read)) return failed(read.message, PAGE_FIX);
  return fillRead(read, input, { views: opts.views, title, opens });
}

/** What a table asks of its page: everything `ask_show` names but the kind and the title. */
export type TableAsk = Pick<ShowInput, "from" | "list" | "columns" | "sort" | "limit">;

/**
 * D-191: a table named in the app's words, as a block's sentence names its list and its page
 * ("Acts on Today", or the page alone where the list is the page), with the RFP's name when the
 * page has one: "Requirements, Acme RFP", cut to a title's length. Never a title the model chose;
 * an RFP name that isn't plain words leaves the list and the page alone.
 */
export function listTitle(label: string, read: Pick<ViewRead, "title" | "rfp">): string {
  const page = label === read.title ? read.title : `${label} on ${read.title}`;
  const named = read.rfp ? plainTitle(`${page}, ${read.rfp.name}`) : null;
  return !named ? page : named.length <= TITLE_MAX ? named : `${named.slice(0, TITLE_MAX - 1).trimEnd()}…`;
}

/**
 * The fill itself, from a page already read for the person: Ask's turn reads it above, Insights'
 * render reads it as the viewer (lib/insights/kept.ts, D-191). The same lists, filters, columns,
 * typed cells and outside marks either way. Without `title`, the table is named by `listTitle`.
 */
export function fillRead(read: ViewRead, input: TableAsk, opts: { views: readonly View[]; title?: string; opens: string }): Shown {
  const { opens } = opts;
  const view = opts.views.find((v) => v.route === read.route);
  const lists = view?.lists;
  if (!view || !lists) return failed(`${read.title} has no list Ask can show as a table.`, SENTENCES);
  const list = Object.hasOwn(lists, input.list) ? lists[input.list] : undefined;
  if (!list) return failed(`${read.title} has no list called ${input.list}.`, `Its lists: ${listsOf(lists)}.`);

  // The page's own filters, and nothing else. A key that names a person is never one (view.ts).
  const query = new URL(input.from, "http://app.local").searchParams;
  for (const key of new Set(query.keys()))
    if (!list.filters.includes(key))
      return failed(
        `${read.title} does not filter its ${list.label.toLowerCase()} by ${key}.`,
        list.filters.length ? `It filters by ${list.filters.join(", ")}. Read the page with those only, then show it.` : "Read the page with no query, then show it.",
      );

  const columns = [...new Set(input.columns)];
  const unknown = columns.find((k) => !Object.hasOwn(list.columns, k));
  if (unknown) return failed(`${list.label} on ${read.title} has no column called ${unknown}.`, `Its columns: ${keysOf(list)}.`);
  if (input.sort && !Object.hasOwn(list.columns, input.sort.by)) return failed(`${list.label} on ${read.title} has no column called ${input.sort.by} to sort by.`, `Its columns: ${keysOf(list)}.`);

  const raw = (read.data as Record<string, unknown>)[input.list];
  if (!Array.isArray(raw)) return failed(`${read.title} shows no ${list.label.toLowerCase()} with that query.`, "Read the page as you would show it, or answer in a sentence.");
  const rows = raw.filter(isRecord).filter((r) => list.keep?.(r) ?? true);
  if (rows.length < MIN_ROWS) return failed(`${read.title} has ${rows.length === 0 ? "no" : `only ${rows.length}`} ${list.label.toLowerCase()} there, too few for a table.`, SENTENCES);

  // Every declared column of every row, typed; one that isn't its kind stops the block rather than drawing it wrong.
  const want = input.sort ? [...new Set([...columns, input.sort.by])] : columns;
  const filled: Array<{ row: Record<string, unknown>; cells: Record<string, Cell> }> = [];
  for (const row of rows) {
    const cells: Record<string, Cell> = {};
    for (const key of want) {
      const col = list.columns[key];
      const cell = cellOf(valueAt(row, key, col.at), col.type);
      if (cell === undefined) return failed(`${list.label} on ${read.title} cannot be shown as a table right now.`, SENTENCES);
      cells[key] = cell;
    }
    filled.push({ row, cells });
  }
  if (input.sort) {
    const by = input.sort.by;
    const order = compare(list.columns[by].type);
    const flip = input.sort.dir === "desc" ? -1 : 1;
    filled.sort((a, b) => (a.cells[by] === null || b.cells[by] === null ? order(a.cells[by], b.cells[by]) : flip * order(a.cells[by], b.cells[by])));
  }
  const shown = filled.slice(0, input.limit ?? ROWS_SHOWN);
  const params = matchRoute(view.route, read.path) ?? {};

  const body = shown.map(({ row, cells }) => {
    const href = list.href?.(row, params) ?? null;
    return { href: href ? appHref(href) : null, cells: Object.fromEntries(columns.map((k) => [k, cells[k]])) };
  });
  // An outside column says whose words it holds in its header, and the footer names the source once.
  const header = columns.map((key) => {
    const col = list.columns[key];
    const from = col.type === "outside" ? (sourcesIn(body.map((r) => r.cells[key])) as UntrustedSource[]) : [];
    const whose = from.length === 1 && Object.hasOwn(UNTRUSTED_SOURCES, from[0]) ? UNTRUSTED_SOURCES[from[0]].short : from.length ? "words from outside TSI" : null;
    return { key, label: whose ? `${col.label}, ${whose}` : col.label, type: col.type };
  });
  const sources = sourcesIn(body);
  const planted = body.flatMap((r) => Object.values(r.cells)).reduce<number>((n, c) => n + (c && typeof c === "object" ? (c.planted_lines_removed ?? 0) : 0), 0);
  const quoted = sources.length ? `Quoted from ${readWords(sources)}.${planted ? ` ${planted === 1 ? "1 planted line" : `${planted} planted lines`} left out.` : ""}` : null;

  const title = opts.title ?? listTitle(list.label, read);
  return {
    ok: true,
    block: {
      kind: "table",
      title,
      page: read.title,
      opens,
      columns: header,
      rows: body,
      total: rows.length,
      noun: { one: list.one, many: list.label.toLowerCase() },
      quoted,
      says: `${title}: ${body.length === rows.length ? `all ${rows.length}` : `${body.length} of ${rows.length}`} ${list.label.toLowerCase()} on ${read.title}.`,
    },
  };
}

/**
 * What the model is told a block showed: enough to re-read exactly that, never its rows. `keep` is the
 * call's id, for a person who may keep the table on Insights (`insights_keep_table`, D-217).
 */
export function shownReceipt(input: Pick<ShowInput, "from" | "list">, output: Shown, keep?: string): unknown {
  if (!output.ok) return output;
  return { ok: true, shown: output.block.kind, title: output.block.title, from: input.from, list: input.list, rows: output.block.rows.length, total: output.block.total, ...(keep ? { keep } : {}) };
}

/** The blocks a turn has shown and the pages it read, from its saved steps: a resumed turn counts what it did before it failed. */
export function turnSoFar(db: Db, turn_id: string): { shown: number; read: Set<string> } {
  const parts = db
    .select({ part: ask_parts.part })
    .from(ask_parts)
    .where(and(eq(ask_parts.turn_id, turn_id), sql`json_extract(${ask_parts.part}, '$.type') in ('tool-ask_show', 'tool-page_read')`, sql`json_extract(${ask_parts.part}, '$.output.ok') = 1`))
    .all()
    .map((r) => r.part as { type: string; input?: { path?: unknown } });
  // A record pinned on the person's message was read on its page as they sent it (items.ts' ITEMS_PART), so that page counts as read.
  const pinned = db
    .select({ part: ask_parts.part })
    .from(ask_parts)
    .where(and(eq(ask_parts.turn_id, turn_id), sql`json_extract(${ask_parts.part}, '$.type') = 'data-items'`))
    .all()
    .flatMap((r) => pinsRead((r.part as { data?: unknown }).data).map((i) => pageKey(i.path)));
  return {
    shown: parts.filter((p) => p.type === "tool-ask_show").length,
    read: new Set([...parts.flatMap((p) => (p.type === "tool-page_read" && typeof p.input?.path === "string" ? [pageKey(p.input.path)] : [])), ...pinned]),
  };
}
