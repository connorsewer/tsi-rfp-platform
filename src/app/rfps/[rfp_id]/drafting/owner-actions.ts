"use server";

import { serverAction } from "@/lib/actions/server";

/**
 * Question owners: the Draft page's picker and Plan's bulk assign, Undo and fill. Each act is
 * defined once in `lib/write/owner-actions.ts` (WO-ask step 2, S2e-2); these keep the arguments the
 * pages hand over and turn them into the definition's input.
 */
export interface OwnerActionResult {
  ok: boolean;
  message: string;
  /** The batch, for Undo. */
  batch?: string;
}

/** The owner picker on the selected answer. */
export const assignQuestionOwner = serverAction("owner_assign", (rfp_id: string, requirement_id: string, input: { owner_id: string | null; reason?: string }) => ({ rfp_id, requirement_id, owner_id: input.owner_id, reason: input.reason ?? null }));

/** The bulk act: a whole section, every question without an owner, or every question, to one person. */
export const assignOwnerGroup = serverAction("owner_assign_scope", (rfp_id: string, formData: FormData) => ({ rfp_id, group: String(formData.get("group") ?? ""), owner_id: String(formData.get("owner_id") ?? "").trim(), reason: String(formData.get("reason") ?? "") || null }));

/** Undo for a bulk assign: the questions go back to who had them. */
export const undoOwnerGroup = serverAction("owner_undo_batch", (rfp_id: string, batch: string) => ({ rfp_id, batch }));

/** "Fill from domain owners". Never overwrites an owner a person chose. A background job (D-067). */
export const fillOwnersFromDomains = serverAction("owner_fill_from_areas", (rfp_id: string) => ({ rfp_id }));
