import { monthDayTime } from "@/lib/format/date";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { SettingsGroup } from "@/components/tsi/settings-group";
import { getDb } from "@/lib/domain/db";
import { CrmImportForm } from "./crm-import-form";
import { CrmSyncForm } from "./crm-sync-form";
import { CrmOwnedWritesSwitch, CrmWriteForm, CrmWriteSwitch } from "./crm-write-form";
import { crmPage } from "@/lib/crm/crm-page";
import { signInOn } from "@/lib/shell/actor";
import { shownMe, operatorWhoCan, seesOperatorEdits } from "@/lib/shell/me";
import { operatorEmails } from "@/lib/shell/operator";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { seesWriterEdits } from "@/lib/shell/who-can";
import { WhoCan } from "@/components/shell/who-can";
import { FormError } from "@/components/tsi/form-error";

export const metadata = { title: "CRM · Settings · Signet" };
export const dynamic = "force-dynamic";

const WHAT_IT_DOES = [
  ["Live RFPs", "Signet sets their stage from the CRM"],
  ["Closed RFPs", "Signet records won or lost"],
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
  const { linked, last, connected, started, writing, auto, sw, off, run, owned } = crmPage(getDb());
  // Write-back has an off switch here, a super admin's; the page says plainly whether it is on.
  // Once OPERATOR_EMAILS names the operator, write-back is theirs.
  const admin = operatorEmails() === null ? !signInOn() || (await shownMe()).role === "super_admin" : await seesOperatorEdits();
  const whoWrites = operatorWhoCan();
  // A viewer reads what an import does; running one is a writer's.
  const canImport = await seesWriterEdits();
  const writeState = sw.env_off ? "Writing to the CRM is off on this server" : !writing ? "Writing to the CRM has not started" : sw.off ? "Writing to the CRM is off" : "Writing to the CRM is on";

  return (
    <PageFrame width="reading">
      <PageHeader
        title="CRM"
        meta={`${linked > 0 ? `${linked.toLocaleString()} ${linked === 1 ? "RFP" : "RFPs"} linked to the CRM${last ? ` · last import ${monthDayTime(last.event_at)}` : ""}` : "No CRM records yet"} · ${writeState}`}
      />
      <div className="flex flex-col gap-card-gap">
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
              {canImport ? <CrmSyncForm started={started} /> : <WhoCan action="app/settings/crm/actions.ts runCrmSync" act="sync with the CRM" />}
              {auto && (
                auto.ok ? (
                  <p className="text-meta text-pretty text-muted-foreground">
                    Last automatic sync {monthDayTime(auto.at)}: {auto.message}
                  </p>
                ) : (
                  <FormError quiet className="text-meta">
                    Last automatic sync {monthDayTime(auto.at)}: {auto.message}
                  </FormError>
                )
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
                  ? `Off. The sync still reads the CRM every five minutes but writes nothing until ${whoWrites} turns writing back on.`
                  : writing
                    ? "On. Each sync also writes what the app owns: the stage, the outcome a person recorded, the submission date and the bid's dates. If someone changed a field in the CRM after the app wrote it, the app does not overwrite it. A person decides."
                    : `The app can write what it owns to the CRM: the stage, the outcome a person recorded, the submission date and the bid's dates. See it field by field first; the first write starts it (${whoWrites} makes it), and after that each sync updates the CRM so it matches the app.`
            }
          >
            <div className="grid max-w-2xl gap-3">
              {writing && admin && !sw.env_off && <CrmWriteSwitch off={sw.off} />}
              {/* D-249. Signet's own fields have their own switch, off until a super admin has seen them in the preview. */}
              <p className="text-table text-pretty text-muted-foreground">
                {owned
                  ? "Signet's own fields are written too: Proposal Lead, RFP Analyst, Complexity (from the support tier), First Draft Ready Date and Reason for Pass. If the CRM already has a different value, the app does not overwrite it. A person decides."
                  : "Signet's own fields are not written yet: Proposal Lead, RFP Analyst, Complexity (from the support tier), First Draft Ready Date and Reason for Pass. The preview lists them as waiting."}
              </p>
              {admin && !sw.env_off && <CrmOwnedWritesSwitch on={owned} />}
              {/* A new preview after the switch moves: the old one listed the fields by the other setting. */}
              <CrmWriteForm key={String(owned)} started={writing} canWrite={admin} off={off} whoCan={whoWrites} />
            </div>
          </SettingsGroup>
        )}
        <SettingsGroup id="import" title="Import from the CRM" description="Export the RFP module from the CRM as Excel and choose it here. You see what it would do before anything is written.">
          {/* The form, then what it does, in the group's one content column like every other group. */}
          <div className="grid gap-5">
            {canImport ? <CrmImportForm /> : <WhoCan action="app/settings/crm/actions.ts runCrmImport" act="import from the CRM" />}
            <dl className="grid content-start text-table grid-cols-[auto_minmax(0,1fr)]">
              {WHAT_IT_DOES.map(([what, happens]) => (
                <div key={what} className="contents">
                  <dt className="border-b border-divider py-1.5 pr-4 text-muted-foreground">{what}</dt>
                  <dd className="border-b border-divider py-1.5 text-pretty">{happens}</dd>
                </div>
              ))}
            </dl>
          </div>
        </SettingsGroup>
        {last && run && (
          <SettingsGroup id="last-import" title="Last import" description={monthDayTime(last.event_at)}>
            <dl className="grid grid-cols-[1fr_auto] text-table">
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
                    <dt className="border-b border-divider py-1.5 pr-6 text-muted-foreground">{k}</dt>
                    <dd className="border-b border-divider py-1.5 text-right tabular-nums">{(n ?? 0).toLocaleString()}</dd>
                  </div>
                ))}
            </dl>
          </SettingsGroup>
        )}
      </div>
    </PageFrame>
  );
}
