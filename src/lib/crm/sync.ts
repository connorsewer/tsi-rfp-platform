import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { workflow_events } from "@/lib/domain/schema";
import { applyZohoImport, planZohoImport, type CrmImportPlan, type CrmImportResult } from "@/lib/rfp/zoho-import";
import type { CrmAdapter } from "./adapter";

/**
 * D-136 phase 1: the CRM feeds the app. A sync reads every RFP record from the CRM and runs
 * them through the import's own plan and apply (D-082, D-087), so it follows the Excel import's
 * rules exactly: the app's work wins, and a stage only moves forward.
 *
 * A person runs the first sync from Settings › CRM, after seeing its preview, because it changes
 * live data. From then on the site syncs every five minutes on its own and writes only when the
 * CRM changed something. CRM_SYNC=off stops the timer; the Sync now button still works.
 */

export const CRM_SYNC_ACTOR = "crm.sync";
export const SYNC_EVERY_MS = 5 * 60_000;

export interface CrmSyncRun {
  at: string;
  ok: boolean;
  /** What happened, in a sentence. */
  message: string;
}

/** The last run this process made, for Settings › CRM. Gone after a restart, like any timer. */
let lastRun: CrmSyncRun | null = null;
let running = false;

export function lastCrmSync(): CrmSyncRun | null {
  return lastRun;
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
  lastRun = { at: new Date().toISOString(), ok: true, message: summary(result) };
  return result;
}

/**
 * The timer's sync. Does nothing until a person has run the first one. Writes only when the
 * plan has something to add or update, so a quiet CRM leaves no trace in Activity.
 */
export async function autoCrmSync(db: Db, adapter: CrmAdapter): Promise<CrmSyncRun | null> {
  if (running || !adapter.configured() || !crmSyncStarted(db)) return null;
  running = true;
  const at = new Date().toISOString();
  try {
    const { rows, headers } = await adapter.readRfps();
    const plan = planZohoImport(db, rows, headers);
    if (plan.counts.new + plan.counts.update === 0) {
      lastRun = { at, ok: true, message: `No changes in the CRM (${rows.length} records read).` };
    } else {
      const result = applyZohoImport(db, rows, CRM_SYNC_ACTOR, headers, { actor_type: "integration", source: "crm" });
      lastRun = { at, ok: true, message: summary(result) };
    }
  } catch (err) {
    lastRun = { at, ok: false, message: err instanceof Error ? err.message : String(err) };
  } finally {
    running = false;
  }
  return lastRun;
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
  lastRun = null;
  running = false;
}
