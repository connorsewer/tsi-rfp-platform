"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { acting } from "@/lib/shell/me";
import { applyZohoImport, planZohoImport, readZohoExport, type CrmImportPlan } from "@/lib/rfp/zoho-import";

/** What the preview shows: the plan without each record's full row. */
export type CrmImportPreview = Omit<CrmImportPlan, "rows"> & {
  rows: Array<Omit<CrmImportPlan["rows"][number], "record"> & { record?: undefined }>;
};

const MAX_BYTES = 10 * 1024 * 1024;

async function read(formData: FormData) {
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) throw new Error("Pick the .xlsx export of the CRM's RFP module.");
  if (file.size > MAX_BYTES) throw new Error("That file is over 10 MB; a CRM RFP export is far smaller.");
  if (!/\.xlsx$/i.test(file.name)) throw new Error("That isn't an .xlsx file. Export the RFP module from the CRM as Excel.");
  return readZohoExport(Buffer.from(await file.arrayBuffer()));
}

/** Step one. The CRM is Zoho today, so the file is an export of its RFP module (D-135). Reads the file and says what importing it would do; writes nothing. */
export async function previewCrmImport(formData: FormData): Promise<{ ok: true; preview: CrmImportPreview } | { ok: false; message: string }> {
  try {
    const { rows, headers } = await read(formData);
    const plan = planZohoImport(getDb(), rows, headers);
    // The full rows stay on the server; the preview needs only what each row will do.
    return { ok: true, preview: { ...plan, rows: plan.rows.map((r) => ({ ...r, record: undefined })) } };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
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
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}
