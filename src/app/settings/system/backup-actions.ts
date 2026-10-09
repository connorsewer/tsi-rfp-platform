"use server";

import { log } from "@/lib/log/logger";
import { revalidatePath } from "next/cache";
import { backupNow, checkBackup } from "@/lib/backup/backup";
import { getDb } from "@/lib/domain/db";
import { recordBackgroundRun } from "@/lib/shell/background-health";
import { superAdmin } from "@/lib/shell/me";

/** The backup's own errors are already plain and carry no key; anything else is a network failure. */
function plain(error: unknown): string {
  log.error("backup", "settings action failed", { err: error });
  const message = error instanceof Error ? error.message : "";
  return /^(The backup|The bucket|The database copy|No backup|A backup)/.test(message) ? message : "The backup bucket couldn’t be reached. Check its variables on the web service in Railway.";
}

const size = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** D-165. The nightly backup, now. */
export async function backupNowAction(): Promise<{ ok: boolean; message: string }> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  const db = getDb();
  try {
    const r = await backupNow(db);
    recordBackgroundRun(db, "backup", true);
    revalidatePath("/settings/system");
    return { ok: true, message: `Backed up (${size(r.bytes)}). The bucket holds ${r.kept}.` };
  } catch (error) {
    recordBackgroundRun(db, "backup", false, error);
    revalidatePath("/settings/system");
    return { ok: false, message: plain(error) };
  }
}

/** D-165. Downloads the newest backup and opens it to the side; the site is left alone. */
export async function checkBackupAction(): Promise<{ ok: boolean; message: string }> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  try {
    const c = await checkBackup(getDb());
    revalidatePath("/settings/system");
    return c.ok
      ? { ok: true, message: `The backup opens: ${c.rfps.toLocaleString()} RFPs, ${c.entries.toLocaleString()} library entries and ${c.files.toLocaleString()} files.` }
      : { ok: false, message: c.problem ?? "The backup didn’t open cleanly." };
  } catch (error) {
    return { ok: false, message: plain(error) };
  }
}
