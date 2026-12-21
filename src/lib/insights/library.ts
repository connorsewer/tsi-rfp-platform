import { sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import { RETIRED_TRUST } from "@/lib/library/cleanup";
import { NONE } from "@/lib/library/facets";
import { libraryHealth, type LibraryHealth } from "@/lib/library/load";
import { ownerSuggestions } from "@/lib/library/owner-suggest";
import { recheckDue } from "@/lib/library/review-cadence";
import { outcomeSignals, type OutcomeSignal } from "@/lib/outcomes/signals";
import { dayInZone, instantMs, startOfDayIn, teamZone } from "@/lib/time/zone";
import { libraryGaps, type GapGroup } from "./gaps";
import { sentSinceCached, usedOf } from "@/lib/library/used";

/**
 * Insights › Library. How much of the library is safe to use as is, what comes due for
 * review, and which answers get used. Read-only; no model calls.
 */

/** Trust statuses folded into the four groups a reader acts on. */
export const TRUST_GROUPS = [
  { key: "approved", label: "Approved", statuses: ["approved_trusted", "approved_with_conditions"] },
  { key: "review", label: "In review", statuses: ["review_needed"] },
  { key: "unreviewed", label: "Unreviewed", statuses: ["imported_unreviewed"] },
  { key: "retired", label: "Stale or set aside", statuses: ["stale", "superseded", "archived", "rejected", "reference_only", "opportunity_specific"] },
] as const;

export type TrustGroupKey = (typeof TRUST_GROUPS)[number]["key"];
const GROUP_OF = new Map<string, TrustGroupKey>(TRUST_GROUPS.flatMap((g) => g.statuses.map((s) => [s, g.key] as const)));

export interface TopicTrust {
  /** A domain tag, NONE ("none") for untagged items, or "_other" for the folded tail. */
  topic: string;
  total: number;
  counts: Record<TrustGroupKey, number>;
}

export interface MonthDue {
  /** "Oct", or "Overdue" for dates already past. */
  label: string;
  count: number;
  overdue: boolean;
}

export interface UsedAnswer {
  content_item_id: string;
  title: string;
  topic: string | null;
  trust_status: string;
  usage_count: number;
  signal: OutcomeSignal;
}

export interface LibraryInsights {
  health: LibraryHealth;
  /** Approved items whose review date has passed. */
  overdue: number;
  /** Approved items with a review date, stored or from the policy's cadence: the ones `overdue` and `due` count. */
  with_due: number;
  topics: TopicTrust[];
  due: MonthDue[];
  most_used: UsedAnswer[];
  /** D-028: questions drafting found no source for, by subject area. */
  gaps: GapGroup[];
  /** B6: the validation pace. Entries in use a person has decided on, of all in use, and how many of those were checked since Monday. */
  reviewed: { done: number; total: number; this_week: number };
}

/** The decided statuses Today's top-100 review counts as reviewed (REVIEWED in today/acts.ts), less the retired ones this page leaves out. */
const DECIDED = new Set(["approved_trusted", "approved_with_conditions", "reference_only", "opportunity_specific"]);

export const TOPIC_LIMIT = 8;
const MONTHS = 6;

const emptyCounts = (): Record<TrustGroupKey, number> => ({ approved: 0, review: 0, unreviewed: 0, retired: 0 });

const RETIRED = new Set<string>(RETIRED_TRUST);

export function libraryInsights(db: Db, now = new Date()): LibraryInsights {
  // The same entries the library list and its health count, so retired entries and
  // copies folded into another entry don't swell the totals.
  const items = db
    .select({
      id: content_items.content_item_id,
      title: content_items.title,
      trust: content_items.trust_status,
      topics: content_items.domain_tags,
      usage: content_items.usage_count,
      next_due: content_items.next_review_due_at,
      last_reviewed: content_items.last_reviewed_at,
      cadence: content_items.review_cadence,
      folded: sql<string | null>`json_extract(${content_items.metadata}, '$.refine.duplicate_of')`,
    })
    .from(content_items)
    .all()
    .filter((i) => !RETIRED.has(i.trust) && !i.folded)
    // The same due date Today's recheck acts use, so the two never disagree.
    .map((i) => ({ ...i, due: recheckDue({ next_review_due_at: i.next_due, last_reviewed_at: i.last_reviewed, domain_tags: i.topics, review_cadence: i.cadence }) }));

  // Trust by topic. An item tagged with two topics counts under both; the folded tail sums the rest.
  const byTopic = new Map<string, TopicTrust>();
  for (const it of items) {
    const group = GROUP_OF.get(it.trust) ?? "retired";
    for (const topic of it.topics.length ? it.topics : [NONE]) {
      const t = byTopic.get(topic) ?? { topic, total: 0, counts: emptyCounts() };
      t.total++;
      t.counts[group]++;
      byTopic.set(topic, t);
    }
  }
  const ranked = [...byTopic.values()].sort((a, b) => b.total - a.total || a.topic.localeCompare(b.topic));
  const topics = ranked.slice(0, TOPIC_LIMIT);
  const tail = ranked.slice(TOPIC_LIMIT);
  if (tail.length) {
    const other: TopicTrust = { topic: "_other", total: 0, counts: emptyCounts() };
    for (const t of tail) {
      other.total += t.total;
      for (const g of TRUST_GROUPS) other.counts[g.key] += t.counts[g.key];
    }
    topics.push(other);
  }

  // Review dates on approved items: overdue, then the next six calendar months.
  const approved = items.filter((i) => GROUP_OF.get(i.trust) === "approved" && i.due);
  const nowMs = now.getTime();
  const months: MonthDue[] = [{ label: "Overdue", count: 0, overdue: true }];
  const starts: number[] = [];
  for (let i = 0; i <= MONTHS; i++) starts.push(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i, 1));
  for (let i = 0; i < MONTHS; i++) {
    months.push({ label: new Date(starts[i]).toLocaleDateString("en-US", { month: "short", timeZone: "UTC" }), count: 0, overdue: false });
  }
  for (const it of approved) {
    const t = instantMs(it.due);
    if (Number.isNaN(t)) continue;
    if (t < nowMs) months[0].count++;
    else {
      const i = starts.findIndex((s, k) => k < MONTHS && t >= s && t < starts[k + 1]);
      if (i >= 0) months[i + 1].count++;
    }
  }

  const signals = outcomeSignals(db);
  const none: OutcomeSignal = { won: 0, lost: 0, reuse: 0, rework: 0 };
  // D-256: Used is Responsive's count plus each bid sent since, the number the Library sorts on.
  const sent = sentSinceCached(db);
  const most_used = items
    .map((i) => ({ ...i, used: usedOf({ usage_count: i.usage, last_used_at: null }, sent.get(i.id)).total }))
    .filter((i) => i.used > 0)
    .sort((a, b) => b.used - a.used || a.title.localeCompare(b.title))
    .slice(0, 6)
    .map((i) => ({
      content_item_id: i.id,
      title: i.title,
      topic: i.topics[0] ?? null,
      trust_status: i.trust,
      usage_count: i.used,
      signal: signals.get(i.id) ?? none,
    }));

  // The week starts Monday in the team's zone, as Today's weekly acts do.
  const weekday = new Date(`${dayInZone(now, teamZone())}T00:00:00Z`).getUTCDay();
  const monday = startOfDayIn(now, teamZone(), -((weekday + 6) % 7)).getTime();
  const decided = items.filter((i) => DECIDED.has(i.trust));
  const reviewed = { done: decided.length, total: items.length, this_week: decided.filter((i) => i.last_reviewed && new Date(i.last_reviewed).getTime() >= monday).length };

  const health = { ...libraryHealth(db, now), suggestedOwners: ownerSuggestions(db, now).suggested };
  return { health, overdue: months[0].count, with_due: approved.length, topics, due: months, most_used, gaps: libraryGaps(db, now), reviewed };
}
