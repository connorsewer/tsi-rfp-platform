import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { policy } from "@/config/policy";
import type { Db } from "@/lib/domain/db";
import type { REVIEW_CADENCE } from "@/lib/domain/enums";
import { answer_outcome_marks, content_items, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { coverFor } from "@/lib/people/directory";
import { outOfDateRead } from "./staleness";
import { notPractice } from "@/lib/tour/practice-scope";
import { DAY_MS } from "@/lib/time/day";
import { tsiDay, tsiDayOf } from "@/lib/time/days";
import { dueAt, NEVER, NEVER_CYCLE, type Cycle } from "./keeping-terms";

/**
 * D-023. The library keeps itself current: every approved answer comes round for a recheck on
 * its subject area's cadence (policy.library.review_cadence_months). The date is the item's
 * own `next_review_due_at` when it has one, else its last review plus the cadence. A
 * recheck is an ordinary trust decision by a person, which restamps the date. Documents with
 * a valid-through date renew through D-021 instead, so they are left out here.
 *
 * D-028: two signals bring an answer round early, whatever its date. A rework mark on an
 * answer that cited it (the latest mark on that answer, after the item's last review), and
 * the tagging pass reading it as out of date (Jev, after its last review). Approving again
 * restamps the review, which clears both.
 */

/** Statuses a writer can cite: these are the ones whose freshness matters. */
const IN_USE = ["approved_trusted", "approved_with_conditions", "reference_only"] as const;


/**
 * The cadences a person can set on one entry, in months. The entry's own cadence wins over
 * its subject areas'; the other stored values (per use, event driven, none) keep the policy's.
 */
export const ENTRY_CADENCE_MONTHS = { monthly: 1, quarterly: 3, semiannual: 6, annual: 12, biennial: 24 } as const satisfies Partial<Record<(typeof REVIEW_CADENCE)[number], number>>;
export type EntryCadence = keyof typeof ENTRY_CADENCE_MONTHS;
export const ENTRY_CADENCES = Object.keys(ENTRY_CADENCE_MONTHS) as EntryCadence[];
export const isEntryCadence = (v: unknown): v is EntryCadence => typeof v === "string" && Object.hasOwn(ENTRY_CADENCE_MONTHS, v);
/** D-576: what a person may set on one entry: a cadence from the list, or Never. */
export type EntryCycleChoice = EntryCadence | typeof NEVER;
export const ENTRY_CYCLE_CHOICES: readonly EntryCycleChoice[] = [...ENTRY_CADENCES, NEVER];
export const isEntryCycleChoice = (v: unknown): v is EntryCycleChoice => v === NEVER || isEntryCadence(v);

/** The entry's cycle: Never when set so (D-576), else its months as `cadenceMonths` reads them. */
export function entryCycle(domains: string[], entry?: string | null): Cycle {
  return entry === NEVER ? NEVER_CYCLE : { months: cadenceMonths(domains, entry) };
}

/** "Every month", "Every 6 months", "Every year", "Every 2 years". */
export function cadenceWords(months: number): string {
  if (months === 1) return "Every month";
  if (months === 12) return "Every year";
  if (months % 12 === 0) return `Every ${months / 12} years`;
  return `Every ${months} months`;
}

/** The entry's own cadence when it has one, else the shortest among its subject areas, else the default. */
export function cadenceMonths(domains: string[], entry?: string | null): number {
  if (isEntryCadence(entry)) return ENTRY_CADENCE_MONTHS[entry];
  const table = policy.library.review_cadence_months.value;
  const own = domains.map((d) => table[d]).filter((n): n is number => typeof n === "number");
  return own.length ? Math.min(...own) : table.default;
}

export function addMonths(iso: string, months: number): string {
  const d = new Date(iso);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString();
}

/**
 * When the item is next due: its own date, else its last review plus the cadence, else never. An entry
 * on Never (D-576) has no next date: a stored one was set from the old cadence, and comes back with it.
 */
export function recheckDue(item: { next_review_due_at: string | null; last_reviewed_at: string | null; domain_tags: string[]; review_cadence?: string | null }): string | null {
  if (item.review_cadence === NEVER) return null;
  if (item.next_review_due_at) return item.next_review_due_at;
  // D-554: the one due-date sum every Library item uses.
  return dueAt(item.last_reviewed_at, entryCycle(item.domain_tags, item.review_cadence));
}

export interface RecheckItem {
  content_item_id: string;
  title: string;
  due: string;
  overdue: boolean;
  /** Who rechecks it: the item's owner, else whoever covers its subject area today (D-022). */
  owner_id: string | null;
  owner_name: string | null;
  cadence_months: number;
  /** Why it came round early (D-028), else null for its cadence. */
  why: string | null;
}

/**
 * Approved answers whose recheck falls due within the window or has passed, oldest first,
 * each with the person who should recheck it.
 */
export function rechecksDue(db: Db, now: Date = new Date()): RecheckItem[] {
  const horizon = tsiDay(new Date(now.getTime() + policy.library.review_due_window_days.value * DAY_MS));
  const today = tsiDay(now);
  const rows = db
    .select({
      content_item_id: content_items.content_item_id,
      title: content_items.title,
      owner_id: content_items.owner_id,
      domain_tags: content_items.domain_tags,
      review_cadence: content_items.review_cadence,
      next_review_due_at: content_items.next_review_due_at,
      last_reviewed_at: content_items.last_reviewed_at,
      metadata: content_items.metadata,
      content_hash: content_items.content_hash,
    })
    .from(content_items)
    .where(and(inArray(content_items.trust_status, [...IN_USE]), ne(content_items.content_type, "attachment")))
    .all();
  const covers = new Map<string, ReturnType<typeof coverFor>>();
  const cover = (domain: string) => {
    if (!covers.has(domain)) covers.set(domain, coverFor(db, domain, { now }));
    return covers.get(domain)!;
  };
  const flags = earlyRechecks(db);
  const out: RecheckItem[] = [];
  for (const r of rows) {
    const reviewed = r.last_reviewed_at ?? "";
    const stale = outOfDateRead(r);
    const early = flags.get(r.content_item_id)?.find((f) => f.at > reviewed) ?? (stale ? { at: stale.at, why: "The fact checker reads it as out of date" } : undefined);
    const due = early?.at ?? recheckDue(r);
    // The due instant's day on the same Eastern clock as today and the horizon.
    const dueDay = due ? tsiDayOf(due) : null;
    if (!due || !dueDay || dueDay > horizon) continue;
    const ask = r.owner_id ? null : r.domain_tags.map((d) => cover(d).ask).find(Boolean) ?? null;
    out.push({
      content_item_id: r.content_item_id,
      title: r.title,
      due,
      overdue: dueDay < today,
      owner_id: r.owner_id ?? ask?.person_id ?? null,
      owner_name: ask?.name ?? null,
      cadence_months: cadenceMonths(r.domain_tags, r.review_cadence),
      why: early?.why ?? null,
    });
  }
  // Flagged answers first: something specific says they may be wrong.
  return out.sort((a, b) => Number(!a.why) - Number(!b.why) || a.due.localeCompare(b.due) || a.title.localeCompare(b.title));
}

/** Library items cited by an answer whose latest outcome mark is rework, newest mark first. */
export function earlyRechecks(db: Db): Map<string, Array<{ at: string; why: string }>> {
  const marks = db
    .select({ m: answer_outcome_marks, sources: response_items.source_content_item_ids, rfp_name: rfp_opportunities.rfp_name })
    .from(answer_outcome_marks)
    .innerJoin(response_items, eq(response_items.response_item_id, answer_outcome_marks.response_item_id))
    .innerJoin(rfp_opportunities, eq(rfp_opportunities.rfp_id, answer_outcome_marks.rfp_id))
    // D-132: a rework mark on a practice RFP never sends a library entry to recheck.
    .where(notPractice(answer_outcome_marks.rfp_id))
    .orderBy(desc(answer_outcome_marks.marked_at))
    .all();
  const seen = new Set<string>();
  const out = new Map<string, Array<{ at: string; why: string }>>();
  for (const { m, sources, rfp_name } of marks) {
    if (seen.has(m.response_item_id)) continue;
    seen.add(m.response_item_id);
    if (m.mark !== "rework") continue;
    const why = `Marked for rework on ${rfp_name}${m.note ? `: ${m.note.trim().replace(/\.$/, "")}` : ""}`;
    for (const id of sources) out.set(id, [...(out.get(id) ?? []), { at: m.marked_at, why }]);
  }
  return out;
}

/** The date a recheck made at `at` sets: the cadence from then; none for an entry on Never (D-576). */
export function nextRecheckAfter(at: string, domains: string[], own?: string | null): string | null {
  return own === NEVER ? null : addMonths(at, cadenceMonths(domains, own));
}

/**
 * The cycles an entry's picker offers after its policy choice ("Every year, by policy"). A cycle that
 * says the same as the policy is left out, so the list has no two lines that read alike; the entry's
 * own cycle always stays, so its current value can be seen and kept.
 */
export function entryCycleOptions(domains: string[], current?: string | null): EntryCycleChoice[] {
  const policyMonths = cadenceMonths(domains);
  return ENTRY_CYCLE_CHOICES.filter((c) => c === current || c === NEVER || ENTRY_CADENCE_MONTHS[c] !== policyMonths);
}
