import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { policy } from "@/config/policy";
import type { Db } from "@/lib/domain/db";
import { answer_outcome_marks, content_items, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { coverFor } from "@/lib/people/directory";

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
  /** Why it came round early (D-028), else null for its cadence. */
  why: string | null;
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
      metadata: content_items.metadata,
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
    const enrichment = (r.metadata as { enrichment?: { out_of_date?: boolean; at?: string } }).enrichment;
    const early =
      flags.get(r.content_item_id)?.find((f) => f.at > reviewed) ??
      (enrichment?.out_of_date && enrichment.at && enrichment.at > reviewed ? { at: enrichment.at, why: "Jev reads it as out of date" } : undefined);
    const due = early?.at ?? recheckDue(r);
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
      why: early?.why ?? null,
    });
  }
  // Flagged answers first: something specific says they may be wrong.
  return out.sort((a, b) => Number(!a.why) - Number(!b.why) || a.due.localeCompare(b.due) || a.title.localeCompare(b.title));
}

/** Library items cited by an answer whose latest outcome mark is rework, newest mark first. */
function earlyRechecks(db: Db): Map<string, Array<{ at: string; why: string }>> {
  const marks = db
    .select({ m: answer_outcome_marks, sources: response_items.source_content_item_ids, rfp_name: rfp_opportunities.rfp_name })
    .from(answer_outcome_marks)
    .innerJoin(response_items, eq(response_items.response_item_id, answer_outcome_marks.response_item_id))
    .innerJoin(rfp_opportunities, eq(rfp_opportunities.rfp_id, answer_outcome_marks.rfp_id))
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

/** The date a recheck made at `at` sets: the cadence from then. */
export function nextRecheckAfter(at: string, domains: string[]): string {
  return addMonths(at, cadenceMonths(domains));
}
