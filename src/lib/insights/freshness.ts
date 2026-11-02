import type { Db } from "@/lib/domain/db";
import { lastCrmSync, crmSyncStarted } from "@/lib/crm/sync";
import { taskHealth } from "@/lib/shell/background-health";

/**
 * When the CRM last synced well, or null while nobody has started the sync. This process's last run
 * when it has one; after a restart, the background record, which a healthy timer rewrites about every
 * ten minutes, so it can read up to ten minutes old.
 */
export function crmSyncedAt(db: Db): string | null {
  if (!crmSyncStarted(db)) return null;
  const run = lastCrmSync();
  if (run?.ok) return run.at;
  return taskHealth(db, "crm_sync")?.last_ok_at ?? null;
}
