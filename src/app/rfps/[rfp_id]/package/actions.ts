"use server";

import { revalidatePath } from "next/cache";
import { label } from "@/components/rfp/labels";
import { gateway } from "@/lib/ai-gateway/index";
import { getDb } from "@/lib/domain/db";
import { AddFilesError, addFilesToRfp } from "@/lib/ingest/add-files";
import { checkAddendum, type AddendumDate } from "@/lib/ingest/addendum-impact";
import { correctPackageItem } from "@/lib/ingest/corrections";
import { attestPackage } from "@/lib/ingest/portal-checklist";
import { parseChecklistForm } from "@/lib/ingest/portal-checklist-form";
import { acting } from "@/lib/shell/me";
import { continueChain, startStep } from "@/lib/chain/steps";

export interface PackageActionResult {
  ok: boolean;
  message: string;
}

function refresh(rfp_id: string): void {
  revalidatePath(`/rfps/${rfp_id}/package`);
  revalidatePath(`/rfps/${rfp_id}/extraction`);
  revalidatePath(`/rfps/${rfp_id}/timeline`);
}

/**
 * The only path to a `portal_checklists` row. `attestPackage` owns the
 * completeness state and the lifecycle move; nothing here writes either.
 */
export async function attest(rfp_id: string, formData: FormData): Promise<PackageActionResult> {
  formData.set("attested_by", await acting());
  const { input, attested_by, error } = parseChecklistForm(formData);
  if (error) return { ok: false, message: error };

  try {
    const result = await attestPackage(getDb(), rfp_id, input, attested_by, { correlation_id: `attest-${rfp_id}-${Date.now()}` });
    const extracting = result.lifecycle_advanced && continueChain(getDb(), gateway, rfp_id, "attested");
    refresh(rfp_id);
    return {
      ok: true,
      message: `Package completeness is now ${label(result.state).toLowerCase()}.${
        result.lifecycle_advanced ? (extracting ? " The RFP moved to package ready, and extraction has started." : " The RFP moved to package ready. Extraction can start.") : ""
      }`,
    };
  } catch (err) {
    return { ok: false, message: `The attestation was not recorded: ${(err as Error).message}` };
  }
}

/**
 * AE-2: a person corrects the inventory's type, version or Required on one file. The
 * inventory leaves a corrected field alone when it runs again.
 */
export async function correctFile(rfp_id: string, formData: FormData): Promise<PackageActionResult> {
  const result = correctPackageItem(getDb(), {
    rfp_id,
    package_item_id: String(formData.get("package_item_id") ?? ""),
    actor_id: await acting(),
    document_type: String(formData.get("document_type") ?? ""),
    version_status: String(formData.get("version_status") ?? ""),
    required_for_response: formData.get("required_for_response") === "yes",
  });
  if (result.ok) {
    refresh(rfp_id);
    revalidatePath(`/rfps/${rfp_id}/requirements`);
  }
  return result;
}

/** AI-TASK-002 over the files already stored, as a background job (D-067). */
export async function inventory(rfp_id: string): Promise<PackageActionResult> {
  const r = startStep(getDb(), gateway, rfp_id, "inventory");
  refresh(rfp_id);
  return { ok: r.ok, message: r.message };
}

export interface AddFilesActionResult {
  ok: boolean;
  message: string;
  /** The inventory restarted on its own so the new files get typed. */
  inventory_started?: boolean;
  added?: Array<{
    name: string;
    /** When the earlier file of the same name arrived; null for a new name. */
    replaces: string | null;
    identical: boolean;
    text: "read" | "no_text" | "not_readable" | "failed";
    /** Why the text couldn't be read, in the reader's words ("This PDF unpacks to more than…"). */
    reason?: string;
  }>;
  /** Who attested the package before these files arrived, and when. */
  attested?: { by: string; at: string } | null;
}

/**
 * An addendum or reissued form that arrives after the RFP exists. Stores the files, reads
 * their text locally, and leaves the inventory for the person to run: no model call here.
 */
export async function addFiles(rfp_id: string, formData: FormData): Promise<AddFilesActionResult> {
  const files: Array<{ original_filename: string; buffer: Buffer }> = [];
  for (const entry of formData.getAll("files")) {
    if (typeof entry === "string" || entry.size === 0) continue;
    files.push({ original_filename: entry.name, buffer: Buffer.from(await entry.arrayBuffer()) });
  }
  try {
    const result = await addFilesToRfp(getDb(), rfp_id, {
      files,
      note: String(formData.get("note") ?? ""),
      added_by: (await acting()),
    });
    const typing = continueChain(getDb(), gateway, rfp_id, "files_added");
    refresh(rfp_id);
    const replaced = result.added.filter((a) => a.supersedes).length;
    const n = result.added.length;
    return {
      ok: true,
      inventory_started: !!typing,
      message: `Added ${n} ${n === 1 ? "file" : "files"}${replaced ? `, ${replaced} replacing an earlier copy` : ""}.${typing ? ` The inventory is running again so ${n === 1 ? "it's" : "they're"} typed.` : ` Run inventory again so ${n === 1 ? "it's" : "they're"} typed.`}`,
      added: result.added.map((a) => ({
        name: a.original_filename,
        replaces: a.supersedes?.captured_at ?? null,
        identical: a.supersedes?.identical_bytes ?? false,
        text: a.text.status,
        ...(a.text.status === "failed" ? { reason: a.text.message } : {}),
      })),
      attested: result.attested_before ? { by: result.attested_before.attested_by, at: result.attested_before.attested_at } : null,
    };
  } catch (err) {
    if (err instanceof AddFilesError) return { ok: false, message: err.message };
    return { ok: false, message: `The files were not added: ${(err as Error).message}` };
  }
}

/**
 * D-032. A person has read an addendum against the questions. The dates they tick move, the
 * answers they tick go back for another look, and the file stops asking to be checked.
 */
export async function checkAddendumAction(rfp_id: string, package_item_id: string, formData: FormData): Promise<PackageActionResult> {
  const result = checkAddendum(getDb(), {
    rfp_id,
    package_item_id,
    actor_id: (await acting()),
    apply_dates: formData.getAll("date").map(String) as AddendumDate["field"][],
    send_back: formData.getAll("send_back").map(String),
    add: formData.getAll("add").map(String),
    reopen: formData.getAll("reopen").map(String),
  });
  if (result.ok) {
    refresh(rfp_id);
    revalidatePath(`/rfps/${rfp_id}/drafting`);
    revalidatePath(`/rfps/${rfp_id}/submission/matrix`);
    revalidatePath(`/rfps/${rfp_id}`, "layout");
    revalidatePath("/today");
  }
  return result;
}
