import { sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";

/**
 * RFPs that came from a Zoho import and have no work in the app yet: no package, no questions.
 * They are tracked, not worked here, so they show in the pipeline and Insights but ask
 * nothing of anyone on Today. Adding the package makes one an ordinary RFP again.
 */
export function trackedOnlyRfpIds(db: Db): Set<string> {
  return new Set(
    db
      .all<{ rfp_id: string }>(
        sql`select z.rfp_id from zoho_rfp_records z
            where not exists (select 1 from package_items p where p.rfp_id = z.rfp_id)
              and not exists (select 1 from requirements q where q.rfp_id = z.rfp_id)`,
      )
      .map((r) => r.rfp_id),
  );
}
