import { and, desc, eq, exists, inArray, isNotNull, lt, or, sql } from "drizzle-orm";
import type { Principal } from "@/lib/actions/principal";
import type { ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import type { Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { txDb } from "@/lib/domain/tx";
import { ask_conversation_rfps, ask_conversations, ask_parts, ask_turns, practice_rfps, proposed_changes, rfp_opportunities } from "@/lib/domain/schema";
import { clipAtWord } from "@/lib/text/clip";
import { touchedPractice } from "./shared";
import { writingTurns } from "./undo";

/**
 * R8 (D-188). The person's own conversations, for Conversations: a view of them (this RFP's,
 * pinned, recent), a search over their titles and the questions asked in them, and the three things
 * a person does to one of their own (rename, pin, delete). Nobody reads or changes anyone else's: a
 * conversation that isn't theirs reads as `conversation_missing`, exactly as opening it does.
 */

export const VIEWS = ["rfp", "pinned", "recent"] as const;
export type ConversationView = (typeof VIEWS)[number];

/** A page of the list, and of a search. */
export const PAGE = 30;
/** A name the person gives a conversation, trimmed. */
export const TITLE_MAX = 80;

/** One row of the list: what the panel shows, the RFPs it touched, and why Delete would wait, if it would. */
export interface ConversationItem {
  conversation_id: string;
  title: string | null;
  scope: string;
  rfp_id: string | null;
  marked_at: string | null;
  pinned_at: string | null;
  /** When its owner shared it (R8b, D-190): teammates who open its link read it, read only. */
  shared_at: string | null;
  updated_at: string;
  /** The RFPs its turns read or changed, by name, practice and deleted ones left out. */
  rfps: string[];
  /** Why it can't be deleted now: Ask is working in it, or a card from it waits on Needs you. */
  held: "running" | "card" | null;
  /** In a search: the question it matched, clipped. */
  matched?: string;
}

type Row = typeof ask_conversations.$inferSelect;

const mine = (p: Principal) => eq(ask_conversations.actor_id, p.actor_id);

/** The conversation when it's this person's, else null (store.ts `owned`, for this module's writes). */
function owned(db: Db, p: Principal, conversation_id: string): Row | null {
  const c = db.select().from(ask_conversations).where(eq(ask_conversations.conversation_id, conversation_id)).get();
  return c && c.actor_id === p.actor_id ? c : null;
}

type Held = "running" | "card" | null;

/**
 * Why each conversation's delete waits: a turn running in it or a background run one of its turns
 * started, or a card from it nobody decided. Three reads for a whole page, whatever its length.
 */
function heldFor(db: Db, conversation_ids: readonly string[]): Map<string, Held> {
  const out = new Map<string, Held>(conversation_ids.map((id) => [id, null]));
  if (!conversation_ids.length) return out;
  const turns = db
    .select({ turn_id: ask_turns.turn_id, conversation_id: ask_turns.conversation_id, status: ask_turns.status })
    .from(ask_turns)
    .where(inArray(ask_turns.conversation_id, [...conversation_ids]))
    .all();
  for (const t of turns) if (t.status === "running") out.set(t.conversation_id, "running");
  const unheld = () => turns.filter((t) => out.get(t.conversation_id) === null);
  const writing = writingTurns(db, unheld().map((t) => t.turn_id));
  for (const t of unheld()) if (writing.has(t.turn_id)) out.set(t.conversation_id, "running");
  const rest = unheld();
  if (!rest.length) return out;
  const conversationOf = new Map(rest.map((t) => [t.turn_id, t.conversation_id]));
  const cards = db
    .selectDistinct({ batch_id: proposed_changes.batch_id })
    .from(proposed_changes)
    .where(and(inArray(proposed_changes.batch_id, [...conversationOf.keys()]), eq(proposed_changes.decision, "pending")))
    .all();
  for (const { batch_id } of cards) out.set(conversationOf.get(batch_id)!, "card");
  return out;
}

/** The names of the RFPs each conversation touched: its own RFP and every linked one, practice and deleted left out. */
function rfpNames(db: Db, rows: readonly Row[]): Map<string, string[]> {
  const out = new Map<string, string[]>(rows.map((r) => [r.conversation_id, []]));
  if (!rows.length) return out;
  const ids = rows.map((r) => r.conversation_id);
  const linked = db.select({ conversation_id: ask_conversation_rfps.conversation_id, rfp_id: ask_conversation_rfps.rfp_id }).from(ask_conversation_rfps).where(inArray(ask_conversation_rfps.conversation_id, ids)).all();
  const pairs = [...rows.filter((r) => r.rfp_id).map((r) => ({ conversation_id: r.conversation_id, rfp_id: r.rfp_id! })), ...linked];
  const rfpIds = [...new Set(pairs.map((p) => p.rfp_id))];
  if (!rfpIds.length) return out;
  const practice = new Set(db.select({ id: practice_rfps.rfp_id }).from(practice_rfps).where(inArray(practice_rfps.rfp_id, rfpIds)).all().map((r) => r.id));
  const names = new Map(
    db
      .select({ id: rfp_opportunities.rfp_id, name: rfp_opportunities.rfp_name })
      .from(rfp_opportunities)
      .where(inArray(rfp_opportunities.rfp_id, rfpIds))
      .all()
      .filter((r) => !practice.has(r.id))
      .map((r) => [r.id, r.name]),
  );
  for (const { conversation_id, rfp_id } of pairs) {
    const name = names.get(rfp_id);
    const list = out.get(conversation_id)!;
    if (name && !list.includes(name)) list.push(name);
  }
  return out;
}

/** R11: the name of the RFP a conversation is filed under, for its own header; null when there's none or it was deleted. */
export function rfpNameOf(db: Db, rfp_id: string | null): string | null {
  if (!rfp_id) return null;
  return db.select({ name: rfp_opportunities.rfp_name }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()?.name ?? null;
}

function items(db: Db, rows: readonly Row[], matched?: Map<string, string>): ConversationItem[] {
  const names = rfpNames(db, rows);
  const held = heldFor(db, rows.map((r) => r.conversation_id));
  return rows.map((r) => ({
    conversation_id: r.conversation_id,
    title: r.title,
    scope: r.scope,
    rfp_id: r.rfp_id,
    marked_at: r.marked_at,
    pinned_at: r.pinned_at,
    shared_at: r.shared_at,
    updated_at: r.updated_at,
    rfps: names.get(r.conversation_id) ?? [],
    held: held.get(r.conversation_id) ?? null,
    ...(matched?.has(r.conversation_id) ? { matched: matched.get(r.conversation_id) } : {}),
  }));
}

/**
 * Where "Show older" picks up: the last row's `<updated_at>|<conversation_id>`, so two conversations
 * touched in the same millisecond at a page's edge both show, once each. An ISO time holds no "|".
 * A bare time (a list left open across the deploy that brought this) still pages the old way.
 */
function olderThan(before: string) {
  const [at, id] = before.split("|");
  if (!id) return lt(ask_conversations.updated_at, at);
  return or(lt(ask_conversations.updated_at, at), and(eq(ask_conversations.updated_at, at), lt(ask_conversations.conversation_id, id)));
}

/**
 * One view of the person's conversations, newest first, `PAGE` at a time: "Show older" passes the
 * last row's place as `before` (`olderThan`). This RFP's are those opened on it or whose turns
 * touched it. `more` says whether older ones remain, on the same order.
 */
export function listConversations(db: Db, p: Principal, opts: { view: ConversationView; rfp_id?: string | null; before?: string | null }): { conversations: ConversationItem[]; more: boolean } {
  if (opts.view === "rfp" && !opts.rfp_id) return { conversations: [], more: false };
  const touched = (rfp_id: string) =>
    or(
      eq(ask_conversations.rfp_id, rfp_id),
      exists(db.select({ one: sql`1` }).from(ask_conversation_rfps).where(and(eq(ask_conversation_rfps.conversation_id, ask_conversations.conversation_id), eq(ask_conversation_rfps.rfp_id, rfp_id)))),
    );
  const rows = db
    .select()
    .from(ask_conversations)
    .where(
      and(
        mine(p),
        opts.view === "pinned" ? isNotNull(ask_conversations.pinned_at) : undefined,
        opts.view === "rfp" ? touched(opts.rfp_id!) : undefined,
        opts.before ? olderThan(opts.before) : undefined,
      ),
    )
    .orderBy(desc(ask_conversations.updated_at), desc(ask_conversations.conversation_id))
    .limit(PAGE + 1)
    .all();
  return { conversations: items(db, rows.slice(0, PAGE)), more: rows.length > PAGE };
}

/** `%`, `_` and `\` taken literally in a LIKE. */
const literal = (q: string) => q.replace(/[\\%_]/g, (c) => `\\${c}`);

/** The person's own conversations whose title, or a question asked in them, holds `q` (case aside), newest first, at most `PAGE`. */
export function findConversations(db: Db, p: Principal, q: string): ConversationItem[] {
  const words = q.trim().replace(/\s+/g, " ").slice(0, 100);
  if (!words) return [];
  const like = `%${literal(words.toLowerCase())}%`;
  // The person's words are the text parts of each turn's step 0, scrubbed when they were saved.
  const asked = db
    .select({ conversation_id: ask_turns.conversation_id, text: sql<string>`json_extract(${ask_parts.part}, '$.text')`, at: ask_turns.started_at })
    .from(ask_parts)
    .innerJoin(ask_turns, eq(ask_turns.turn_id, ask_parts.turn_id))
    .innerJoin(ask_conversations, eq(ask_conversations.conversation_id, ask_turns.conversation_id))
    .where(and(mine(p), eq(ask_parts.role, "user"), sql`json_extract(${ask_parts.part}, '$.type') = 'text'`, sql`lower(json_extract(${ask_parts.part}, '$.text')) like ${like} escape '\\'`))
    .orderBy(desc(ask_turns.started_at))
    .limit(PAGE * 4)
    .all();
  const matched = new Map<string, string>();
  for (const a of asked) if (!matched.has(a.conversation_id)) matched.set(a.conversation_id, clipAtWord(a.text.replace(/\s+/g, " "), 100));
  const rows = db
    .select()
    .from(ask_conversations)
    .where(and(mine(p), or(sql`lower(${ask_conversations.title}) like ${like} escape '\\'`, matched.size ? inArray(ask_conversations.conversation_id, [...matched.keys()]) : undefined)))
    .orderBy(desc(ask_conversations.updated_at))
    .limit(PAGE)
    .all();
  return items(db, rows, matched);
}

type Done = { ok: true; conversation: ConversationItem };

const one = (db: Db, conversation_id: string): ConversationItem => items(db, [db.select().from(ask_conversations).where(eq(ask_conversations.conversation_id, conversation_id)).get()!])[0];

/** Gives one of the person's conversations their own name: 1 to `TITLE_MAX` characters, trimmed. Ask never names it again (it names a conversation only when it opens). */
export function renameConversation(db: Db, p: Principal, conversation_id: string, title: string): Done | ActionRefusal {
  if (!owned(db, p, conversation_id)) return refusal("conversation_missing");
  const name = title.trim().replace(/\s+/g, " ");
  if (!name || name.length > TITLE_MAX) return refusal("conversation_title");
  db.update(ask_conversations).set({ title: name }).where(eq(ask_conversations.conversation_id, conversation_id)).run();
  return { ok: true, conversation: one(db, conversation_id) };
}

/** Pins or unpins one of the person's conversations. A pinned one is kept past the 90 days (D-181, `prune`). */
export function pinConversation(db: Db, p: Principal, conversation_id: string, pinned: boolean, now: Date = new Date()): Done | ActionRefusal {
  if (!owned(db, p, conversation_id)) return refusal("conversation_missing");
  db.update(ask_conversations)
    .set({ pinned_at: pinned ? now.toISOString() : null })
    .where(eq(ask_conversations.conversation_id, conversation_id))
    .run();
  return { ok: true, conversation: one(db, conversation_id) };
}

/**
 * Shares one of the person's conversations, or stops sharing it (R8b, D-190). Shared, a teammate
 * who opens its link reads it, read only, if they could see everything it read (`sharedFor`, at
 * every read). One that touched a practice RFP is never shared: that RFP is only ever its worker's.
 * Each change is one event, the sharer's, naming only the conversation. Sharing what's already
 * shared keeps the time it was first shared and records nothing.
 */
export function shareConversation(db: Db, p: Principal, conversation_id: string, shared: boolean, now: Date = new Date()): Done | ActionRefusal {
  const c = owned(db, p, conversation_id);
  if (!c) return refusal("conversation_missing");
  if (shared && touchedPractice(db, c)) return refusal("conversation_share_practice");
  if (shared !== !!c.shared_at)
    db.transaction((tx) => {
      tx.update(ask_conversations)
        .set({ shared_at: shared ? now.toISOString() : null })
        .where(eq(ask_conversations.conversation_id, conversation_id))
        .run();
      recordEvent(tx, {
        correlation_id: `ask-share-${conversation_id}`,
        event_type: shared ? "ask.conversation_shared" : "ask.conversation_unshared",
        actor_type: "user",
        actor_id: p.actor_id,
        related_object_type: "ask_conversation",
        related_object_id: conversation_id,
        via: p.via,
      });
    });
  return { ok: true, conversation: one(db, conversation_id) };
}

/**
 * Deletes one of the person's conversations: its words go, for good, with its turns and parts and
 * links. What it changed stays, on Activity (workflow events, action calls and AI runs are keyed
 * by the turn's id, not tied to its row; D-185). It waits while Ask works in it, a background run
 * one of its turns started included, and while a card from it waits on Needs you.
 */
export function deleteConversation(db: Db, p: Principal, conversation_id: string): { ok: true } | ActionRefusal {
  if (!owned(db, p, conversation_id)) return refusal("conversation_missing");
  // The check and the delete in one transaction, so a turn starting between them can't land on a deleted conversation.
  return db.transaction((tx) => {
    const held = heldFor(txDb(tx), [conversation_id]).get(conversation_id);
    if (held === "running") return refusal("conversation_running");
    if (held === "card") return refusal("conversation_card_waiting");
    tx.delete(ask_conversations).where(and(eq(ask_conversations.conversation_id, conversation_id), mine(p))).run();
    return { ok: true as const };
  });
}
