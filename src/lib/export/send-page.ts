import type { Db } from "@/lib/domain/db";
import { latestAuthorization, latestReceipt, packageFiles } from "@/lib/export/submission";
import { eq } from "drizzle-orm";
import { rfp_opportunities } from "@/lib/domain/schema";
import { linesStopping, rfpOpenWork } from "@/lib/rfp/open-work-lines";
import { receiptIsNext } from "@/lib/rfp/past-deadline";

/** One thing that stops the send: what is wrong, in one line, and where a person fixes it. */
export interface SendStop {
  key: string;
  problem: string;
  place: { href: string; words: string } | null;
}

/**
 * S5a (D-481 steps 3, 4): the head of the Send page. What stops the send, from open work's lines (the words and
 * places the Overview, Today and the drawer use); whether the send is authorized and its receipt on record.
 * Signet never sends: these only point to the acts.
 */
export function sendPage(db: Db, rfp_id: string, now: Date = new Date()) {
  const { lines } = rfpOpenWork(db, rfp_id, { now });
  const stops: SendStop[] = linesStopping(lines, "send").map((l) => ({ key: l.key, problem: l.words, place: l.place }));
  // Ready to send: nothing stops it (D-481 step 5: worked out here, never on a page).
  const rfp = db.select({ lifecycle_state: rfp_opportunities.lifecycle_state, submission_deadline: rfp_opportunities.submission_deadline, submission_timezone: rfp_opportunities.submission_timezone }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  return {
    stops,
    ready: stops.length === 0,
    exported: packageFiles(db, rfp_id).length > 0,
    authorized: !!latestAuthorization(db, rfp_id),
    received: !!latestReceipt(db, rfp_id),
    // D-650 (X-59): past the due day, or marked sent, the bid's next step is its receipt, as Today and the header say.
    receiptNext: !!rfp && receiptIsNext(rfp, now),
  };
}

/**
 * D-636 (E-48): Export's one ink button is the next step: the download until a file is exported, then Authorize, then It went out; none once
 * the receipt is on record. D-650 (X-59): once the receipt is the bid's next step (past the due day, or marked sent), It went out leads at once.
 */
export type ExportPrimary = "download" | "authorize" | "went_out" | null;
export function exportPrimary(send: { exported: boolean; authorized: boolean; received: boolean; receiptNext?: boolean } | null): ExportPrimary {
  if (!send || send.received) return null;
  if (send.authorized || send.receiptNext) return "went_out";
  return send.exported ? "authorize" : "download";
}
