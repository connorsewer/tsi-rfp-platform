import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { requirements } from "@/lib/domain/schema";
import { destinations, leavesWord, toConfirm, type Destination } from "@/lib/extract/destinations";
import { REMOVED_STATUS } from "@/lib/extract/outline";

/**
 * D-250. Export by place: which questions go out where, so Submit › Export can list a file per place
 * (our Word response, the buyer's spreadsheet, filled in place or after Word, the buyer's form, the
 * buyer's portal). D-419: the separate files are listed from separate-files.ts.
 */
export interface ExportPlaces {
  /** Questions the Word documents leave out: a person sent them somewhere else. */
  leftOut: number;
  /** Questions worked in Word, then filled into the buyer's spreadsheet. */
  viaWord: string[];
  /** Questions whose answers go in the buyer's portal, suggested or set. */
  portal: string[];
  /** Questions whose answers go on the buyer's own form. */
  forms: number;
  /** Suggestions that send an answer somewhere other than Word, nobody having confirmed them. */
  toConfirm: number;
}

export function exportPlaces(db: Db, rfp_id: string, map: Map<string, Destination> = destinations(db, rfp_id)): ExportPlaces {
  const questions = db
    .select({ id: requirements.requirement_id, kind: requirements.kind, status: requirements.status })
    .from(requirements)
    .where(eq(requirements.rfp_id, rfp_id))
    .all()
    .filter((r) => r.kind === "question" && r.status !== REMOVED_STATUS);
  const of = (v: Destination["value"]) => questions.filter((q) => map.get(q.id)?.value === v).map((q) => q.id);
  return {
    leftOut: questions.filter((q) => leavesWord(map.get(q.id))).length,
    viaWord: of("spreadsheet_via_word"),
    portal: of("portal"),
    forms: of("buyer_form").length,
    toConfirm: toConfirm(map),
  };
}
