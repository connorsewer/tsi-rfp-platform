"use server";

import { revalidatePath } from "next/cache";
import { plainError } from "@/lib/ai-gateway/plain-error";
import { getDb } from "@/lib/domain/db";
import { acting, operator, writer } from "@/lib/shell/me";
import { crmWriteSwitch, setCrmOwnedWrites, setCrmWriteOff } from "@/lib/crm/write-switch";
import { applyZohoImport, planZohoImport, readZohoExport, type CrmImportPlan } from "@/lib/rfp/zoho-import";
import { crm } from "@/lib/crm/zoho";
import { previewCrmSync as planSync } from "@/lib/crm/sync";
import { serverAction } from "@/lib/actions/server";
import { applyCrmWriteBack, crmUsers, planCrmWriteBack, writeSummary, type CrmWritePlan } from "@/lib/crm/write-back";

export type CrmImportPreview = Omit<CrmImportPlan, "rows"> & {
  rows: Array<Omit<CrmImportPlan["rows"][number], "record"> & { record?: undefined }>;
};

const MAX_BYTES = 10 * 1024 * 1024;

async function read(formData: FormData) {
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) throw new Error("Choose the .xlsx export of the CRM's RFP module.");
  if (file.size > MAX_BYTES) throw new Error("That file is over 10 MB; a CRM RFP export is far smaller.");
  if (!/\.xlsx$/i.test(file.name)) throw new Error("That is not an .xlsx file. Export the RFP module from the CRM as Excel.");
  return readZohoExport(Buffer.from(await file.arrayBuffer()));
}

/** Step one. The CRM is Zoho today, so the file is an export of its RFP module (D-135). Reads the file and says what importing it would do; writes nothing. */
export async function previewCrmImport(formData: FormData): Promise<{ ok: true; preview: CrmImportPreview } | { ok: false; message: string }> {
  const gate = await writer();
  if (!gate.ok) return { ok: false, message: gate.message };
  try {
    const { rows, headers } = await read(formData);
    const plan = planZohoImport(getDb(), rows, headers);
    return { ok: true, preview: forClient(plan) };
  } catch (error) {
    return { ok: false, message: plainError(error, "The CRM") };
  }
}

/** Step two, only from the preview's Import button. Re-reads the same file and writes it in one go. */
export async function runCrmImport(formData: FormData): Promise<{ ok: boolean; message: string }> {
  try {
    const { rows, headers } = await read(formData);
    const r = applyZohoImport(getDb(), rows, (await acting()), headers);
    for (const path of ["/rfps", "/insights", "/today", "/settings/crm"]) revalidatePath(path);
    const parts = [
      r.created && `${r.created} added`,
      r.updated && `${r.updated} updated`,
      r.unchanged && `${r.unchanged} unchanged`,
      r.skipped && `${r.skipped} skipped`,
      r.people_added && `${r.people_added} ${r.people_added === 1 ? "person" : "people"} added to People`,
    ].filter(Boolean);
    return { ok: true, message: `Imported from the CRM: ${parts.join(", ") || "nothing to change"}.` };
  } catch (error) {
    return { ok: false, message: plainError(error, "The CRM") };
  }
}

/** The full rows stay on the server; the preview needs only what each row will do. */
function forClient(plan: CrmImportPlan): CrmImportPreview {
  return { ...plan, rows: plan.rows.map((r) => ({ ...r, record: undefined })) };
}

/** D-136. Signs in to the CRM and says who the connection acts as. Reads no records. */
export async function checkCrmConnection(): Promise<{ ok: boolean; message: string }> {
  const gate = await writer();
  if (!gate.ok) return gate;
  try {
    const c = await crm().check();
    return { ok: true, message: `Connected to ${c.org}${c.user ? ` as ${c.user}` : ""}.` };
  } catch (error) {
    return { ok: false, message: plainError(error, "The CRM") };
  }
}

/** D-136. Reads every RFP record from the CRM and says what syncing would do; writes nothing. */
export async function previewCrmSync(): Promise<{ ok: true; preview: CrmImportPreview } | { ok: false; message: string }> {
  const gate = await writer();
  if (!gate.ok) return gate;
  try {
    return { ok: true, preview: forClient(await planSync(getDb(), crm())) };
  } catch (error) {
    return { ok: false, message: plainError(error, "The CRM") };
  }
}

/** D-136. Only from the preview's Sync button. Reads the CRM again and writes it in one go. Defined once in `lib/crm/crm-actions.ts`. */
export const runCrmSync = serverAction("crm_sync", () => ({}));

/** D-346. From a sync preview row skipped because its RFP was deleted here. Defined once in `lib/crm/crm-actions.ts`. */
export const releaseCrmRecord = serverAction("crm_record_release", (crm_record_id: string) => ({ crm_record_id }));

/** D-139. What writing back would do: reads the CRM now and compares. Writes nothing. */
export async function previewCrmWrite(): Promise<{ ok: true; plan: CrmWritePlan } | { ok: false; message: string }> {
  const gate = await writer();
  if (!gate.ok) return gate;
  try {
    const [{ rows }, users] = await Promise.all([crm().readRfps(), crmUsers(crm())]);
    return { ok: true, plan: planCrmWriteBack(getDb(), rows, { users }) };
  } catch (error) {
    return { ok: false, message: plainError(error, "The CRM") };
  }
}

/**
 * D-139. Only from the preview's Write button. Reads the CRM again, so it writes against what the CRM holds now.
 * Starting write-back is a super admin's call, and nothing is written while it is switched off.
 * The operator's, once OPERATOR_EMAILS names one.
 */
export async function runCrmWrite(): Promise<{ ok: boolean; message: string; admin?: true }> {
  const gate = await operator();
  if (!gate.ok) return gate;
  try {
    const db = getDb();
    const off = crmWriteSwitch(db);
    if (off.env_off || off.off) return { ok: false, message: "Writing to the CRM is off. Turn it on first." };
    const [{ rows }, users] = await Promise.all([crm().readRfps(), crmUsers(crm())]);
    const r = await applyCrmWriteBack(db, crm(), planCrmWriteBack(db, rows, { users }), gate.me.actorId);
    revalidatePath("/settings/crm");
    return { ok: r.failed.length === 0, message: writeSummary(r) };
  } catch (error) {
    return { ok: false, message: plainError(error, "The CRM") };
  }
}

/** A super admin (the operator) turns CRM write-back off, or back on, in the app. Reading the CRM goes on either way. */
export async function setCrmWriteAction(off: boolean): Promise<{ ok: boolean; message: string; admin?: true }> {
  const gate = await operator();
  if (!gate.ok) return gate;
  const r = setCrmWriteOff(getDb(), { off, actor_id: gate.me.actorId });
  if (r.ok) revalidatePath("/settings/crm");
  return r;
}

/** D-249. A super admin (the operator) turns writing Signet's own fields (lead, analyst, complexity, first draft date, pass reason) on or off. */
export async function setCrmOwnedWritesAction(on: boolean): Promise<{ ok: boolean; message: string; admin?: true }> {
  const gate = await operator();
  if (!gate.ok) return gate;
  const r = setCrmOwnedWrites(getDb(), { on, actor_id: gate.me.actorId });
  if (r.ok) revalidatePath("/settings/crm");
  return r;
}
