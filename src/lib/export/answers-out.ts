import type { Db } from "@/lib/domain/db";
import { latestResponses, type ResponseItem } from "@/lib/domain/latest-version";

/**
 * D-565. The answer each question sends out in every file made for the buyer (the Word document, the filled
 * spreadsheet, the branded proposal) and on the submission record: its latest version, whenever that version has
 * words, approved or not. Approval is a record shown beside the answer, never a filter (D-545). A question whose
 * latest version has no words sends nothing, so a buyer's cell is never written blank. Keyed by requirement_id.
 */
export function answersOut(db: Db, rfp_id: string): Map<string, ResponseItem> {
  const out = latestResponses(db, rfp_id);
  for (const [id, row] of out) if (!hasWords(row)) out.delete(id);
  return out;
}

/** A version a writer or the drafter put words in. An untouched placeholder has none. */
export const hasWords = (row: Pick<ResponseItem, "status" | "response_text">): boolean => row.status !== "not_started" && !!row.response_text.trim();
