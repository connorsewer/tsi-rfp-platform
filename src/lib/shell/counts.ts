import { sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { inboxCount } from "@/lib/library/inbox";
import { openActs, type Act } from "@/lib/today/acts";

/** Rail counts (docs/ui/pages/shell.md). Plain counts; Today reuses the Today queue's own rule. */
export interface RailCounts {
  today: number;
  rfps: number;
  intake: number;
  review: number;
  inbox: number;
}

const CLOSED = ["no_pursue_closed", "won_closed", "lost_closed", "cancelled_closed", "withdrawn_closed"];

/** `acts` is the request's own Today list when the caller already has it (audit T-07). */
export function railCounts(db: Db, actorId: string, now: Date = new Date(), acts?: Act[]): RailCounts {
  const one = (q: ReturnType<typeof sql>) => Number(db.get<{ n: number }>(q)?.n ?? 0);
  const closed = sql.join(CLOSED.map((s) => sql`${s}`), sql`, `);
  return {
    today: (acts ?? openActs(db, actorId, now)).filter((a) => a.group !== "waiting").length,
    rfps: one(sql`select count(*) as n from rfp_opportunities where lifecycle_state not in (${closed})`),
    // Audit 2 SH-08: the same rule as the Intake page's "waiting on a person": no outcome recorded yet.
    intake: one(sql`select count(*) as n from intake_events where review_outcome is null`),
    // D-049: what the review page holds (review-queue.ts): sent back or stale, then usable answers nobody has reviewed.
    review: one(sql`select count(*) as n from content_items where trust_status in ('review_needed', 'stale')
      or (trust_status = 'imported_unreviewed'
        and content_type in ('atomic_answer', 'past_response_example')
        and coalesce(json_extract(metadata, '$.shelf'), 'answers') = 'answers'
        and json_extract(metadata, '$.refine.duplicate_of') is null
        and not exists (select 1 from json_each(coalesce(json_extract(metadata, '$.refine.quality'), '[]')) where value in ('empty', 'pointer_only')))`),
    // D-028: approved and SME answers waiting to be offered to the library.
    inbox: inboxCount(db),
  };
}
