import { sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { openActs } from "@/lib/today/acts";

/** Rail counts (docs/ui/pages/shell.md). Plain counts; Today reuses the Today queue's own rule. */
export interface RailCounts {
  today: number;
  rfps: number;
  intake: number;
  review: number;
  inbox: number;
}

const CLOSED = ["no_pursue_closed", "won_closed", "lost_closed", "cancelled_closed", "withdrawn_closed"];

export function railCounts(db: Db, actorId: string, now: Date = new Date()): RailCounts {
  const one = (q: ReturnType<typeof sql>) => Number(db.get<{ n: number }>(q)?.n ?? 0);
  const closed = sql.join(CLOSED.map((s) => sql`${s}`), sql`, `);
  return {
    today: openActs(db, actorId, now).filter((a) => a.group !== "waiting").length,
    rfps: one(sql`select count(*) as n from rfp_opportunities where lifecycle_state not in (${closed})`),
    intake: one(sql`select count(*) as n from intake_events where state = 'received'`),
    review: one(sql`select count(*) as n from content_items where trust_status = 'review_needed'`),
    // Change proposals don't exist until the review center lands (WO-UI-31).
    inbox: 0,
  };
}
