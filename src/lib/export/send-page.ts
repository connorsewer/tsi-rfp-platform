import type { Db } from "@/lib/domain/db";
import { latestAuthorization, latestReceipt, packageFiles } from "@/lib/export/submission";
import { eq } from "drizzle-orm";
import { rfp_opportunities } from "@/lib/domain/schema";
import { linesStopping, rfpOpenWork } from "@/lib/rfp/open-work-lines";
import { crmSays } from "@/lib/rfp/crm-says";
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
  return { stops, ready: stops.length === 0, ...sendState(db, rfp_id, now) };
}

function sendState(db: Db, rfp_id: string, now: Date) {
  const rfp = db.select({ lifecycle_state: rfp_opportunities.lifecycle_state, submission_deadline: rfp_opportunities.submission_deadline, submission_timezone: rfp_opportunities.submission_timezone }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  return {
    exported: packageFiles(db, rfp_id).length > 0,
    authorized: !!latestAuthorization(db, rfp_id),
    received: !!latestReceipt(db, rfp_id),
    receiptNext: !!rfp && receiptIsNext(rfp, now),
  };
}

/** D-636 (E-48), D-650 (X-59): Export's one ink button is the next step: the download, then Authorize, then It went out (at once when the receipt is next); none after the receipt. `exportTakes`: that button opens this act (`kind:rfp_id`), so the header's chip is no second link to it (D-657). */
export type ExportPrimary = "download" | "authorize" | "went_out" | null;
export function exportPrimary(send: { exported: boolean; authorized: boolean; received: boolean; receiptNext?: boolean } | null): ExportPrimary {
  if (!send || send.received) return null;
  if (send.authorized || send.receiptNext) return "went_out";
  return send.exported ? "authorize" : "download";
}

const PRIMARY_ACTS: Partial<Record<NonNullable<ExportPrimary>, readonly string[]>> = { authorize: ["authorize_submission"], went_out: ["confirm_sent", "record_receipt"] };

function crmPassed(db: Db, rfp_id: string): boolean {
  const rfps = db.select({ rfp_id: rfp_opportunities.rfp_id, lifecycle_state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).all();
  return crmSays(db, rfps).get(rfp_id)?.word === "passed";
}

export function exportTakes(db: Db, rfp_id: string, act_id: string, now: Date = new Date()): boolean {
  const kind = act_id.split(":")[0];
  if (!Object.values(PRIMARY_ACTS).some((kinds) => kinds.includes(kind))) return false;
  const send = sendState(db, rfp_id, now);
  // Before the deadline, "The CRM says TSI passed" is a confirm_sent too, and "It went out" would answer the opposite.
  if (kind === "confirm_sent" && !send.receiptNext && crmPassed(db, rfp_id)) return false;
  const primary = exportPrimary(send);
  return !!primary && !!PRIMARY_ACTS[primary]?.includes(kind);
}
