import type { Db } from "@/lib/domain/db";
import type { content_items } from "@/lib/domain/schema";
import { isRetired } from "@/lib/domain/trust-sets";
import { beforeApprove, type BeforeApprove } from "./before-approve";
import { openVerdict, type ExpertVerdict } from "./expert-verdicts";

/**
 * What the entry's trust decision sheet draws above its choices (the form's `lead`): the checks on the entry's current words
 * (audit A-02) and an expert's verdict through a review link that no decision has followed yet, as the decision it suggests
 * (D-071). The entry's page and Ask's always-human card for the same decision (WO-ask step 3, 2b) both read it here, so the
 * two can't drift.
 */
export interface TrustLead {
  checks: BeforeApprove | null;
  /** The sheet fills the form with it on "Use it"; the card shows only its choice and who said it, as a mark, never picked. */
  suggested: (ExpertVerdict["suggestion"] & { from: string }) | null;
}

/** The verdict an entry's page shows as waiting on a decision: the newest one no decision has followed, on an entry in use. */
export function entryVerdict(item: Pick<typeof content_items.$inferSelect, "trust_status">, verdicts: ExpertVerdict[]): ExpertVerdict | null {
  return isRetired(item.trust_status) ? null : openVerdict(verdicts);
}

export function trustLead(db: Db, content_item_id: string, verdict: ExpertVerdict | null): TrustLead {
  return { checks: beforeApprove(db, content_item_id), suggested: verdict ? { ...verdict.suggestion, from: verdict.reviewer } : null };
}
