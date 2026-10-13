import { desc, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { bid_decisions } from "@/lib/domain/schema";

/**
 * Audit A5-02. A recorded pursue settles the gates as Triage work: any still undecided stop being a
 * Today act, a next action or an open-gate priority, and wait on the Submit checklist as conditions
 * to confirm. Nothing stored changes; this reads the latest bid decision.
 */
const PURSUE = ["pursue", "conditional_pursue"];

export function pursued(db: Db, rfp_id: string): boolean {
  const latest = db.select({ decision: bid_decisions.decision }).from(bid_decisions).where(eq(bid_decisions.rfp_id, rfp_id)).orderBy(desc(bid_decisions.decided_at), sql`rowid desc`).get();
  return !!latest && PURSUE.includes(latest.decision);
}

/** SQL for "this gate's RFP isn't pursued yet", over `requirement_gates` aliased as `g`. */
export const gateRfpNotPursued = sql`coalesce((select d.decision from bid_decisions d where d.rfp_id = g.rfp_id order by d.decided_at desc, d.rowid desc limit 1), '') not in ('pursue', 'conditional_pursue')`;
