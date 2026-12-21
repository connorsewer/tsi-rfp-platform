import { instantMs } from "@/lib/time/zone";
import { sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { rfpShortName } from "@/lib/rfp/short-name";
import { rfp_opportunities } from "@/lib/domain/schema";
import { isLive, span } from "@/lib/rfp/lifecycle";
import { toRecord } from "@/lib/rfp/zoho-import";
import { formatDeadline } from "@/lib/rfp/dates";
import { notPractice } from "@/lib/tour/practice-scope";
import { DAY_MS } from "@/lib/time/day";

/**
 * D-088. What the app shows that other records say is out of date. Every check is a plain
 * comparison of rows that already exist: no model call, nothing written. A person decides
 * what to do from the link. The RFP an item names is live; sent and closed RFPs don't count.
 */
export interface FreshnessItem {
  id: string;
  rfp_id: string;
  rfp_name: string;
  kind: "deadline_disagrees" | "summary_before_files";
  text: string;
  href: string;
}

export function freshnessChecks(db: Db): FreshnessItem[] {
  const rfps = new Map(
    db
      .select()
      .from(rfp_opportunities)
      // D-132: practice RFPs stay out.
      .where(notPractice(rfp_opportunities.rfp_id))
      .all()
      .filter((r) => isLive(r.lifecycle_state))
      .map((r) => [r.rfp_id, r] as const),
  );
  const items: FreshnessItem[] = [];

  // The deadline here and in the CRM's record for the same bid are more than a day apart.
  const crm = db.all<{ rfp_id: string; zoho_record_id: string; zoho_number: string | null; row: string }>(
    sql`select rfp_id, zoho_record_id, zoho_number, row from zoho_rfp_records`,
  );
  for (const z of crm) {
    const rfp = rfps.get(z.rfp_id);
    if (!rfp?.submission_deadline) continue;
    const cells = (typeof z.row === "string" ? JSON.parse(z.row) : z.row) as Record<string, string>;
    const theirs = toRecord({ cells, line: 0 })?.submission_deadline;
    if (!theirs) continue;
    if (Math.abs(instantMs(theirs, rfp.submission_timezone) - instantMs(rfp.submission_deadline, rfp.submission_timezone)) <= DAY_MS) continue;
    items.push({
      id: `deadline:${rfp.rfp_id}`,
      rfp_id: rfp.rfp_id,
      rfp_name: rfpShortName(rfp),
      kind: "deadline_disagrees",
      text: `The deadline here is ${formatDeadline(rfp.submission_deadline, null)}; the CRM${z.zoho_number ? ` (${z.zoho_number})` : ""} has ${formatDeadline(theirs, null)}.`,
      href: `/rfps/${rfp.rfp_id}/extraction`,
    });
  }

  // The pursue decision's summary was written before files that came in later.
  const late = db.all<{ rfp_id: string; files: number }>(sql`
    select d.rfp_id, count(p.package_item_id) as files
    from (select rfp_id, max(generated_at) as at from triage_decision_packages group by rfp_id) d
    join package_items p on p.rfp_id = d.rfp_id and p.downloaded_or_captured_at > d.at and p.removed_at is null
    group by d.rfp_id`);
  for (const l of late) {
    const rfp = rfps.get(l.rfp_id);
    if (!rfp || !span("decision_package_ready", "work_started_decision_pending").includes(rfp.lifecycle_state)) continue;
    items.push({
      id: `summary:${rfp.rfp_id}`,
      rfp_id: rfp.rfp_id,
      rfp_name: rfpShortName(rfp),
      kind: "summary_before_files",
      text: `The decision summary was written before ${l.files === 1 ? "a file was" : `${l.files} files were`} added. It does not read ${l.files === 1 ? "it" : "them"}.`,
      href: `/rfps/${rfp.rfp_id}/decision`,
    });
  }
  return items;
}
