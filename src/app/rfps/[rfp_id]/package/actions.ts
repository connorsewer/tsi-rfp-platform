"use server";

import { revalidatePath } from "next/cache";
import { label } from "@/components/rfp/labels";
import { gateway } from "@/lib/ai-gateway/index";
import { getDb } from "@/lib/domain/db";
import { runInventory } from "@/lib/ingest/inventory";
import { attestPackage } from "@/lib/ingest/portal-checklist";
import { parseChecklistForm } from "@/lib/ingest/portal-checklist-form";

export interface PackageActionResult {
  ok: boolean;
  message: string;
}

function refresh(rfp_id: string): void {
  revalidatePath(`/rfps/${rfp_id}/package`);
  revalidatePath(`/rfps/${rfp_id}/extraction`);
  revalidatePath(`/rfps/${rfp_id}/timeline`);
  revalidatePath("/work");
}

/**
 * The only path to a `portal_checklists` row. `attestPackage` owns the
 * completeness state and the lifecycle move; nothing here writes either.
 */
export async function attest(rfp_id: string, formData: FormData): Promise<PackageActionResult> {
  const { input, attested_by, error } = parseChecklistForm(formData);
  if (error) return { ok: false, message: error };

  try {
    const result = await attestPackage(getDb(), rfp_id, input, attested_by, { correlation_id: `attest-${rfp_id}-${Date.now()}` });
    refresh(rfp_id);
    return {
      ok: true,
      message: `Package completeness is now ${label(result.state).toLowerCase()}.${
        result.lifecycle_advanced ? " The RFP moved to package ready. Extraction can start." : ""
      }`,
    };
  } catch (err) {
    return { ok: false, message: `The attestation was not recorded: ${(err as Error).message}` };
  }
}

/** AI-TASK-002 over the files already stored. A provider failure is a message, not a crash. */
export async function inventory(rfp_id: string): Promise<PackageActionResult> {
  try {
    const result = await runInventory(gateway, getDb(), rfp_id, `inventory-${rfp_id}-${Date.now()}`);
    refresh(rfp_id);
    return {
      ok: true,
      message: `${result.updated} files classified, ${result.ignored_filenames.length} filenames ignored, ${result.suspected_missing.length} suspected missing.`,
    };
  } catch (err) {
    return { ok: false, message: `The inventory did not run: ${(err as Error).message}` };
  }
}
