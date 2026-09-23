import { and, inArray, ne } from "drizzle-orm";
import { policy } from "@/config/policy";
import type { Db } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import { coverFor } from "@/lib/people/directory";

/**
 * D-023. The library keeps itself current: every approved answer comes round for a recheck on
 * its subject area's cadence (policy.library.review_cadence_months). The date is the item's
 * own `next_review_due_at` when it has one, else its last review plus the cadence. A
 * recheck is an ordinary trust decision by a person, which restamps the date. Documents with
 * a valid-through date renew through D-021 instead, so they are left out here.
 */

/** Statuses a writer can cite: these are the ones whose freshness matters. */
const IN_USE = ["approved_trusted", "approved_with_conditions", "reference_only"] as const;

const DAY = 86_400_000;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/** The shortest cadence among the item's subject areas, else the default. */
export function cadenceMonths(domains: string[]): number {
  const table = policy.library.review_cadence_months.value;
  const own = domains.map((d) => table[d]).filter((n): n is number => typeof n === "number");
  return own.length ? Math.min(...own) : table.default;
}

export function addMonths(iso: string, months: number): string {
  const d = new Date(iso);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString();
}

/** When the item is next due: its own date, else its last review plus the cadence, else never. */
export function recheckDue(item: { next_review_due_at: string | null; last_reviewed_at: string | null; domain_tags: string[] }): string | null {
  if (item.next_review_due_at) return item.next_review_due_at;
  if (item.last_reviewed_at) return addMonths(item.last_reviewed_at, cadenceMonths(item.domain_tags));
  return null;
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
}

/**
 * Approved answers whose recheck falls due within the window or has passed, oldest first,
 * each with the person who should recheck it.
 */
export function rechecksDue(db: Db, now: Date = new Date()): RecheckItem[] {
  const horizon = isoDay(new Date(now.getTime() + policy.library.review_due_window_days.value * DAY));
  const today = isoDay(now);
  const rows = db
    .select({
      content_item_id: content_items.content_item_id,
      title: content_items.title,
      owner_id: content_items.owner_id,
      domain_tags: content_items.domain_tags,
      next_review_due_at: content_items.next_review_due_at,
      last_reviewed_at: content_items.last_reviewed_at,
    })
    .from(content_items)
    .where(and(inArray(content_items.trust_status, [...IN_USE]), ne(content_items.content_type, "attachment")))
    .all();
  const covers = new Map<string, ReturnType<typeof coverFor>>();
  const cover = (domain: string) => {
    if (!covers.has(domain)) covers.set(domain, coverFor(db, domain, { now }));
    return covers.get(domain)!;
  };
  const out: RecheckItem[] = [];
  for (const r of rows) {
    const due = recheckDue(r);
    if (!due || due.slice(0, 10) > horizon) continue;
    const ask = r.owner_id ? null : r.domain_tags.map((d) => cover(d).ask).find(Boolean) ?? null;
    out.push({
      content_item_id: r.content_item_id,
      title: r.title,
      due,
      overdue: due.slice(0, 10) < today,
      owner_id: r.owner_id ?? ask?.person_id ?? null,
      owner_name: ask?.name ?? null,
      cadence_months: cadenceMonths(r.domain_tags),
    });
  }
  return out.sort((a, b) => a.due.localeCompare(b.due) || a.title.localeCompare(b.title));
}

/** The date a recheck made at `at` sets: the cadence from then. */
export function nextRecheckAfter(at: string, domains: string[]): string {
  return addMonths(at, cadenceMonths(domains));
}
