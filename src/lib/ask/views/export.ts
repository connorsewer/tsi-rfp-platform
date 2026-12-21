import { whereItGoes } from "@/lib/exhibits/separate-files";
import { wordCounts } from "@/lib/export/docx";
import { exportPage } from "@/lib/export/export-page";
import { WORKBOOK_MISSING } from "@/lib/export/source-stored";
import type { ExportEventRow } from "@/lib/export/paths";
import { outside } from "../untrusted";
import { defineView } from "../view";

const n = (v: unknown) => Number(v ?? 0);
/** When a file was last written, and its name (never a server path). */
const written = (e: ExportEventRow | undefined) => (e ? { at: e.event_at, file: String(e.metadata.path ?? "").split("/").pop() || null, event: `event:${e.sequence}` } : null);

/**
 * Submit › Export: the pre-flight, the buyer's files and the Word document, the working copies back
 * from Word, the CRM fields. Nothing here is sent; a person sends it. The buyer's file names come
 * back marked, and so does a working copy's, which is whoever uploaded it's to name.
 */
export const exportView = defineView({
  route: "/rfps/[rfp_id]/export",
  title: "Export",
  read: ({ db, params }) => {
    const p = exportPage(db, params.rfp_id);
    if (!p) return null;
    return {
      preflight: { questions: p.questions, approved: p.approvedCount, still_to_approve: p.open, not_drafted: p.undrafted, questionnaire_cells_empty: p.emptySlots, sheet_rows_unmarked: p.marks.unmarked, sheet_rows_marked_without_cost: p.marks.no_cost },
      // D-565: the document holds every answer with words, approved or not, and says which are approved.
      word_document: { last_written: written(p.docx), ...(p.docx ? wordCounts(p.docx.metadata) : { answers: null, approved: null, unanswered: null }) },
      questionnaires: p.questionnaires.map((q) => {
        const f = p.filled.get(q.package_item_id);
        return {
          id: q.package_item_id,
          // The buyer's file, filled in place.
          name: outside("buyer_file", q.original_filename ?? q.normalized_display_name),
          // D-431: a workbook gone from this site cannot be filled or downloaded, so Ask never points to it.
          stored: q.stored,
          ...(q.stored ? {} : { fix: WORKBOOK_MISSING }),
          last_written: written(f),
          cells_filled: f ? n(f.metadata.cells_written) : null,
          answers_without_a_cell: f && Array.isArray(f.metadata.unslotted) ? f.metadata.unslotted.length : null,
        };
      }),
      // D-419: each file that goes apart from the Word response, by the name the .zip gives it (it carries the buyer's label), and where it goes.
      separate_files: p.separate.map((l) => ({ exhibit: l.required_artifact_id, name: outside("buyer_file", l.file_name ?? l.title), file_chosen: !!l.file_name, goes: whereItGoes(l) })),
      working_copies_back: p.uploads.slice(0, 5).map((u) => ({ id: u.document_import_id, file: outside("word_upload", u.file_name), at: u.uploaded_at, changed: u.summary.changed, to_review: u.pending, accepted: u.accepted })),
      crm: {
        last_csv: written(p.csv),
        note: p.preview.note,
        fields: p.preview.rows.map((r) => ({ field: r.field, value: r.app_value, crm: r.crm_module === "unmapped" ? null : `${r.crm_module} · ${r.crm_field}`, on_conflict: r.conflict_policy })),
      },
    };
  },
});
