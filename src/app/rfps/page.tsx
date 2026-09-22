import Link from "next/link";
import { Button } from "@/components/ui/button";
import { EmptyState, PageHeader, Panel } from "@/components/rfp/page-header";
import { RfpTable, type RfpRow } from "@/components/rfp/rfp-table";
import { getDb } from "@/lib/domain/db";
import { people, rfp_opportunities } from "@/lib/domain/schema";
import { prioritize } from "@/lib/shell/prioritize";

export const metadata = { title: "RFPs · TSI RFX platform" };
export const dynamic = "force-dynamic";

export default async function RfpsPage() {
  const db = getDb();
  const [all, roster] = await Promise.all([
    db.select().from(rfp_opportunities).all(),
    db.select().from(people).all(),
  ]);
  const names = new Map(roster.map((p) => [p.person_id, p.name] as const));
  const rows: RfpRow[] = prioritize(all).map((r) => ({
    ...r,
    owner_name: r.opportunity_owner_id ? names.get(r.opportunity_owner_id) ?? r.opportunity_owner_id : null,
    lead_name: r.rfp_lead_id ? names.get(r.rfp_lead_id) ?? r.rfp_lead_id : null,
  }));

  return (
    <>
      <PageHeader title="RFPs" lede="Every RFP record, open and closed, in the same order as the command center." />
      <Panel className="overflow-x-auto" scrollLabel="RFPs table">
        {rows.length === 0 ? (
          <EmptyState
            title="No RFPs yet"
            body="No RFPs loaded. Load the demo data from Settings."
            action={
              <Button render={<Link href="/settings#demo-data" />}>Go to settings</Button>
            }
          />
        ) : (
          <RfpTable rows={rows} />
        )}
      </Panel>
    </>
  );
}
