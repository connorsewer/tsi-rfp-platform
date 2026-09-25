import { monthDayTime } from "@/lib/format/date";
import { desc, eq, isNotNull, sql } from "drizzle-orm";
import { SettingsNav } from "@/components/shell/settings-nav";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { SettingsGroup } from "@/components/tsi/settings-group";
import { getDb } from "@/lib/domain/db";
import { rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { CrmImportForm } from "./crm-import-form";

export const metadata = { title: "CRM · Settings · TSI RFX" };
export const dynamic = "force-dynamic";

/** Audit SH-25: what an import does, beside the act that runs it. */
const WHAT_IT_DOES = [
  ["Live bids", "Land at their stage"],
  ["Closed bids", "Bring their outcome"],
  ["A newer export", "Updates the same records"],
  ["Work in the app", "Is never overwritten"],
] as const;

/**
 * Brings the CRM's RFP records in as RFP history and live pipeline (D-135). The CRM is Zoho today,
 * read from an export of its RFP module; the CRM itself is never called.
 */
export default function CrmSettingsPage() {
  const db = getDb();
  const linked = db.select({ n: sql<number>`count(*)` }).from(rfp_opportunities).where(isNotNull(rfp_opportunities.zoho_rfp_record_id)).get()?.n ?? 0;
  const last = db.select().from(workflow_events).where(eq(workflow_events.event_type, "zoho.rfps_imported")).orderBy(desc(workflow_events.sequence)).limit(1).get();

  const run = last?.metadata as { created?: number; updated?: number; unchanged?: number; skipped?: number; people_added?: number; rows?: number } | null | undefined;

  return (
    <PageFrame width="split">
      <PageHeader
        title="Settings"
        nav={<SettingsNav />}
        meta={linked > 0 ? `${linked.toLocaleString()} RFPs linked to the CRM${last ? ` · last import ${monthDayTime(last.event_at)}` : ""}` : "No CRM records yet"}
      />
      <div>
        <SettingsGroup id="import" title="Import from the CRM" description="Export the RFP module from the CRM as Excel and choose it here. You see what it would do before anything is written.">
          {/* Audit U3-39: the form, then what it does, in the group's one content column like every other group. */}
          <div className="grid max-w-2xl gap-5">
            <CrmImportForm />
            <dl className="grid content-start gap-x-4 text-table grid-cols-[auto_minmax(0,1fr)]">
              {WHAT_IT_DOES.map(([what, happens]) => (
                <div key={what} className="contents">
                  <dt className="border-b border-border py-1.5 text-muted-foreground">{what}</dt>
                  <dd className="border-b border-border py-1.5 text-pretty">{happens}</dd>
                </div>
              ))}
            </dl>
          </div>
        </SettingsGroup>
        {last && run && (
          <SettingsGroup id="last-import" title="Last import" description={monthDayTime(last.event_at)}>
            <dl className="grid max-w-md grid-cols-[1fr_auto] gap-x-6 text-table">
              {(
                [
                  ["Added", run.created],
                  ["Updated", run.updated],
                  ["Unchanged", run.unchanged],
                  ["Skipped", run.skipped],
                  ["People added", run.people_added],
                ] as const
              )
                .filter(([, n]) => typeof n === "number")
                .map(([k, n]) => (
                  <div key={k} className="contents">
                    <dt className="border-b border-border py-1.5 text-muted-foreground">{k}</dt>
                    <dd className="border-b border-border py-1.5 text-right tabular-nums">{(n ?? 0).toLocaleString()}</dd>
                  </div>
                ))}
            </dl>
          </SettingsGroup>
        )}
      </div>
    </PageFrame>
  );
}
