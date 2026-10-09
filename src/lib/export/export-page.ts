import { and, desc, eq, like, or } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { package_items, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { crmPreview } from "@/lib/export/crm";
import { lastEvent, type ExportEventRow } from "@/lib/export/paths";
import { documentImportsFor } from "@/lib/export/upload";

/** The last fill of one questionnaire. */
function lastFill(db: Db, rfp_id: string, package_item_id: string): ExportEventRow | undefined {
  return db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "export.xlsx_filled"), eq(workflow_events.related_object_id, package_item_id)))
    .orderBy(desc(workflow_events.sequence))
    .get();
}

/**
 * What Submit › Export shows (WO-ask step 0b item 6): the page renders it, and Ask reads it
 * through the export's view. Null when the RFP doesn't exist.
 */
export function exportPage(db: Db, rfp_id: string) {
  if (!db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()) return null;
  const questionnaires = db
    .select()
    .from(package_items)
    .where(and(eq(package_items.rfp_id, rfp_id), or(eq(package_items.document_type, "questionnaire"), like(package_items.original_filename, "%.xlsx"))))
    .all()
    .filter((q) => q.version_status !== "superseded");

  // S-02: the pre-flight. Questions without an approved answer, and questionnaire cells that would go out empty.
  const latest = latestResponses(db, rfp_id);
  const reqs = db.select({ id: requirements.requirement_id, kind: requirements.kind, slot: requirements.answer_slot }).from(requirements).where(eq(requirements.rfp_id, rfp_id)).all();
  const questions = reqs.filter((r) => r.kind === "question");
  const approved = (id: string) => latest.get(id)?.status === "approved";
  const open = questions.filter((q) => !approved(q.id));
  const undrafted = open.filter((q) => !latest.get(q.id) || latest.get(q.id)!.status === "not_started").length;
  const emptySlots = questionnaires.length > 0 ? reqs.filter((r) => r.slot && !approved(r.id)).length : 0;

  const docx = lastEvent(db, rfp_id, "export.docx_created");
  const filled = new Map(questionnaires.map((q) => [q.package_item_id, lastFill(db, rfp_id, q.package_item_id)] as const));
  const csv = lastEvent(db, rfp_id, "export.zoho_csv_created");
  const preview = crmPreview(db, rfp_id);
  const uploads = documentImportsFor(db, rfp_id);
  const approvedCount = questions.length - open.length;
  return { questionnaires, questions: questions.length, open: open.length, undrafted, emptySlots, docx, filled, csv, preview, uploads, approvedCount };
}

export type ExportPage = NonNullable<ReturnType<typeof exportPage>>;
