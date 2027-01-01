import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { log } from "@/lib/log/logger";
import { workflow_events } from "@/lib/domain/schema";
import { applyZohoImport, planZohoImport, type CrmImportPlan, type CrmImportResult } from "@/lib/rfp/zoho-import";
import { CRM_SYNC_ACTOR, type CrmAdapter } from "./adapter";
import { applyCrmWriteBack, crmUsers, crmWriteStarted, planCrmWriteBack, writeSummary } from "./write-back";
import { crmOwnedWrites, crmWriteSwitchedOff } from "./write-switch";
import { processWide } from "@/lib/shell/process-wide";

/**
 * D-136 phase 1: the CRM feeds the app. A sync reads every RFP record from the CRM and runs
 * them through the import's own plan and apply (D-082, D-087), so it follows the Excel import's
 * rules exactly: the app's work wins, and the CRM never moves an RFP the team works on (D-497).
 *
 * A person runs the first sync from Settings › CRM, after seeing its preview, because it changes
 * live data. From then on the site syncs every five minutes on its own and writes only when the
 * CRM changed something. CRM_SYNC=off stops the timer; the Sync now button still works.
 *
 * D-139: once a person has written to the CRM from Settings, each run then writes back what the
 * app changed (write-back.ts). CRM_WRITE=off stops that part.
 */

export { CRM_SYNC_ACTOR };
export const SYNC_EVERY_MS = 5 * 60_000;

export interface CrmSyncRun {
  at: string;
  ok: boolean;
  /** What happened, in a sentence. */
  message: string;
}

/** The last run and whether one is going, once per server process (D-436): the timer and Settings › CRM run in different bundles. */
const crm = processWide("crm-sync", (): { lastRun: CrmSyncRun | null; running: boolean; lastFuture: number | null } => ({ lastRun: null, running: false, lastFuture: null }));

export function lastCrmSync(): CrmSyncRun | null {
  return crm.lastRun;
}

/** Whether a person has run a sync from the CRM. Until then the timer does nothing. */
export function crmSyncStarted(db: Db): boolean {
  return Boolean(
    db
      .select({ n: sql<number>`1` })
      .from(workflow_events)
      .where(and(eq(workflow_events.event_type, "zoho.rfps_imported"), sql`json_extract(${workflow_events.metadata}, '$.source') = 'crm'`))
      .limit(1)
      .get(),
  );
}

/** Read-only: what a sync would do now. */
export async function previewCrmSync(db: Db, adapter: CrmAdapter): Promise<CrmImportPlan> {
  const { rows, headers } = await adapter.readRfps();
  return planZohoImport(db, rows, headers);
}

/** A person's sync, from the Sync button. Reads again, so it writes what the CRM holds now. */
export async function runCrmSync(db: Db, adapter: CrmAdapter, actor_id: string): Promise<CrmImportResult> {
  const { rows, headers } = await adapter.readRfps();
  const result = applyZohoImport(db, rows, actor_id, headers, { source: "crm" });
  crm.lastRun = { at: new Date().toISOString(), ok: true, message: summary(result) };
  return result;
}

/**
 * The timer's sync. Does nothing until a person has run the first one. Writes only when the
 * plan has something to add or update, so a quiet CRM leaves no trace in Activity.
 */
export async function autoCrmSync(db: Db, adapter: CrmAdapter, opts: { write?: boolean } = {}): Promise<CrmSyncRun | null> {
  if (crm.running || !adapter.configured() || !crmSyncStarted(db)) return null;
  crm.running = true;
  const at = new Date().toISOString();
  try {
    const { rows, headers } = await adapter.readRfps();
    const plan = planZohoImport(db, rows, headers);
    noteFuture(plan);
    // D-148: a first "same RFP?" question is written too, so Today can ask it.
    // D-296: so is the note that a deleted record is now marked future.
    if (plan.counts.new + plan.counts.update + plan.suggestions + plan.future_holds === 0) {
      crm.lastRun = { at, ok: true, message: `No changes in the CRM (${rows.length} records read).` };
    } else {
      const result = applyZohoImport(db, rows, CRM_SYNC_ACTOR, headers, { actor_type: "integration", source: "crm" });
      crm.lastRun = { at, ok: true, message: summary(result) };
    }
    // D-139. The rows just read are what the CRM holds now; the app writes only what differs.
    // A super admin's off switch on Settings › CRM stops it too.
    if ((opts.write ?? process.env.CRM_WRITE !== "off") && !crmWriteSwitchedOff(db) && crmWriteStarted(db)) {
      // D-249: the CRM's users name the Proposal Lead and RFP Analyst; read only while those are written.
      const users = crmOwnedWrites(db).on ? await crmUsers(adapter) : [];
      const writePlan = planCrmWriteBack(db, rows, { users });
      if (writePlan.counts.fields > 0) {
        const wrote = await applyCrmWriteBack(db, adapter, writePlan, CRM_SYNC_ACTOR, "integration");
        crm.lastRun = { at, ok: wrote.failed.length === 0, message: `${crm.lastRun.message} ${writeSummary(wrote)}` };
      }
    }
  } catch (err) {
    crm.lastRun = { at, ok: false, message: err instanceof Error ? err.message : String(err) };
  } finally {
    crm.running = false;
  }
  return crm.lastRun;
}

/** Logs the records left out as future RFPs (D-266) when their count changes, not every five minutes. */
function noteFuture(plan: CrmImportPlan) {
  const n = plan.rows.filter((r) => r.future).length;
  if (n !== crm.lastFuture) log.info("crm", "records marked future left out", { count: n });
  crm.lastFuture = n;
}

export function summary(r: CrmImportResult): string {
  const parts = [
    r.created && `${r.created} added`,
    r.updated && `${r.updated} updated`,
    r.unchanged && `${r.unchanged} unchanged`,
    r.skipped && `${r.skipped} skipped`,
    r.people_added && `${r.people_added} ${r.people_added === 1 ? "person" : "people"} added to People`,
  ].filter(Boolean);
  return `Synced from the CRM: ${parts.join(", ") || "nothing to change"}.`;
}

/** Test seam: forget the last run. */
export function resetCrmSyncState() {
  crm.lastRun = null;
  crm.running = false;
  crm.lastFuture = null;
}
