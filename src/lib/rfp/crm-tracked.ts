import { eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { zoho_rfp_records } from "@/lib/domain/schema";

/**
 * D-135: the app says "CRM"; the stored table keeps its first name, `zoho_rfp_records`.
 *
 * RFPs that came from a CRM import and have no work in the app yet: no package, no questions.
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

/** The CRM record an RFP was imported from, for the header's quiet CRM line. */
export function crmLine(db: Db, rfp_id: string) {
  return (
    db
      .select({ crm_number: zoho_rfp_records.zoho_number, status: zoho_rfp_records.status, disposition: zoho_rfp_records.disposition })
      .from(zoho_rfp_records)
      .where(eq(zoho_rfp_records.rfp_id, rfp_id))
      .get() ?? null
  );
}
