import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { complianceMatrix } from "@/lib/export/compliance-matrix";
import { placementState } from "@/lib/export/compliance-suggest";
import { finalQaStatus } from "@/lib/export/final-qa";
import { latestAuthorization, latestOutcome, latestReceipt, packageChecksum, sendRowsOpen, submissionChecklist } from "@/lib/export/submission";
import { stageCard } from "@/lib/ingest/stage-checks";
import { peopleNames } from "@/lib/people/roster";
import { rfpsWithFinal } from "@/lib/library/final-pairs";
import { addedProposalsFor } from "@/lib/library/proposal-upload";
import { skippedBids } from "@/lib/library/sent-bids";
import { lineSentences, withLineNote } from "@/lib/rfp/open-work-cards";
import { rfpOpenWork } from "@/lib/rfp/open-work-lines";
import { copyOutSinceBack } from "@/lib/export/copy-out";
import { withdrawnReceipts } from "@/lib/export/receipts";
import { takeBackPreview } from "@/lib/export/receipt-undo";

/** The next act around submission, in order; null once the outcome is on the record. */
export type SubmissionNext = "start_final_qa" | "sign_off_final_qa" | "clear_blocking" | "authorize" | "record_receipt" | "add_final" | "record_outcome";

/**
 * What Submit › Checklist shows: the page renders it, and Ask reads it
 * through the submission's view. Null when the RFP doesn't exist.
 */
export function submissionPage(db: Db, rfp_id: string) {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return null;
  const roster = peopleNames(db);
  const checklist = submissionChecklist(db, rfp_id);
  const matrix = complianceMatrix(db, rfp_id);
  const placements = placementState(db, rfp_id);
  const qa = finalQaStatus(db, rfp_id);
  // D-151: each stage's portal checks sit where its act is; the Submit ones under Readiness.
  // D-481 step 3 (Design MUST 4): the card and the open rows lead with open work's own sentence.
  const { lines } = rfpOpenWork(db, rfp_id);
  const lineWords = lineSentences(lines);
  const card = stageCard(db, rfp_id, "submit");
  const submitCard = card && withLineNote(card, lines);
  const unmet = sendRowsOpen(db, rfp_id, checklist);
  const authorization = latestAuthorization(db, rfp_id);
  const receipt = latestReceipt(db, rfp_id);
  const outcome = latestOutcome(db, rfp_id);
  const { checksum, files, names, contents } = packageChecksum(db, rfp_id);
  // Zoom-out step 5: the final the team submitted is in once added, and out again when Undo took the add back.
  const finalIn = rfpsWithFinal(db, [rfp_id]).has(rfp_id);
  const finalSkipped = skippedBids(db).has(rfp_id);
  const added = finalIn ? addedProposalsFor(db, rfp_id) : [];
  // A check with nothing to check yet reads "Not yet" and stays out of the count.
  const counted = checklist.filter((i) => !i.vacuous && !i.advisory);
  const met = counted.filter((i) => i.ok).length;
  const next: SubmissionNext | null =
    qa.state === "ready"
      ? "start_final_qa"
      : qa.state === "in_qa"
        ? "sign_off_final_qa"
        : !authorization && unmet.length > 0
          ? "clear_blocking"
          : !authorization
            ? "authorize"
            : !receipt
              ? "record_receipt"
              : !finalIn && !finalSkipped
                ? "add_final"
                : !outcome
                  ? "record_outcome"
                  : null;
  // D-566: a working copy out in Word or Excel since the last one came back; the Receipt notes it.
  const copyOut = copyOutSinceBack(db, rfp_id);
  // D-572: what Take back says it would do, and the last receipt taken back when none is on record.
  const takeBack = receipt ? takeBackPreview(db, receipt.submission_receipt_id) : null;
  const takenBack = receipt ? null : (withdrawnReceipts(db, rfp_id)[0] ?? null);
  return { rfp, roster, checklist, lineWords, matrix, placements, qa, submitCard, unmet, authorization, receipt, outcome, checksum, files, names, contents, counted, met, next, added, finalIn, finalSkipped, copyOut, takeBack, takenBack };
}

export type SubmissionPage = NonNullable<ReturnType<typeof submissionPage>>;
