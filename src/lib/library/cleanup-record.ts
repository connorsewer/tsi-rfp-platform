import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { notBySignet } from "@/lib/domain/actor-kind";
import { content_items, verification_ledger, workflow_events, type GovernanceFlag } from "@/lib/domain/schema";
import { actorName } from "@/lib/shell/people";
import { CLEANUP_LABELS, cleanupFlags, neverUsed, type CleanupFlag, type CleanupSource } from "./cleanup";
import { keptFlags } from "./facts-flags";
import { oneClientMark } from "./one-client-read";
import { stalenessOf } from "./staleness";
import { sentSinceCached, usedOf } from "./used";

/**
 * Every cleanup flag an entry carries, and who settled each and when, read from what the app
 * already records: a person's one-client word, the review after a facts or out-of-date read,
 * and the keep-apart and replace acts of Compare and Not a duplicate. No field of its own: the
 * team's "who fixed which flag when" is the log they already write.
 */

/** A settled flag, in words: "Marked general" by Joana on a date. `by` is a name, or null when nobody is on record. */
export interface Settled {
  words: string;
  by: string | null;
  at: string;
}

/** One line of an entry's cleanup: a flag still open (`settled` null) or one a person settled. */
export interface CleanupLine {
  /** Null on a Compare record the app can't tie to one flag (a pair settled before the act named it). */
  flag: CleanupFlag | null;
  label: string;
  settled: Settled | null;
}

type Meta = {
  family?: { main_id?: string; probability?: unknown };
  refine_keep_separate?: unknown;
  facts_check?: { flags?: GovernanceFlag[]; at?: string };
};

const metaOf = (m: unknown) => (m ?? {}) as Meta;
const keptApartFrom = (m: unknown): string[] => {
  const k = metaOf(m).refine_keep_separate;
  return Array.isArray(k) ? k.filter((x): x is string => typeof x === "string") : [];
};

/**
 * The flags still waiting on a person: `cleanupFlags` less what a person's word settled but the
 * flag itself keeps (it still steers drafting). A reference marked one client stays One client
 * only, and a version kept apart from its main answer stays in the family, yet neither is on
 * anyone's list. Pure, so a per-person list can read it over the whole library.
 */
export function openCleanupFlags(item: CleanupSource): CleanupFlag[] {
  const m = metaOf(item.metadata);
  const main = m.family?.main_id;
  return cleanupFlags(item).filter((f) => {
    if (f === "one_client") return !oneClientMark(item.metadata);
    if (f === "variant") return !(main && keptApartFrom(item.metadata).includes(main));
    return true;
  });
}

type Item = typeof content_items.$inferSelect;

/** A review on record: a trust decision (the ledger) or a recheck approved through a review link. */
interface Review {
  by: string;
  at: string;
}

function reviewsOf(db: Db, id: string): Review[] {
  // Signet's own moves (an import, a demotion by rule) are not a review: the row names no reviewer.
  const ledger = db
    .select({ by: verification_ledger.actor_id, at: verification_ledger.at })
    .from(verification_ledger)
    .where(and(eq(verification_ledger.content_item_id, id), notBySignet(verification_ledger.actor_id)))
    .all();
  const rechecks = db
    .select({ by: workflow_events.actor_id, at: workflow_events.event_at, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "content.rechecked"), eq(workflow_events.related_object_id, id)))
    .all()
    .filter((e) => (e.metadata as { action?: unknown }).action === "approve_accurate");
  return [...ledger, ...rechecks.map(({ by, at }) => ({ by, at }))].sort((a, b) => a.at.localeCompare(b.at));
}

/** The first review on or after a read, else the entry's own last review (an import's date, with nobody named). */
function reviewAfter(reviews: Review[], readAt: string, lastReviewed: string | null): { by: string | null; at: string } | null {
  if (!lastReviewed || lastReviewed < readAt) return null;
  const r = reviews.find((x) => x.at >= readAt);
  return r ? { by: r.by, at: r.at } : { by: null, at: lastReviewed };
}

const quoted = (t: string) => `“${t.trim().replace(/[.?!:;]+$/, "")}”`;

/** The keep-apart acts (Compare's Keep both, Not a duplicate) between this entry and the others it is kept apart from. */
function keptApart(db: Db, item: Item, name: (id: string) => string): CleanupLine[] {
  const partners = keptApartFrom(item.metadata);
  if (!partners.length) return [];
  const id = item.content_item_id;
  const events = db
    .select({ actor: workflow_events.actor_id, at: workflow_events.event_at, on: workflow_events.related_object_id, reason: workflow_events.reason, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "content.edited"), inArray(workflow_events.related_object_id, [id, ...partners])))
    .orderBy(asc(workflow_events.sequence))
    .all();
  const titles = new Map(db.select({ id: content_items.content_item_id, title: content_items.title }).from(content_items).where(inArray(content_items.content_item_id, partners)).all().map((t) => [t.id, t.title]));
  const main = metaOf(item.metadata).family?.main_id;
  const out = new Map<string, CleanupLine>();
  for (const e of events) {
    const m = e.metadata as { kept_separate_from?: unknown; relation?: unknown };
    const from = Array.isArray(m.kept_separate_from) ? (m.kept_separate_from as string[]) : [];
    const others = e.on === id ? from.filter((o) => partners.includes(o)) : from.includes(id) && e.on ? [e.on] : [];
    for (const other of others) {
      if (!titles.has(other)) continue;
      // The act names the pair it settled; older Keep both records don't, so a version's main answer is the one tie left.
      const flag: CleanupFlag | null = e.reason?.startsWith("Not a duplicate")
        ? "folded"
        : m.relation === "conflict"
          ? "conflict"
          : m.relation === "folded"
            ? "folded"
            : other === main || m.relation === "variant"
              ? "variant"
              : null;
      // The latest act on a pair stands.
      out.set(other, { flag, label: flag ? CLEANUP_LABELS[flag] : "Compared side by side", settled: { words: `Kept apart from ${quoted(titles.get(other)!)}`, by: name(e.actor), at: e.at } });
    }
  }
  return [...out.values()];
}

/** Entries retired as replaced by this one (Compare's Keep one or Merge, or Replace with): the pair is settled here. */
function replacedHere(db: Db, item: Item, name: (id: string) => string): CleanupLine[] {
  return db
    .select({ title: content_items.title, metadata: content_items.metadata })
    .from(content_items)
    .where(sql`json_extract(${content_items.metadata}, '$.replaced_by.id') = ${item.content_item_id}`)
    .all()
    .flatMap((r) => {
      const by = (r.metadata as { replaced_by?: { by?: unknown; at?: unknown } }).replaced_by;
      if (typeof by?.at !== "string") return [];
      return [{ flag: null, label: "Compared side by side", settled: { words: `Kept over ${quoted(r.title)}, which is retired`, by: typeof by.by === "string" ? name(by.by) : null, at: by.at } }];
    });
}

/**
 * The entry's cleanup, open flags first in `CLEANUP_FLAGS` order, then what was settled, newest
 * first. `roster` names people whose ids are uuids.
 */
export function entryCleanup(db: Db, item: Item, roster?: Map<string, string>): CleanupLine[] {
  const name = (id: string) => actorName(id, roster);
  const source = { metadata: item.metadata as Record<string, unknown> | null, last_reviewed_at: item.last_reviewed_at, content_hash: item.content_hash };
  const use = usedOf(item, sentSinceCached(db).get(item.content_item_id));
  const open: CleanupLine[] = [...openCleanupFlags(source), ...(neverUsed({ origin: item.origin, used: use.total, lastUsed: use.last }) ? (["never_used"] as const) : [])].map((flag) => ({
    flag,
    label: CLEANUP_LABELS[flag],
    settled: null,
  }));
  const settled: CleanupLine[] = [];

  const mark = oneClientMark(item.metadata);
  if (mark?.at) settled.push({ flag: "one_client", label: CLEANUP_LABELS.one_client, settled: { words: mark.value ? "Kept as one client" : "Marked general", by: mark.by ? name(mark.by) : null, at: mark.at } });

  // A facts or out-of-date read settled by the review after it, as `cleanupFlags` clears it.
  const reviews = item.last_reviewed_at ? reviewsOf(db, item.content_item_id) : [];
  const facts = metaOf(item.metadata).facts_check;
  if (facts?.flags?.length && facts.at && keptFlags(facts.flags).length) {
    const r = reviewAfter(reviews, facts.at, item.last_reviewed_at);
    if (r) settled.push({ flag: "facts", label: CLEANUP_LABELS.facts, settled: { words: "Facts checked", by: r.by && name(r.by), at: r.at } });
  }
  const stale = stalenessOf(item);
  if (stale?.stale) {
    const r = reviewAfter(reviews, stale.at, item.last_reviewed_at);
    if (r) settled.push({ flag: "out_of_date", label: CLEANUP_LABELS.out_of_date, settled: { words: "Dates checked", by: r.by && name(r.by), at: r.at } });
  }

  settled.push(...keptApart(db, item, name), ...replacedHere(db, item, name));
  // A flag raised again after it was settled shows once, as open.
  const raised = new Set(open.map((l) => l.flag));
  return [...open, ...settled.filter((l) => !l.flag || !raised.has(l.flag)).sort((a, b) => b.settled!.at.localeCompare(a.settled!.at))];
}
