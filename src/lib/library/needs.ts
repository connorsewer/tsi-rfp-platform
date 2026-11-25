import { sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { domain_owners, fact_stewardship, facts_registry, people } from "@/lib/domain/schema";
import { factStewardship } from "@/lib/facts/stewardship";
import { coverFor, isAway, whoLeft } from "@/lib/people/directory";
import { teamDay } from "@/lib/time/days";
import { instantMs } from "@/lib/time/zone";
import type { CleanupFlag } from "./cleanup";
import { isRetired } from "@/lib/domain/trust-sets";
import { verdictsToConfirm } from "./expert-verdicts";
import { libraryListFingerprint } from "./fingerprint";
import { loadLibraryRows } from "./load";
import { rechecksDue } from "./review-cadence";

/**
 * D-548. Everything in the Library that needs a person, one item per entry or fact, each with the
 * reasons it is here (in a fixed order) and the one person it waits on. Read only: it calls the
 * checks that already exist and stores nothing. Today, Lite Today, the Library's "Needs a person"
 * filter and Ask all read this, so a count means the same thing everywhere.
 */

/** In order: the first reason names the item's line and its one press. */
export const NEED_REASONS = ["expert_verdict", "fact_due", "cleanup", "recheck", "review_needed", "sent_before"] as const;
export type NeedReason = (typeof NEED_REASONS)[number];

/** The cleanup flags that hold an entry back from a bulk approval (cleanup.ts HOLDS); the others wait for later. */
export const NEED_FLAGS: readonly CleanupFlag[] = ["folded", "conflict", "facts", "no_answer", "out_of_date"];

/**
 * How the person was found: the item's writer (D-554), its expert, the expert's backup, the subject area's
 * (owner or backup), or nobody. `_away`: named but away, with nobody to cover.
 */
export type OwnerWhy = "writer" | "writer_away" | "expert" | "expert_away" | "backup" | "area" | "nobody";

export interface NeedItem {
  /** `entry:<id>` or `fact:<id>`. */
  key: string;
  kind: "entry" | "fact";
  id: string;
  title: string;
  reasons: NeedReason[];
  /** The person it waits on (a People id), or null for nobody: those go to the super admins. */
  owner: string | null;
  ownerWhy: OwnerWhy;
  /** What each reason has to say: the recheck's due date, the flags, the expert. */
  recheckDue: string | null;
  flags: CleanupFlag[];
  expert: string | null;
  /** A fact's next check (null: never dated or confirmed). */
  factDue: string | null;
  /** Rank inputs: sent in bids first, then most used. */
  sent: boolean;
  used: number;
  href: string;
}

const STATUSES_SENT = ["imported_unreviewed", "stale"] as const;

export interface Who {
  usable: (id: string | null | undefined) => id is string;
  away: (id: string) => boolean;
  area: (domains: readonly string[]) => string | null;
}

export function whoReader(db: Db, now: Date): Who {
  const roster = new Map(db.select({ id: people.person_id, away_until: people.away_until }).from(people).all().map((p) => [p.id, p] as const));
  // A person the directory marked leaving owns nothing here.
  const left = new Set(whoLeft(db.select({ person_id: domain_owners.person_id, effective_to: domain_owners.effective_to }).from(domain_owners).all()));
  const today = teamDay(now);
  const covers = new Map<string, string | null>();
  const coverOf = (domain: string) => {
    if (!covers.has(domain)) covers.set(domain, coverFor(db, domain, { now }).ask?.person_id ?? null);
    return covers.get(domain)!;
  };
  return {
    usable: (id): id is string => !!id && roster.has(id) && !left.has(id),
    away: (id) => isAway({ away_until: roster.get(id)?.away_until ?? null }, today),
    // The area's owner, or its backup while the owner is away (coverFor, D-022).
    area: (domains) => domains.map(coverOf).find((x): x is string => !!x) ?? null,
  };
}

/** D-548 expert rule, in order: the item's expert (or the area's cover while away), then the subject area, then nobody. */
export function entryOwner(who: Who, owner_id: string | null, domains: readonly string[]): { owner: string | null; why: OwnerWhy } {
  if (who.usable(owner_id)) {
    if (!who.away(owner_id)) return { owner: owner_id, why: "expert" };
    // An entry has no backup of its own; the area's cover takes it while the owner is away.
    const area = who.area(domains);
    return area && area !== owner_id ? { owner: area, why: "area" } : { owner: owner_id, why: "expert_away" };
  }
  const area = who.area(domains);
  return area ? { owner: area, why: "area" } : { owner: null, why: "nobody" };
}

export function factOwner(who: Who, owner_id: string | null, backup_id: string | null): { owner: string | null; why: OwnerWhy } {
  if (who.usable(owner_id)) {
    if (!who.away(owner_id)) return { owner: owner_id, why: "expert" };
    if (who.usable(backup_id) && !who.away(backup_id)) return { owner: backup_id, why: "backup" };
    return { owner: owner_id, why: "expert_away" };
  }
  if (who.usable(backup_id)) return { owner: backup_id, why: "backup" };
  return { owner: null, why: "nobody" };
}

/**
 * D-554: who an item waits on, from its first reason. A review waits on the expert's sign-off; everything
 * else is upkeep and waits on the writer. A writer who left counts as none, and while the writer is away
 * the expert rule (backup, then the area's cover) takes it. With no writer it is the expert rule, as before.
 */
export function waitsOn(who: Who, first: NeedReason, writer_id: string | null, expert: () => { owner: string | null; why: OwnerWhy }): { owner: string | null; why: OwnerWhy } {
  if (first === "review_needed" || !who.usable(writer_id)) return expert();
  if (!who.away(writer_id)) return { owner: writer_id, why: "writer" };
  const cover = expert();
  return cover.owner && cover.owner !== writer_id && !who.away(cover.owner) ? cover : { owner: writer_id, why: "writer_away" };
}

const memo = new WeakMap<Db, { key: string; items: readonly NeedItem[] }>();

/**
 * Every item, ranked: by first reason, then sent in bids, then most used, then the oldest date.
 * One memo per database, shared by every viewer: any write moves the Library fingerprint, so a
 * press never leaves its line showing; the hour moves the due dates. Callers share the array, so it is read only.
 */
export function libraryNeeds(db: Db, now: Date = new Date()): readonly NeedItem[] {
  const key = `${libraryListFingerprint(db)}|${now.toISOString().slice(0, 13)}`;
  const hit = memo.get(db);
  if (hit && hit.key === key) return hit.items;
  const items = readNeeds(db, now);
  memo.set(db, { key, items });
  return items;
}

function readNeeds(db: Db, now: Date): NeedItem[] {
  const who = whoReader(db, now);
  const rows = loadLibraryRows(db).filter((r) => !isRetired(r.trust) && r.type !== "attachment");
  const recheck = new Map(rechecksDue(db, now).map((r) => [r.content_item_id, r.due] as const));
  const verdicts = new Map(verdictsToConfirm(db).map((v) => [v.content_item_id, v.reviewer] as const));
  // D-155: unreviewed entries TSI already sent are worth confirming.
  const sentIds = new Set(
    db
      .all<{ id: string }>(
        sql`select distinct c.content_item_id as id from content_items c join shipped_answers s on s.content_item_id = c.content_item_id
            where c.trust_status in (${sql.join(STATUSES_SENT.map((s) => sql`${s}`), sql`, `)}) and s.match in ('same', 'newer', 'older')`,
      )
      .map((r) => r.id),
  );
  const items: NeedItem[] = [];
  for (const r of rows) {
    const flags = NEED_FLAGS.filter((f) => r.cleanup.includes(f));
    const sent = sentIds.has(r.id);
    const reasons = NEED_REASONS.filter((reason) => {
      switch (reason) {
        case "expert_verdict":
          return verdicts.has(r.id);
        case "cleanup":
          return flags.length > 0;
        case "recheck":
          return recheck.has(r.id);
        case "review_needed":
          return r.trust === "review_needed";
        case "sent_before":
          return sent;
        default:
          return false;
      }
    });
    if (!reasons.length) continue;
    const { owner, why } = waitsOn(who, reasons[0], r.writer ?? null, () => entryOwner(who, r.owner, r.topic));
    items.push({
      key: `entry:${r.id}`,
      kind: "entry",
      id: r.id,
      title: r.title,
      reasons,
      owner,
      ownerWhy: why,
      recheckDue: recheck.get(r.id) ?? null,
      flags,
      expert: verdicts.get(r.id) ?? null,
      factDue: null,
      sent,
      used: r.used ?? 0,
      href: `/content/${r.id}`,
    });
  }
  const steward = factStewardship(db, now.getTime());
  const kept = new Map(db.select().from(fact_stewardship).all().map((s) => [s.fact_id, s] as const));
  const facts = db.select({ fact_id: facts_registry.fact_id, label: facts_registry.label, value: facts_registry.value_text }).from(facts_registry).all();
  for (const f of facts) {
    const s = steward.get(f.fact_id);
    // Due: never dated or confirmed, or its review period has run out (D-101). Owned or not.
    if (!s || (s.due_at && instantMs(s.due_at) > now.getTime())) continue;
    const k = kept.get(f.fact_id);
    const { owner, why } = waitsOn(who, "fact_due", k?.writer_id ?? null, () => factOwner(who, k?.owner_id ?? null, k?.backup_id ?? null));
    items.push({
      key: `fact:${f.fact_id}`,
      kind: "fact",
      id: f.fact_id,
      title: `${f.label}: ${f.value}`,
      reasons: ["fact_due"],
      owner,
      ownerWhy: why,
      recheckDue: null,
      flags: [],
      expert: null,
      factDue: s.due_at,
      sent: false,
      used: 0,
      href: `/content/facts?q=${encodeURIComponent(f.label)}`,
    });
  }
  const order = (i: NeedItem) => NEED_REASONS.indexOf(i.reasons[0]);
  const dateOf = (i: NeedItem) => i.recheckDue ?? i.factDue ?? "";
  return items.sort((a, b) => order(a) - order(b) || Number(b.sent) - Number(a.sent) || b.used - a.used || dateOf(a).localeCompare(dateOf(b)) || a.title.localeCompare(b.title));
}

/** The items waiting on any of these ids (a person's actor id and People row). */
export function needsFor(items: readonly NeedItem[], ids: readonly string[]): NeedItem[] {
  return items.filter((i) => !!i.owner && ids.includes(i.owner));
}

/** The items nobody owns, for the super admins. */
export const needsOfNobody = (items: readonly NeedItem[]): NeedItem[] => items.filter((i) => !i.owner);

/** Counts by first reason, for a row's meta line ("3 facts to confirm, 3 to recheck"). */
export function reasonCounts(items: readonly NeedItem[]): Array<{ reason: NeedReason; n: number }> {
  return NEED_REASONS.map((reason) => ({ reason, n: items.filter((i) => i.reasons[0] === reason).length })).filter((c) => c.n > 0);
}
