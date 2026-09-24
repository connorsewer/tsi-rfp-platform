import { desc, eq, isNotNull, sql } from "drizzle-orm";
import { SettingsNav } from "@/components/shell/settings-nav";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { SettingsGroup } from "@/components/tsi/settings-group";
import { getDb } from "@/lib/domain/db";
import { rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { TSI_ZONE } from "@/lib/time/zone";
import { ZohoImportForm } from "./zoho-import-form";

export const metadata = { title: "Zoho · Settings · TSI RFX" };
export const dynamic = "force-dynamic";

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: TSI_ZONE });

/** Brings the Zoho RFP module in as RFP history and live pipeline. Zoho itself is never called. */
export default function ZohoSettingsPage() {
  const db = getDb();
  const linked = db.select({ n: sql<number>`count(*)` }).from(rfp_opportunities).where(isNotNull(rfp_opportunities.zoho_rfp_record_id)).get()?.n ?? 0;
  const last = db.select().from(workflow_events).where(eq(workflow_events.event_type, "zoho.rfps_imported")).orderBy(desc(workflow_events.sequence)).limit(1).get();

  return (
    <PageFrame width="pane">
      <PageHeader
        title="Zoho"
        nav={<SettingsNav />}
        meta={linked > 0 ? `${linked.toLocaleString()} RFPs linked to Zoho${last ? ` · last import ${when(last.event_at)}` : ""}` : "No Zoho records yet"}
      />
      <div>
        <SettingsGroup
          id="import"
          title="Import from Zoho"
          description="Export the RFP module from Zoho as Excel and choose it here. Live bids land at their stage; closed ones bring their outcome. A newer export updates the same records, and work done in the app is never overwritten."
        >
          <ZohoImportForm />
        </SettingsGroup>
      </div>
    </PageFrame>
  );
}
