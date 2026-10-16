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

/**
 * D-138. What the CRM says about an RFP that the app doesn't keep as fields: the buyer's contact,
 * the pricing model, the linked deal and how it closed, and the review links. Read from the stored
 * CRM row, so every import and sync keeps it current. Links are kept only when they're web links.
 */
const CRM_FACTS: ReadonlyArray<readonly [string, string]> = [
  ["RFP Contact", "Buyer contact"],
  ["Pricing Model", "Pricing model"],
  ["Deal", "Deal"],
  ["Deal Owner", "Deal owner"],
  ["Deal Stage", "Deal stage"],
  ["Deal Closed Reason", "Close reason"],
  ["Deal Pass Reason", "Pass reason"],
  ["Deal Pass Detail", "Pass detail"],
];
const CRM_LINKS: ReadonlyArray<readonly [string, string]> = [
  ["HR - Share URL", "HR review"],
  ["Info Sec - Share URL", "Info Sec review"],
  ["Legal - Share URL", "Legal review"],
  ["Finance - Share URL", "Finance review"],
];

export interface CrmFact {
  label: string;
  value: string;
  href?: string;
}

export function crmFacts(db: Db, rfp_id: string): CrmFact[] {
  const row = db.select({ row: zoho_rfp_records.row }).from(zoho_rfp_records).where(eq(zoho_rfp_records.rfp_id, rfp_id)).get()?.row;
  if (!row) return [];
  const facts: CrmFact[] = CRM_FACTS.flatMap(([col, label]) => (row[col]?.trim() ? [{ label, value: row[col].trim() }] : []));
  for (const [col, label] of CRM_LINKS) {
    const url = row[col]?.trim();
    if (url && /^https?:\/\//i.test(url)) facts.push({ label, value: "Open", href: url });
  }
  return facts;
}

/**
 * The CRM record's deal owner: the salesperson on the bid. The CRM allows several; the first one
 * named is the contact.
 */
export function crmDealOwner(db: Db, rfp_id: string): string | null {
  const row = db.select({ row: zoho_rfp_records.row }).from(zoho_rfp_records).where(eq(zoho_rfp_records.rfp_id, rfp_id)).get()?.row;
  return row?.["Deal Owner"]?.split(",")[0]?.trim() || null;
}

/** D-245. The CRM record's RFP Contact by name, unless it is the CRM's "Generic Contact" placeholder. */
export function crmBuyerContact(db: Db, rfp_id: string): string | null {
  const name = db.select({ row: zoho_rfp_records.row }).from(zoho_rfp_records).where(eq(zoho_rfp_records.rfp_id, rfp_id)).get()?.row?.["RFP Contact"]?.trim();
  return name && !/^generic\b/i.test(name) ? name : null;
}
