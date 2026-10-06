import { monthDayTime } from "@/lib/format/date";
import { desc, eq, isNotNull, sql } from "drizzle-orm";
import { SettingsNav } from "@/components/shell/settings-nav";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { SettingsGroup } from "@/components/tsi/settings-group";
import { getDb } from "@/lib/domain/db";
import { rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { CrmImportForm } from "./crm-import-form";
import { CrmSyncForm } from "./crm-sync-form";
import { CrmWriteForm, CrmWriteSwitch } from "./crm-write-form";
import { crmWriteSwitch } from "@/lib/crm/write-switch";
import { signInOn } from "@/lib/shell/actor";
import { me } from "@/lib/shell/me";
import { crm } from "@/lib/crm/zoho";
import { crmSyncStarted, lastCrmSync } from "@/lib/crm/sync";
import { crmWriteStarted } from "@/lib/crm/write-back";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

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
 * Brings the CRM's RFP records in as RFP history and live pipeline (D-135). The CRM is Zoho today.
 * D-136: with the connection's keys set, the page reads the CRM directly, and after the first
 * sync the site reads it every five minutes. The Excel import stays for when it isn't connected.
 * D-139: after a person's first write from the preview, each sync also writes back the fields the
 * app owns.
 */
export default async function CrmSettingsPage() {
  await showViewerTimes();
  const db = getDb();
  const linked = db.select({ n: sql<number>`count(*)` }).from(rfp_opportunities).where(isNotNull(rfp_opportunities.zoho_rfp_record_id)).get()?.n ?? 0;
  const last = db.select().from(workflow_events).where(eq(workflow_events.event_type, "zoho.rfps_imported")).orderBy(desc(workflow_events.sequence)).limit(1).get();

  const connected = crm().configured();
  const started = connected && crmSyncStarted(db);
  const writing = started && crmWriteStarted(db);
  const auto = lastCrmSync();
  // Audit A5-23: write-back has an off switch here, a super admin's; the page says plainly whether it is on.
  const sw = crmWriteSwitch(db);
  const off = sw.env_off || sw.off;
  const admin = !signInOn() || (await me()).role === "super_admin";
  const writeState = sw.env_off ? "Writing to the CRM is off on this server" : !writing ? "Writing to the CRM hasn't started" : sw.off ? "Writing to the CRM is off" : "Writing to the CRM is on";
  const run = last?.metadata as { created?: number; updated?: number; unchanged?: number; skipped?: number; people_added?: number; rows?: number } | null | undefined;

  return (
    <PageFrame width="split">
      <PageHeader
        title="Settings"
        nav={<SettingsNav />}
        meta={`${linked > 0 ? `${linked.toLocaleString()} RFPs linked to the CRM${last ? ` · last import ${monthDayTime(last.event_at)}` : ""}` : "No CRM records yet"} · ${writeState}`}
      />
      <div>
        {connected && (
          <SettingsGroup
            id="sync"
            title="Sync with the CRM"
            description={
              started
                ? "The site reads the CRM every five minutes and brings in what changed, by the same rules as the import."
                : "Read the CRM's RFP records and see what syncing would do. After the first sync the site reads the CRM every five minutes."
            }
          >
            <div className="grid max-w-2xl gap-3">
              <CrmSyncForm started={started} />
              {auto && (
                <p className={auto.ok ? "text-meta text-pretty text-muted-foreground" : "text-meta text-pretty text-gov-contradicts"}>
                  Last automatic sync {monthDayTime(auto.at)}: {auto.message}
                </p>
              )}
            </div>
          </SettingsGroup>
        )}
        {started && (
          <SettingsGroup
            id="write"
            title="Write to the CRM"
            description={
              sw.env_off
                ? "Off on this server: the Railway variable CRM_WRITE=off stops every write, whatever this page says. The sync still reads the CRM."
                : writing && sw.off
                  ? "Off. The sync still reads the CRM every five minutes but writes nothing until a super admin turns writing back on."
                  : writing
                    ? "On. Each sync also writes what the app owns: the stage, the outcome a person recorded, the submission date and the bid's dates. A field changed in the CRM since the app wrote it is held."
                    : "The app can write what it owns to the CRM: the stage, the outcome a person recorded, the submission date and the bid's dates. See it field by field first; a super admin's first write starts it, and after that each sync keeps them in step."
            }
          >
            <div className="grid max-w-2xl gap-3">
              {writing && admin && !sw.env_off && <CrmWriteSwitch off={sw.off} />}
              <CrmWriteForm started={writing} canWrite={admin} off={off} />
            </div>
          </SettingsGroup>
        )}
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
