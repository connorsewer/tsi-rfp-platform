import { asc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { extracted_fields, package_items, rfp_opportunities, source_references } from "@/lib/domain/schema";
import { deadlineConfirmation } from "@/lib/rfp/deadline-confirmed";
import { actorName } from "@/lib/shell/people";
import type { CitationRef } from "./requirements-view";
import { peopleNames } from "@/lib/people/roster";

/** WO-UI-23 Package › Fields: every extracted field with its citations, shaped for the client. */
export interface FieldView {
  id: string;
  name: string;
  /** What the package said, before a person touched it. */
  extracted: string | null;
  normalized: string | null;
  confirmed: string | null;
  confirmed_by: string | null;
  confirmed_at: string | null;
  confidence: number;
  status: string;
  notes: string | null;
  citations: CitationRef[];
}

const ORDER = ["conflicting", "ambiguous", "missing", "found", "human_confirmed", "not_applicable"];

export function fieldsView(db: Db, rfp_id: string): FieldView[] {
  const rows = db.select().from(extracted_fields).where(eq(extracted_fields.rfp_id, rfp_id)).orderBy(asc(extracted_fields.field_name), asc(extracted_fields.created_at)).all();
  const refIds = [...new Set(rows.flatMap((r) => r.source_reference_ids))];
  const refs = refIds.length ? db.select().from(source_references).where(inArray(source_references.source_reference_id, refIds)).all() : [];
  const itemIds = [...new Set(refs.map((r) => r.source_object_id))];
  const files = new Map(
    itemIds.length
      ? db.select({ id: package_items.package_item_id, name: package_items.original_filename }).from(package_items).where(inArray(package_items.package_item_id, itemIds)).all().map((f) => [f.id, f.name] as const)
      : [],
  );
  const refById = new Map(refs.map((r) => [r.source_reference_id, r] as const));
  const roster = peopleNames(db);
  // D-259: whether a person stands behind the submission deadline is the checklist's question, so the
  // deadline row answers it the same way. A confirmation the date has since moved away from no longer counts,
  // and one made in the RFP's details or from an addendum counts here too.
  const rfp = rows.some((f) => f.field_name === "submission_deadline") ? db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get() : undefined;
  const due = rfp?.submission_deadline ? { value: rfp.submission_deadline, by: deadlineConfirmation(db, rfp) } : null;

  return rows
    .map((row) => (row.field_name === "submission_deadline" && due ? deadlineRow(row, due) : row))
    .map((f) => ({
      id: f.extracted_field_id,
      name: f.field_name,
      extracted: f.extracted_value,
      normalized: f.normalized_value,
      confirmed: f.human_value,
      confirmed_by: f.confirmed_by ? actorName(f.confirmed_by, roster) : null,
      confirmed_at: f.confirmed_at,
      confidence: f.confidence,
      status: f.status,
      notes: f.notes,
      citations: f.source_reference_ids
        .map((id) => refById.get(id))
        .filter((r) => r !== undefined)
        .map((r) => ({
          id: r.source_reference_id,
          package_item_id: r.source_object_id,
          locator: r.locator_value,
          label: [files.get(r.source_object_id), r.locator_value].filter(Boolean).join(" · "),
          excerpt: r.evidence_text,
        })),
    }))
    .sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));
}

type FieldRow = typeof extracted_fields.$inferSelect;

/** The deadline row as the checklist reads it: confirmed by the person behind today's date, or found and waiting for one. */
function deadlineRow(row: FieldRow, due: { value: string; by: { by: string; at: string } | null }): FieldRow {
  if (due.by) return { ...row, status: "human_confirmed", human_value: due.value, confirmed_by: due.by.by, confirmed_at: due.by.at };
  if (row.status !== "human_confirmed") return row;
  return { ...row, status: "found", normalized_value: due.value, human_value: null, confirmed_by: null, confirmed_at: null, notes: row.notes ?? "The date changed after it was confirmed. Confirm it again." };
}
