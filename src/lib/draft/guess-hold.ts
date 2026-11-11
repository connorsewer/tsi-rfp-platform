import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { proposed_changes } from "@/lib/domain/schema";

/**
 * D-506. Questions a drafting run leaves alone because of a best guess: one waits for a person to keep
 * or remove it, or a person removed one. A guess the system set aside because its answer moved on
 * (decided by `draft.*`) does not hold the question. One rule for "needs a draft", so Draft all, first
 * drafts and the counts agree.
 */
export function heldByGuess(db: Db, rfp_id: string): Set<string> {
  return new Set(
    db
      .select({ id: proposed_changes.target_id, decision: proposed_changes.decision, by: proposed_changes.decided_by })
      .from(proposed_changes)
      .where(and(eq(proposed_changes.rfp_id, rfp_id), eq(proposed_changes.source, "best_guess"), eq(proposed_changes.target_type, "response_item")))
      .all()
      .filter((g) => g.decision === "pending" || (g.decision === "rejected" && !!g.by && !g.by.startsWith("draft.")))
      .map((g) => g.id),
  );
}
