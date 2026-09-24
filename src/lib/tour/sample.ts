import { sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";

/** The RFP the tour walks: an open one with the most drafted answers, else any RFP. */
export function tourSampleRfp(db: Db): string | null {
  return (
    db.get<{ id: string }>(sql`
      select r.rfp_id as id from rfp_opportunities r
      order by (r.lifecycle_state like '%_closed') asc,
        (select count(*) from response_items x join requirements q on q.requirement_id = x.requirement_id where q.rfp_id = r.rfp_id) desc,
        (select count(*) from requirements q where q.rfp_id = r.rfp_id) desc
      limit 1`)?.id ?? null
  );
}
