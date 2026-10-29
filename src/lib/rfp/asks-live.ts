import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { asksLive } from "./deadline-state";

/** `asksLive` for one RFP by id (D-332); true when the RFP is not found, so nothing is hidden by a bad id. */
export function rfpAsksLive(db: Db, rfp_id: string, now: Date): boolean {
  const rfp = db
    .select({ lifecycle_state: rfp_opportunities.lifecycle_state, submission_deadline: rfp_opportunities.submission_deadline, submission_timezone: rfp_opportunities.submission_timezone })
    .from(rfp_opportunities)
    .where(eq(rfp_opportunities.rfp_id, rfp_id))
    .get();
  return !rfp || asksLive(rfp, now);
}
