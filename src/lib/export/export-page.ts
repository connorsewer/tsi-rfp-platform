import { appendixLines } from "@/lib/exhibits/separate-files";
import { fieldGaps } from "@/lib/write/answer-fields";
import { and, desc, eq, like, or } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { package_items, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { crmPreview } from "@/lib/export/crm";
import { hasWords } from "@/lib/export/answers-out";
import { lastEvent, type ExportEventRow } from "@/lib/export/paths";
import { documentImportsFor } from "@/lib/export/upload";
import { questionStates } from "@/lib/review/question-done";
import { exportPlaces } from "@/lib/export/places";
import { markGaps } from "@/lib/export/sheet-marks";
import { rowsToSuggest, suggestedUnmarked } from "@/lib/write/suggested-mark";
import { suggestingMarks } from "@/lib/write/suggested-mark-run";
import { sourceStored } from "@/lib/export/source-stored";
import { isReplaced, replacedIds } from "@/lib/ingest/replaces";

/** The newest final fill of a workbook, or (D-505) its newest Excel working copy. */
function lastFill(db: Db, rfp_id: string, package_item_id: string, event_type: "export.xlsx_filled" | "export.xlsx_working_copy" = "export.xlsx_filled"): ExportEventRow | undefined {
  return db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, event_type), eq(workflow_events.related_object_id, package_item_id)))
    .orderBy(desc(workflow_events.sequence))
    .get();
}

/**
 * What Submit › Export shows: the page renders it, and Ask reads it
 * through the export's view. Null when the RFP doesn't exist.
 */
export function exportPage(db: Db, rfp_id: string) {
  if (!db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()) return null;
  const files = db
    .select()
    .from(package_items)
    .where(and(eq(package_items.rfp_id, rfp_id), or(eq(package_items.document_type, "questionnaire"), like(package_items.original_filename, "%.xlsx"))))
    .all();
  // D-524: a file a later copy replaces is not filled, whatever its name.
  const replaced = replacedIds(db.select({ supersedes_package_item_id: package_items.supersedes_package_item_id }).from(package_items).where(eq(package_items.rfp_id, rfp_id)).all());
  const questionnaires = files
    .filter((q) => !isReplaced(q, replaced))
    // D-431: a questionnaire whose buyer's file is gone from this site cannot be filled, so the row says it cannot be filled and offers no download.
    .map((q) => ({ ...q, stored: sourceStored(q.storage_reference) }));

  // S-02: the pre-flight. Questions without an approved answer, and questionnaire cells that would go out empty
  // (D-565: a cell goes out with any answer that has words, approved or not).
  const latest = latestResponses(db, rfp_id);
  const reqs = db.select({ id: requirements.requirement_id, kind: requirements.kind, slot: requirements.answer_slot, type: requirements.response_type, sheet_mark: requirements.sheet_mark, sheet_cost: requirements.sheet_cost, sheet_mark_suggested: requirements.sheet_mark_suggested, status: requirements.status }).from(requirements).where(eq(requirements.rfp_id, rfp_id)).all();
  const questions = reqs.filter((r) => r.kind === "question");
  // D-480: done by the one rule (a written answer approved, or its file or buyer form attached).
  const done = new Set(questionStates(db, rfp_id).filter((s) => s.done).map((s) => s.requirement_id));
  const approved = (id: string) => done.has(id);
  const open = questions.filter((q) => !approved(q.id));
  const undrafted = open.filter((q) => !latest.get(q.id) || latest.get(q.id)!.status === "not_started").length;
  const goesOut = (id: string) => { const a = latest.get(id); return !!a && hasWords(a); };
  const emptySlots = questionnaires.length > 0 ? reqs.filter((r) => r.slot && !approved(r.id) && !goesOut(r.id)).length : 0;
  // D-451: rows of the buyer's spreadsheet with no X yet, and marked rows whose additional cost nobody answered. Neither blocks a download.
  const gaps = questionnaires.length > 0 ? markGaps(reqs.map((q) => ({ answer_slot: q.slot, sheet_mark: q.sheet_mark, sheet_cost: q.sheet_cost, status: q.status }))) : { unmarked: 0, no_cost: 0 };
  // D-593 PR C: of the rows with no mark, how many Signet has a current suggestion for, and how many could have one now.
  const marks = {
    ...gaps,
    suggested: gaps.unmarked > 0 ? suggestedUnmarked(reqs.map((q) => ({ requirement_id: q.id, answer_slot: q.slot, status: q.status, sheet_mark: q.sheet_mark, sheet_mark_suggested: q.sheet_mark_suggested })), latest) : 0,
    to_suggest: gaps.unmarked > 0 && !suggestingMarks(db, rfp_id) ? rowsToSuggest(db, rfp_id, latest).length : 0,
  };
  // D-563: rows with another cell to fill that the newest answer leaves empty. It never blocks a download either.
  const emptyFields = questionnaires.length > 0 ? fieldGaps(reqs.filter((q) => q.kind === "question").map((q) => ({ requirement_id: q.id, answer_slot: q.slot, status: q.status })), latest) : 0;

  const docx = lastEvent(db, rfp_id, "export.docx_created");
  const fills = new Map(questionnaires.map((q) => [q.package_item_id, lastFill(db, rfp_id, q.package_item_id)] as const));
  const csv = lastEvent(db, rfp_id, "export.zoho_csv_created");
  const preview = crmPreview(db, rfp_id);
  const uploads = documentImportsFor(db, rfp_id);
  // D-505: a workbook whose Excel working copy went out after the last one came back offers Bring back first.
  const copyOut = new Set(
    questionnaires
      .filter((q) => {
        const out = lastFill(db, rfp_id, q.package_item_id, "export.xlsx_working_copy");
        return out && !uploads.some((u) => u.kind === "excel" && u.package_item_id === q.package_item_id && u.uploaded_at >= out.event_at);
      })
      .map((q) => q.package_item_id),
  );
  const approvedCount = questions.length - open.length;
  // D-250: what goes out where, so each place gets its own file and the pre-flight names suggestions still open.
  const places = exportPlaces(db, rfp_id);
  // D-419: every file that goes apart from the Word response, named as the proposal lists it, with where it goes.
  const separate = appendixLines(db, rfp_id).filter((l) => l.place === "upload" && !l.same_file_as);
  return { questionnaires, questions: questions.length, open: open.length, undrafted, emptySlots, marks, emptyFields, docx, filled: fills, copyOut, csv, preview, uploads, approvedCount, places, separate };
}

export type ExportPage = NonNullable<ReturnType<typeof exportPage>>;
