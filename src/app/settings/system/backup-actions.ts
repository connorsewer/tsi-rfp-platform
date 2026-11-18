"use server";

import { log } from "@/lib/log/logger";
import { revalidatePath } from "next/cache";
import { backupNow, backupProblem, checkBackup, type BackupBy } from "@/lib/backup/backup";
import { getDb } from "@/lib/domain/db";
import { backgroundRunFailed, backgroundRunWorked } from "@/lib/shell/background-health";
import { operator } from "@/lib/shell/me";

function plain(error: unknown): string {
  log.error("backup", "settings action failed", { err: error });
  return backupProblem(error);
}

const size = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** D-165. The nightly backup, now. */
export async function backupNowAction(): Promise<{ ok: boolean; message: string }> {
  const gate = await operator();
  if (!gate.ok) return gate;
  const db = getDb();
  const by: BackupBy = { actor_type: "user", actor_id: gate.me.actorId };
  try {
    const r = await backupNow(db, by);
    backgroundRunWorked(db, "backup");
    revalidatePath("/settings/system");
    return { ok: true, message: `Backed up (${size(r.bytes)}). The bucket holds ${r.kept}.` };
  } catch (error) {
    backgroundRunFailed(db, "backup", error);
    revalidatePath("/settings/system");
    return { ok: false, message: plain(error) };
  }
}

/** D-165. Downloads the newest backup and opens it to the side; the site is left alone. */
export async function checkBackupAction(): Promise<{ ok: boolean; message: string }> {
  const gate = await operator();
  if (!gate.ok) return gate;
  try {
    const c = await checkBackup(getDb(), { by: { actor_type: "user", actor_id: gate.me.actorId } });
    revalidatePath("/settings/system");
    return c.ok
      ? { ok: true, message: `The backup opens: ${c.rfps.toLocaleString()} RFPs, ${c.entries.toLocaleString()} library entries and ${c.files.toLocaleString()} files.` }
      : { ok: false, message: c.problem ?? "The backup did not open cleanly." };
  } catch (error) {
    return { ok: false, message: plain(error) };
  }
}
