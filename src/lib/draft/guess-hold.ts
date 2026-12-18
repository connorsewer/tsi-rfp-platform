import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { proposed_changes } from "@/lib/domain/schema";

/**
 * D-506. Questions a drafting run leaves alone because of a best guess: one waits for a person to keep
 * or remove it, or a person removed one. A guess the system set aside because its answer moved on
 * (`GUESS_SET_ASIDE_BY`) does not hold the question. One rule for "needs a draft", so Draft all, first
 * drafts and the counts agree.
 */
/** Who a guess set aside by the system names as its decider: `writeBestGuess`, when the answer moved on since the guess. */
export const GUESS_SET_ASIDE_BY = "draft.writeBestGuess";
/** Who first drafts wrote a best guess as, before D-595 sent every gap to the drafter. Redraft untouched answers reads it. */
export const FIRST_DRAFTS_GUESS_BY = "signet.first_drafts";

export function heldByGuess(db: Db, rfp_id: string): Set<string> {
  return new Set(
    db
      .select({ id: proposed_changes.target_id, decision: proposed_changes.decision, by: proposed_changes.decided_by })
      .from(proposed_changes)
      .where(and(eq(proposed_changes.rfp_id, rfp_id), eq(proposed_changes.source, "best_guess"), eq(proposed_changes.target_type, "response_item")))
      .all()
      .filter((g) => g.decision === "pending" || (g.decision === "rejected" && !!g.by && g.by !== GUESS_SET_ASIDE_BY))
      .map((g) => g.id),
  );
}

/** How many best guesses wait for a person to keep or remove them, for the counts Ask reads. */
export function guessesWaiting(db: Db, rfp_id: string): number {
  return db
    .select({ id: proposed_changes.proposed_change_id })
    .from(proposed_changes)
    .where(and(eq(proposed_changes.rfp_id, rfp_id), eq(proposed_changes.source, "best_guess"), eq(proposed_changes.target_type, "response_item"), eq(proposed_changes.decision, "pending")))
    .all().length;
}
