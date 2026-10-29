import { randomUUID } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import { UNDID } from "@/lib/actions/reverse";
import { isActionRefusal, type ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import type { TableBlock } from "@/lib/ask/block-shape";
import { fillRead, pageKey, ShowInput, type Shown, type TableAsk } from "@/lib/ask/blocks";
import { appHref } from "@/lib/ask/markdown";
import { turnMemo, type Memo, type View } from "@/lib/ask/view";
import { readView, viewAt, VIEWS, type ViewRead } from "@/lib/ask/views";
import type { Db } from "@/lib/domain/db";
import type { Tx } from "@/lib/domain/tx";
import { ask_conversations, ask_parts, ask_turns, insight_tables } from "@/lib/domain/schema";
import { hiddenPractice } from "@/lib/tour/practice-scope";

/**
 * D-191. Ask's tables, kept on Insights by the person who asked. What is kept is the question
 * `ask_show` asked (its page, list, columns, order and length), never a row: each time Insights
 * opens, the table is filled again from its page for whoever is looking, through Ask's own fill
 * (`fillRead`), so it is exactly as wide as the page is for them that day. A person adds only a
 * table Ask drew in one of their own conversations, sees only their own, and removes only their
 * own. Nothing calls a model, and no record of the work changes. D-217: keeping and taking one off
 * are acts (`insights_keep_table`, `insights_remove_table`), so each writes one event on the
 * person's own record, under no RFP, which Ask's Undo this turn reverses.
 */

export const TABLES_MAX = 12;

type Row = typeof insight_tables.$inferSelect;
type Opts = { views?: readonly View[]; memo?: Memo };

/** One kept table as Insights draws it: filled now, or the one line that says why not. */
export type KeptTable = { table_id: string; title: string; opens: string | null; shown: { ok: true; block: TableBlock } | { ok: false; says: string } };

/** Which of a turn's tables are on the person's Insights, by the tool call that drew them. */
export type AddedIn = Record<string, string>;

/** The question a kept row asks, as it was stored. */
const stored = (r: Row): TableAsk => ({ from: r.from_path, list: r.list, columns: r.columns, ...(r.sort ? { sort: r.sort } : {}), ...(r.row_limit !== null ? { limit: r.row_limit } : {}) });

/** The question a drawn table asked, as it is kept: its page as reads of it are matched, each column once. */
function questionOf(input: ShowInput): TableAsk {
  return {
    from: pageKey(input.from),
    list: input.list,
    columns: [...new Set(input.columns)],
    ...(input.sort ? { sort: { by: input.sort.by, dir: input.sort.dir } } : {}),
    ...(input.limit !== undefined ? { limit: input.limit } : {}),
  };
}

const same = (a: TableAsk, b: TableAsk) =>
  a.from === b.from && a.list === b.list && a.columns.join(",") === b.columns.join(",") && a.sort?.by === b.sort?.by && a.sort?.dir === b.sort?.dir && (a.limit ?? null) === (b.limit ?? null);

/** The RFP a page belongs to, from its route's params; null for a page of no RFP. */
function rfpOfPage(from: string, views: readonly View[]): string | null {
  const pathname = new URL(from, "http://app.local").pathname.replace(/\/$/, "") || "/";
  return viewAt(pathname, views)?.params.rfp_id ?? null;
}

/** Whether the turn is one of the person's own, through its conversation, as the store's `owned()` checks it. */
function myTurn(db: Db, p: Principal, turn_id: string): boolean {
  const row = db
    .select({ actor_id: ask_conversations.actor_id })
    .from(ask_turns)
    .innerJoin(ask_conversations, eq(ask_conversations.conversation_id, ask_turns.conversation_id))
    .where(eq(ask_turns.turn_id, turn_id))
    .get();
  return row?.actor_id === p.actor_id;
}

type ShowPart = { toolCallId?: unknown; state?: unknown; input?: unknown; output?: { ok?: unknown } | null };

/**
 * The person's own turn whose `ask_show` call this was, found by the call alone: Ask names a table it
 * showed by its keep, the call's id, and never sees its turn's. Null when no turn of theirs has it.
 */
function turnOfCall(db: Db, p: Principal, call: string): string | null {
  const rows = db
    .select({ turn_id: ask_parts.turn_id })
    .from(ask_parts)
    .where(and(sql`json_extract(${ask_parts.part}, '$.type') = 'tool-ask_show'`, sql`json_extract(${ask_parts.part}, '$.toolCallId') = ${call}`))
    .all();
  return rows.map((r) => r.turn_id).find((turn_id) => myTurn(db, p, turn_id)) ?? null;
}

/** A turn's drawn tables, as its steps saved them: `ask_show` calls that filled, with the input they were filled from. */
function drawnIn(db: Db, turn_id: string): Array<{ call: string; input: ShowInput }> {
  return db
    .select({ part: ask_parts.part })
    .from(ask_parts)
    .where(and(eq(ask_parts.turn_id, turn_id), sql`json_extract(${ask_parts.part}, '$.type') = 'tool-ask_show'`))
    .all()
    .flatMap(({ part }) => {
      const p = part as ShowPart;
      const input = ShowInput.safeParse(p.input);
      return typeof p.toolCallId === "string" && p.state === "output-available" && p.output?.ok === true && input.success ? [{ call: p.toolCallId, input: input.data }] : [];
    });
}

const mine = (db: Db, p: Principal): Row[] => db.select().from(insight_tables).where(eq(insight_tables.actor_id, p.actor_id)).orderBy(desc(insight_tables.created_at)).all();

/**
 * The page read for the person, or the page's own refusal. Someone else's practice RFP (D-132) is
 * refused before it is read, as a page that isn't there.
 */
async function readFor(db: Db, p: Principal, from: string, views: readonly View[], memo: Memo): Promise<ViewRead | ActionRefusal> {
  const rfp_id = rfpOfPage(from, views);
  if (rfp_id && hiddenPractice(db, p.actor_id).has(rfp_id)) return refusal("page_missing", { path: new URL(from, "http://app.local").pathname });
  return readView(db, p, from, views, memo);
}

/** Ask's fill of a question, as the person, from the page as it is now: no read-this-turn check, since no turn is reading. */
async function fill(db: Db, p: Principal, ask: TableAsk, views: readonly View[], memo: Memo): Promise<Shown> {
  const opens = appHref(ask.from);
  if (!opens) return { ok: false, error: "A table shows a page in this app.", fix: "" };
  const read = await readFor(db, p, ask.from, views, memo);
  if (isActionRefusal(read)) return { ok: false, error: read.message, fix: "" };
  return fillRead(read, ask, { views, opens });
}

/** What keeping a table needs: the call that drew it, and its turn when the caller knows it (the table's own button does). */
export type TableRef = { call: string; turn_id?: string | null };

/** The table a keep names, filled now as keeping it fills it: from its own turn's saved call, never from the request. */
async function toKeep(db: Db, p: Principal, ref: TableRef, opts: Opts): Promise<{ ask: TableAsk; title: string; views: readonly View[] } | ActionRefusal> {
  const turn_id = ref.turn_id ?? turnOfCall(db, p, ref.call);
  if (!turn_id || !myTurn(db, p, turn_id)) return refusal("conversation_missing");
  const drawn = drawnIn(db, turn_id).find((d) => d.call === ref.call);
  if (!drawn) return refusal("insight_not_table");
  const views = opts.views ?? VIEWS;
  const ask = questionOf(drawn.input);
  const now = await fill(db, p, ask, views, opts.memo ?? turnMemo());
  if (!now.ok) return refusal("insight_unshown", { says: now.error });
  return { ask, title: now.block.title, views };
}

/**
 * The table a keep names, read and never written, for the act's card: its title as Insights will show it,
 * or the refusal keeping it would meet (another's turn, no such table, already kept, Insights full).
 */
export async function tableToKeep(db: Db, p: Principal, ref: TableRef, opts: Opts = {}): Promise<{ title: string; kept: number } | ActionRefusal> {
  const table = await toKeep(db, p, ref, opts);
  if (isActionRefusal(table)) return table;
  const kept = mine(db, p);
  const already = kept.find((r) => same(stored(r), table.ask));
  if (already) return refusal("insight_kept", { title: already.title });
  if (kept.length >= TABLES_MAX) return refusal("insight_full", { max: TABLES_MAX });
  return { title: table.title, kept: kept.length };
}

/** The kept row as it can be put back: what `insight_table.removed` keeps, so Undo puts the same table back in its place. */
type Snapshot = Omit<Row, "created_at"> & { created_at?: string };
const snapshot = (r: Snapshot): Snapshot => ({ table_id: r.table_id, actor_id: r.actor_id, title: r.title, block: r.block, from_path: r.from_path, list: r.list, columns: r.columns, sort: r.sort, row_limit: r.row_limit, rfp_id: r.rfp_id, ...(r.created_at ? { created_at: r.created_at } : {}) });

/**
 * Adds a table Ask drew to the person's Insights, named by its tool call (and its turn, when the
 * caller knows it): the question is read from that saved part, never from the request. Another
 * person's turn reads as no conversation at all. The question is filled once now, as every fill
 * will, so a table that can't be shown isn't kept. The same question again returns the table
 * already kept, and records nothing.
 */
export async function addTable(db: Db, p: Principal, ref: TableRef, opts: Opts = {}): Promise<{ ok: true; table_id: string; title: string; already: boolean } | ActionRefusal> {
  const table = await toKeep(db, p, ref, opts);
  if (isActionRefusal(table)) return table;
  const { ask, title, views } = table;
  const rfp_id = rfpOfPage(ask.from, views);
  return db.transaction((tx) => {
    const kept = tx.select().from(insight_tables).where(eq(insight_tables.actor_id, p.actor_id)).all();
    const already = kept.find((r) => same(stored(r), ask));
    if (already) return { ok: true as const, table_id: already.table_id, title: already.title, already: true };
    if (kept.length >= TABLES_MAX) return refusal("insight_full", { max: TABLES_MAX });
    const table_id = randomUUID();
    const row = { table_id, actor_id: p.actor_id, title, block: "table" as const, from_path: ask.from, list: ask.list, columns: ask.columns, sort: ask.sort ?? null, row_limit: ask.limit ?? null, rfp_id };
    tx.insert(insight_tables).values(row).run();
    appendEvent(tx, p, keptEvent(row, null));
    return { ok: true as const, table_id, title: row.title, already: false };
  });
}

/** The event a table kept on Insights writes: the person's own, under no RFP. `undid` names the event it puts back, for Undo. */
export function keptEvent(row: Snapshot, undid: Record<string, unknown> | null) {
  return {
    rfp_id: null,
    event_type: "insight_table.kept" as const,
    previous_state: null,
    new_state: "kept",
    reason: undid ? UNDID : null,
    related_object_type: "insight_table",
    related_object_id: row.table_id,
    metadata: { table_id: row.table_id, title: row.title, from_path: row.from_path, ...(undid ?? {}) },
  };
}

/** The event a table taken off Insights writes, with the row as it was, so Undo can put the same table back. */
export function removedEvent(row: Snapshot, undid: Record<string, unknown> | null) {
  return {
    rfp_id: null,
    event_type: "insight_table.removed" as const,
    previous_state: "kept",
    new_state: null,
    reason: undid ? UNDID : null,
    related_object_type: "insight_table",
    related_object_id: row.table_id,
    metadata: { table_id: row.table_id, title: row.title, from_path: row.from_path, row: snapshot(row), ...(undid ?? {}) },
  };
}

/** One of the person's own kept tables, by its id; anyone else's reads as gone. */
export const keptTable = (db: Db | Tx, p: Principal, table_id: string): Row | undefined =>
  db
    .select()
    .from(insight_tables)
    .where(and(eq(insight_tables.table_id, table_id), eq(insight_tables.actor_id, p.actor_id)))
    .get();

/** Takes one of the person's tables off their Insights. Anyone else's reads as gone. */
export function removeTable(db: Db, p: Principal, table_id: string): { ok: true; title: string } | ActionRefusal {
  return db.transaction((tx) => {
    const row = keptTable(tx, p, table_id);
    if (!row) return refusal("insight_missing");
    tx.delete(insight_tables).where(eq(insight_tables.table_id, row.table_id)).run();
    appendEvent(tx, p, removedEvent(row, null));
    return { ok: true as const, title: row.title };
  });
}

/** Which of a turn's tables the person has on Insights, so Ask's table says Remove rather than a second Add. */
export function addedIn(db: Db, p: Principal, turn_id: string): AddedIn | ActionRefusal {
  if (!myTurn(db, p, turn_id)) return refusal("conversation_missing");
  const kept = mine(db, p).map((r) => ({ id: r.table_id, ask: stored(r) }));
  const added: AddedIn = {};
  for (const d of drawnIn(db, turn_id)) {
    const hit = kept.find((k) => same(k.ask, questionOf(d.input)));
    if (hit) added[d.call] = hit.id;
  }
  return added;
}

/**
 * The person's tables, newest first, each filled now for them. The stored question is held
 * to ask_show's rules again before it is filled; a table that can't be shown says why in the page's
 * own words, a list that emptied below a table's four rows included.
 */
export async function myTables(db: Db, p: Principal, opts: Opts = {}): Promise<KeptTable[]> {
  const views = opts.views ?? VIEWS;
  const memo = opts.memo ?? turnMemo();
  return Promise.all(
    mine(db, p).map(async (r): Promise<KeptTable> => {
      const ask = ShowInput.safeParse({ block: r.block, title: r.title, ...stored(r) });
      const now: Shown = ask.success ? await fill(db, p, questionOf(ask.data), views, memo) : { ok: false, error: `${r.title} cannot be shown as a table any more.`, fix: "" };
      return {
        table_id: r.table_id,
        title: now.ok ? now.block.title : r.title,
        opens: appHref(r.from_path),
        shown: now.ok ? { ok: true, block: now.block } : { ok: false, says: `Cannot show this now: ${now.error}` },
      };
    }),
  );
}
