import { desc, eq, isNotNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { crmSyncStarted, lastCrmSync } from "./sync";
import { crmWriteStarted } from "./write-back";
import { crmOwnedWrites, crmWriteSwitch } from "./write-switch";
import { crm } from "./zoho";

/** The counts an import records (`zoho.rfps_imported`), as Last import shows them. */
export type CrmImportRun = { created?: number; updated?: number; unchanged?: number; skipped?: number; people_added?: number; rows?: number };

/**
 * Settings › CRM (D-135, D-136, D-139): how many RFPs the CRM links, the last import, whether the
 * connection is set up, the sync and write-back started, the last automatic sync, and the write
 * switch. Reads only; the connection's keys stay on the server.
 */
export function crmPage(db: Db) {
  const linked = db.select({ n: sql<number>`count(*)` }).from(rfp_opportunities).where(isNotNull(rfp_opportunities.zoho_rfp_record_id)).get()?.n ?? 0;
  const last = db.select().from(workflow_events).where(eq(workflow_events.event_type, "zoho.rfps_imported")).orderBy(desc(workflow_events.sequence)).limit(1).get();

  const connected = crm().configured();
  const started = connected && crmSyncStarted(db);
  const writing = started && crmWriteStarted(db);
  const auto = lastCrmSync();
  const sw = crmWriteSwitch(db);
  const off = sw.env_off || sw.off;
  const run = last?.metadata as CrmImportRun | null | undefined;
  // D-249. Signet's own fields have their own switch, off until a super admin turns it on.
  const owned = crmOwnedWrites(db).on;
  return { linked, last, connected, started, writing, auto, sw, off, run, owned };
}
