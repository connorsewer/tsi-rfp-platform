import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { requirements } from "@/lib/domain/schema";
import { destinations, leavesWord, pointsToForm, toConfirm, type Destination } from "@/lib/extract/destinations";
import { headingPaths, inDocumentOrder, REMOVED_STATUS } from "@/lib/extract/outline";
import { tiedRequirementIds } from "@/lib/exhibits/read";
import { labelFixer } from "@/lib/rfp/source-label";
import { rowNamer } from "@/lib/extract/row-name";

/**
 * D-250. Export by place: which questions go out where, so Submit › Export can list a file per place
 * (our Word response, the buyer's spreadsheet, filled in place or after Word, the buyer's form, the
 * buyer's portal). D-419: the separate files are listed from separate-files.ts.
 */
export interface ExportPlaces {
  /** Questions the Word documents leave out: a person, or Signet on a firm reason (item 4 S2), sent them somewhere else. */
  leftOut: number;
  /** Item 4 S2: of the questions whose answers go outside Word, the ones Signet placed. A record for Send, never a stop. */
  placedBySignet: number;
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
    // D-426: a question sent to the buyer's form keeps its line in the Word files, so it is not left out.
    leftOut: questions.filter((q) => leavesWord(map.get(q.id)) && !pointsToForm(map.get(q.id))).length,
    placedBySignet: questions.filter((q) => leavesWord(map.get(q.id)) && map.get(q.id)?.bySignet).length,
    viaWord: of("spreadsheet_via_word"),
    portal: of("portal"),
    forms: of("buyer_form").length,
    toConfirm: toConfirm(map),
  };
}

/**
 * D-426. The sections whose question points to the buyer's form in the Word files ("See the buyer's form."),
 * each by its heading's number, in the RFP's order. `tied`: a person tied an exhibit to every such question in it
 * (the one status a form has, D-238), so the form is in the package. Signet never says the form is done.
 */
export function formPointers(db: Db, rfp_id: string, map: Map<string, Destination> = destinations(db, rfp_id)): Array<{ section: string; tied: boolean }> {
  const rows = inDocumentOrder(db, rfp_id);
  const paths = headingPaths(rows);
  const fix = labelFixer(db, rfp_id);
  const named = rowNamer(db, rfp_id);
  const tied = tiedRequirementIds(db, rfp_id);
  const out = new Map<string, { section: string; tied: boolean }>();
  for (const r of rows) {
    if (r.kind !== "question" || !pointsToForm(map.get(r.requirement_id))) continue;
    const h = paths.get(r.requirement_id)?.at(-1);
    const key = h?.requirement_id ?? r.requirement_id;
    const section = h ? (fix(h.source_label) ?? h.requirement_text) : named(r);
    const was = out.get(key);
    out.set(key, { section, tied: (was?.tied ?? true) && tied.has(r.requirement_id) });
  }
  return [...out.values()];
}
