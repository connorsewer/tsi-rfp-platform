import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { people, rfp_opportunities } from "@/lib/domain/schema";
import { latestOutcome, latestReceipt, mismatchResolution } from "@/lib/export/submission";
import { awardRead, pendingNotes } from "@/lib/outcomes/notes-reader";
import { debriefAnswers, listDebriefs } from "@/lib/outcomes/outcomes";

/**
 * What Submit › Debrief shows (WO-ask step 0b item 6): the page renders it, and Ask reads it
 * through the debrief's view. Null when the RFP doesn't exist. What the last pasted notes
 * proposed is read only for someone who can record it.
 */
export function debriefPage(db: Db, rfp_id: string, canEdit: boolean) {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return null;
  const roster = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
  const outcome = latestOutcome(db, rfp_id);
  // Audit A5-13: the outcome is recorded only here, so the CRM's disposition and the mismatch fix sit here too.
  const resolution = outcome?.reconciliation_status === "mismatch" ? mismatchResolution(db, outcome.outcome_record_id) : undefined;
  const all = listDebriefs(db, rfp_id);
  // D-194 3c: the read each recorded award was filled from, for its "From" line.
  const awardReads = new Map(all.flatMap((d) => {
    const r = awardRead(db, d.award_source_event_id);
    return r ? [[d.debrief_id, r] as const] : [];
  }));
  const debrief = all[0];
  const answers = debriefAnswers(db, rfp_id);
  const marked = answers.filter((a) => a.mark).length;
  const receipt = latestReceipt(db, rfp_id);
  // D-118: what the last pasted notice or notes proposed, for the forms nobody has recorded since.
  const notes = canEdit ? pendingNotes(db, rfp_id) : null;
  const leftToFill = !outcome || !debrief || answers.some((a) => !a.mark);
  // Audit RF-40: before an outcome the rest of the debrief has nothing to hold.
  const outcomeOnly = !outcome && !debrief && marked === 0;
  return { rfp, roster, outcome, resolution, all, awardReads, debrief, answers, marked, receipt, notes, leftToFill, outcomeOnly };
}

export type DebriefPage = NonNullable<ReturnType<typeof debriefPage>>;
