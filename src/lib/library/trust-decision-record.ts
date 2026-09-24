import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import { promoteContentItem } from "@/lib/domain/trust";
import { beforeApprove } from "./before-approve";
import { APPROVALS, APPROVE_OVER_FLAGS, CONDITIONS_PREFIX, TRUST_CHOICE_SPEC, isTrustChoice, type TrustStatus } from "./trust-decision";

export interface TrustDecisionInput {
  content_item_id: string;
  choice: string;
  actor_id: string;
  note?: string | null;
  conditions?: string | null;
}

export type TrustDecisionResult =
  | { ok: true; message: string; ledger_id: string; to: TrustStatus }
  | { ok: false; message: string };

/**
 * Checks the form, then records the act through `promoteContentItem` (ledger row, status,
 * event in one transaction). Refusals write nothing and say what's missing.
 */
export function recordTrustDecisionCore(db: Db, input: TrustDecisionInput): TrustDecisionResult {
  const actor = input.actor_id?.trim() ?? "";
  if (!actor) return { ok: false, message: "A named person records trust decisions. No actor was given." };
  if (!isTrustChoice(input.choice)) return { ok: false, message: "Pick a decision." };
  const spec = TRUST_CHOICE_SPEC[input.choice];
  const note = input.note?.trim() ?? "";
  const conditions = input.conditions?.trim() ?? "";
  if (spec.needs === "note" && !note) return { ok: false, message: `${spec.label} needs a note. ${spec.hint}` };
  if (spec.needs === "conditions" && !conditions) return { ok: false, message: "Approve with conditions needs the conditions." };

  const exists = db.select({ id: content_items.content_item_id }).from(content_items).where(eq(content_items.content_item_id, input.content_item_id)).get();
  if (!exists) return { ok: false, message: "No library item with this id." };
  // Audit A-02: approving over a blocked claim or a contradicted figure is allowed, with a reason.
  if (APPROVALS.has(input.choice) && !note && beforeApprove(db, input.content_item_id)?.blocking) {
    return { ok: false, message: APPROVE_OVER_FLAGS };
  }

  const parts = [note, spec.needs === "conditions" ? `${CONDITIONS_PREFIX}${conditions}` : ""].filter(Boolean);
  try {
    const ledger = promoteContentItem(db, {
      content_item_id: input.content_item_id,
      to: spec.to,
      actor_id: actor,
      note: parts.length ? parts.join("\n") : undefined,
    });
    return { ok: true, message: spec.past, ledger_id: ledger.ledger_id, to: spec.to };
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }
}

