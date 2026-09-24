"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { applyZohoImport, planZohoImport, readZohoExport, type ZohoPlan } from "@/lib/rfp/zoho-import";

/** What the preview shows: the plan without each record's full row. */
export type ZohoPreview = Omit<ZohoPlan, "rows"> & {
  rows: Array<Omit<ZohoPlan["rows"][number], "record"> & { record?: undefined }>;
};

const MAX_BYTES = 10 * 1024 * 1024;

async function read(formData: FormData) {
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) throw new Error("Pick the .xlsx export from Zoho's RFP module.");
  if (file.size > MAX_BYTES) throw new Error("That file is over 10 MB; a Zoho RFP export is far smaller.");
  if (!/\.xlsx$/i.test(file.name)) throw new Error("That isn't an .xlsx file. Export the RFP module from Zoho as Excel.");
  return readZohoExport(Buffer.from(await file.arrayBuffer()));
}

/** Step one. Reads the file and says what importing it would do; writes nothing. */
export async function previewZohoImport(formData: FormData): Promise<{ ok: true; preview: ZohoPreview } | { ok: false; message: string }> {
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
export async function runZohoImport(formData: FormData): Promise<{ ok: boolean; message: string }> {
  try {
    const { rows, headers } = await read(formData);
    const r = applyZohoImport(getDb(), rows, DEMO_ACTOR_ID, headers);
    for (const path of ["/rfps", "/insights", "/today", "/settings/zoho"]) revalidatePath(path);
    const parts = [
      r.created && `${r.created} added`,
      r.updated && `${r.updated} updated`,
      r.unchanged && `${r.unchanged} unchanged`,
      r.skipped && `${r.skipped} skipped`,
      r.people_added && `${r.people_added} ${r.people_added === 1 ? "person" : "people"} added to People`,
    ].filter(Boolean);
    return { ok: true, message: `Imported from Zoho: ${parts.join(", ") || "nothing to change"}.` };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}
