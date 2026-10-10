import { and, eq, inArray } from "drizzle-orm";
import type { Principal } from "@/lib/actions/principal";
import { ACCOUNT_ROLE } from "@/lib/domain/enums";
import type { Db } from "@/lib/domain/db";
import { ask_conversation_rfps, ask_conversations, people, practice_rfps, proposed_changes, rfp_opportunities } from "@/lib/domain/schema";
import { actorName } from "@/lib/shell/people";
import { rfpsIn } from "./conversation-rfps";
import { MENTIONS_PART, type Mention } from "./mentions";
import { citedIds, NOT_AVAILABLE, sourcesFor, type Source } from "./sources";
import { ASKED_AS, interruptStale, turnsOf, type Conversation, type LoadedTurn, type Part } from "./store";
import { viewAt } from "./views";

/**
 * R8b (D-190). A conversation its owner shared, as a teammate reads it: read only, and only when
 * they could see everything it read. Two things live here and nowhere else:
 *
 * - `sharedFor`, the one rule for who may read it, worked out at every read: it is shared; every
 *   RFP it touched still exists and none is a practice RFP (those show only to the person working
 *   them, so a conversation that touched one is never anyone else's to read); and every page whose
 *   view shows more to some roles than others (`roleShaped`) was read under a role at or below the
 *   reader's. Anything else reads exactly as a conversation that doesn't exist.
 * - `sharedTurns`, what the reader's copy carries, built up from nothing by an allowlist rather
 *   than the owner's copy minus fields: the question, the answer's words and drawn tables, the
 *   citations, the work line's names and states, and who a waiting card waits on. Never what a
 *   page read returned, what was pinned, the spend, the changes or anything to press.
 */

export interface Shared {
  conversation: Conversation;
  /** The owner's name, for "Shared by <name> · read only". */
  by: string;
}

const RANK: Record<(typeof ACCOUNT_ROLE)[number], number> = { viewer: 0, writer: 1, super_admin: 2 };
const isRole = (r: unknown): r is (typeof ACCOUNT_ROLE)[number] => typeof r === "string" && (ACCOUNT_ROLE as readonly string[]).includes(r);
const pathnameOf = (path: string) => new URL(path, "http://app.local").pathname.replace(/(.)\/$/, "$1");

type Read = { path: string; asked_as: (typeof ACCOUNT_ROLE)[number] | null };

/** Every page the conversation's turns were asked from, pinned or read, with the role its turn was asked under (null on turns from before R8b). */
export function pagesRead(turns: readonly LoadedTurn[]): Read[] {
  const out: Read[] = [];
  for (const turn of turns) {
    const as = (turn.context as Record<string, unknown> | null)?.[ASKED_AS];
    const asked_as = isRole(as) ? as : null;
    const add = (path: unknown) => typeof path === "string" && path.startsWith("/") && !path.startsWith("//") && out.push({ path, asked_as });
    add((turn.context as Record<string, unknown> | null)?.path);
    for (const { part } of turn.parts) {
      const p = part as { type?: string; data?: { path?: unknown; items?: unknown }; input?: { path?: unknown } };
      if (p.type === "data-context") add(p.data?.path);
      if (p.type === "data-items" && Array.isArray(p.data?.items)) for (const item of p.data.items) add((item as { path?: unknown })?.path);
      if (p.type === "dynamic-tool" || p.type?.startsWith("tool-")) add(p.input?.path);
    }
  }
  return out;
}

const rfpOfHref = (href: string | undefined) => (href ? /^\/rfps\/([^/?#]+)/.exec(href)?.[1] : undefined);

/** Every RFP the conversation touched: its own, the ones R8 linked, and any a page it read, a record it pinned, a result it saw or a record it cited names. */
function rfpsTouched(db: Db, conversation: Conversation, turns: readonly LoadedTurn[], reads: readonly Read[], cited: Record<string, Source>): Set<string> {
  const out = new Set<string>();
  for (const s of Object.values(cited)) {
    const id = s.kind === "missing" ? undefined : rfpOfHref(s.href);
    if (id) out.add(id);
  }
  if (conversation.rfp_id) out.add(conversation.rfp_id);
  for (const r of db.select({ id: ask_conversation_rfps.rfp_id }).from(ask_conversation_rfps).where(eq(ask_conversation_rfps.conversation_id, conversation.conversation_id)).all()) out.add(r.id);
  for (const { path } of reads) {
    const id = /^\/rfps\/([^/?#]+)/.exec(pathnameOf(path))?.[1];
    if (id) out.add(id);
  }
  for (const turn of turns) {
    for (const { part } of turn.parts) {
      const items = (part as { type?: string; data?: { items?: unknown } }).type === "data-items" ? (part as { data: { items?: unknown } }).data.items : null;
      if (Array.isArray(items)) for (const item of items) if (typeof (item as { rfp_id?: unknown })?.rfp_id === "string") out.add((item as { rfp_id: string }).rfp_id);
    }
    for (const id of rfpsIn(turn.parts.map((p) => p.part))) out.add(id);
  }
  return out;
}

/** The conversation, read only, when `reader` may read it as shared; null otherwise, exactly as a conversation that doesn't exist. Its owner reads it as their own, never through here. */
export function sharedFor(db: Db, reader: Principal, conversation_id: string): Shared | null {
  const conversation = db.select().from(ask_conversations).where(eq(ask_conversations.conversation_id, conversation_id)).get();
  if (!conversation || !conversation.shared_at || conversation.actor_id === reader.actor_id) return null;
  const { turns } = turnsOf(db, conversation);
  const reads = pagesRead(turns);
  // A record it cited that no longer resolves went with its RFP, or on its own: either way the answer it backs isn't whole.
  const cited = sourcesFor(db, citedIds(turns));
  if (Object.values(cited).some((s) => s.kind === "missing")) return null;
  const rfps = [...rfpsTouched(db, conversation, turns, reads, cited)];
  if (rfps.length) {
    // A deleted RFP took its words' home with it, and a practice RFP is only ever its worker's.
    const there = db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(inArray(rfp_opportunities.rfp_id, rfps)).all().length;
    if (there !== rfps.length) return null;
    if (db.select({ id: practice_rfps.rfp_id }).from(practice_rfps).where(inArray(practice_rfps.rfp_id, rfps)).get()) return null;
  }
  for (const { path, asked_as } of reads) {
    if (!viewAt(pathnameOf(path))?.view.roleShaped) continue;
    // A turn from before R8b kept no role: only a super admin, who sees everything any role does, reads past it.
    if (RANK[reader.role] < (asked_as ? RANK[asked_as] : RANK.super_admin)) return null;
  }
  const name = db.select({ name: people.name }).from(people).where(eq(people.person_id, conversation.person_id)).get()?.name;
  return { conversation, by: name ?? actorName(conversation.actor_id) };
}

/** Whether the conversation touched a practice RFP, the one thing that keeps it from ever being shared (`conversation_share_practice`). */
export function touchedPractice(db: Db, conversation: Conversation): boolean {
  const { turns } = turnsOf(db, conversation);
  const rfps = [...rfpsTouched(db, conversation, turns, pagesRead(turns), sourcesFor(db, citedIds(turns)))];
  return rfps.length > 0 && !!db.select({ id: practice_rfps.rfp_id }).from(practice_rfps).where(inArray(practice_rfps.rfp_id, rfps)).get();
}

/** A turn as a teammate reads it. */
export interface SharedTurn {
  turn_id: string;
  status: LoadedTurn["status"];
  note: string | null;
  started_at: string;
  finished_at: string | null;
  replaces_turn_id: string | null;
  parts: Array<{ role: "user" | "assistant"; part: Part }>;
  /** A card of the owner's from this turn waits on them: their name. A pressed or dismissed card reads as nothing. */
  waiting?: string;
}

/** One saved part, as the reader may have it, or nothing. Built up field by field: what isn't named here isn't sent. */
export function sharedPart(role: "user" | "assistant", part: Part): Part | null {
  const p = part as { type: string; text?: unknown; data?: Record<string, unknown>; toolCallId?: unknown; state?: unknown; output?: unknown };
  if (p.type === "text" && typeof p.text === "string") return { type: "text", text: p.text } as Part;
  if (role === "user") {
    if (p.type === "data-context") {
      const path = typeof p.data?.path === "string" ? p.data.path : "/";
      const rfp_id = typeof p.data?.rfp_id === "string" ? p.data.rfp_id : null;
      return { type: "data-context", data: { path, rfp_id } } as Part;
    }
    if (p.type === MENTIONS_PART) {
      const named = Array.isArray(p.data?.people) ? (p.data.people as Mention[]).filter((m) => typeof m?.name === "string") : [];
      return { type: MENTIONS_PART, data: { people: named.map((m) => ({ name: m.name })) } } as Part;
    }
    return null;
  }
  if (p.type === "step-start") return { type: "step-start" } as Part;
  if (p.type === "data-cite") {
    const strings = (v: unknown) => (Array.isArray(v) ? v.filter((id): id is string => typeof id === "string") : []);
    return { type: "data-cite", data: { ids: strings(p.data?.ids), dropped: strings(p.data?.dropped) } } as Part;
  }
  if (p.type === "tool-ask_show") return { type: p.type, toolCallId: p.toolCallId, state: p.state, input: {}, output: p.output } as Part;
  if (p.type === "dynamic-tool" || p.type.startsWith("tool-")) return { type: p.type, toolCallId: p.toolCallId, state: p.state, input: {} } as Part;
  return null;
}

/**
 * The reader's copy of the loaded turns: `sharedPart` on every part, and who each waiting card
 * waits on. A turn still running is left out: it's the owner's to follow (`?turn=` is theirs), and
 * the reader reads it once it has ended, on their next read.
 */
export function sharedTurns(db: Db, shared: Shared, turns: readonly LoadedTurn[]): SharedTurn[] {
  const ids = turns.map((t) => t.turn_id);
  const waiting = new Set(
    ids.length
      ? db
          .select({ batch: proposed_changes.batch_id })
          .from(proposed_changes)
          .where(and(inArray(proposed_changes.batch_id, ids), eq(proposed_changes.decision, "pending")))
          .all()
          .map((r) => r.batch)
      : [],
  );
  return turns.filter((t) => t.status !== "running").map((t) => ({
    turn_id: t.turn_id,
    // A turn stopped at its owner's allowance reads as any other unfinished turn: the owner's spend isn't the reader's to know.
    status: t.status === "over_allowance" ? "failed" : t.status,
    note: t.status === "over_allowance" ? null : t.note,
    started_at: t.started_at,
    finished_at: t.finished_at,
    replaces_turn_id: t.replaces_turn_id,
    parts: t.parts.flatMap(({ role, part }) => {
      const kept = sharedPart(role, part as Part);
      return kept ? [{ role, part: kept }] : [];
    }),
    ...(waiting.has(t.turn_id) ? { waiting: shared.by } : {}),
  }));
}

/** The cited records as the reader may open them: one under an RFP that's gone, or that they can't see, reads as plain words. */
export function sharedSources(db: Db, reader: Principal, ids: readonly string[]): Record<string, Source> {
  const sources = sourcesFor(db, ids);
  const rfps = [...new Set(Object.values(sources).flatMap((s) => (s.kind === "missing" ? [] : [rfpOfHref(s.href)])).filter((id): id is string => !!id))];
  const there = new Set(rfps.length ? db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(inArray(rfp_opportunities.rfp_id, rfps)).all().map((r) => r.id) : []);
  const practice = new Map(rfps.length ? db.select({ id: practice_rfps.rfp_id, actor: practice_rfps.actor_id }).from(practice_rfps).where(inArray(practice_rfps.rfp_id, rfps)).all().map((r) => [r.id, r.actor]) : []);
  const ok = (id: string) => there.has(id) && (!practice.has(id) || practice.get(id) === reader.actor_id);
  return Object.fromEntries(
    Object.entries(sources).map(([id, s]) => {
      const rfp = s.kind === "missing" ? undefined : rfpOfHref(s.href);
      return [id, rfp && !ok(rfp) ? { kind: "missing", label: NOT_AVAILABLE } : s];
    }),
  );
}

/**
 * The whole of what a teammate's read of a shared conversation answers with, built here and only
 * here (the route adds nothing): the conversation's own name and place, who shared it, the turns
 * through `sharedTurns`, and the citations they may open. Nothing to press, take back or decide,
 * no spend and no running turn to follow (`?turn=` is the owner's). A window of turns pages as the
 * owner's does.
 */
export function sharedRead(db: Db, reader: Principal, shared: Shared, opts: { before?: string | null; limit?: number } = {}) {
  const { conversation } = shared;
  // A turn whose process went away reads as interrupted, as the owner's read would make it.
  interruptStale(db, { conversation_id: conversation.conversation_id });
  const { turns, earlier } = turnsOf(db, conversation, opts);
  const copy = sharedTurns(db, shared, turns);
  return {
    conversation: {
      conversation_id: conversation.conversation_id,
      title: conversation.title,
      scope: conversation.scope,
      rfp_id: conversation.rfp_id,
      marked_at: conversation.marked_at,
      updated_at: conversation.updated_at,
    },
    shared: { by: shared.by },
    turns: copy,
    earlier,
    sources: sharedSources(db, reader, citedIds(copy)),
    cards: {},
    changes: {},
    undo: {},
    read_from: null,
  };
}
