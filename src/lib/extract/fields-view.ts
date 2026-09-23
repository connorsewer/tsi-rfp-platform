import { asc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { extracted_fields, package_items, people, source_references } from "@/lib/domain/schema";
import { actorName } from "@/lib/shell/people";
import type { CitationRef } from "./requirements-view";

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

/** Status order: what needs a person first. */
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
  const roster = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));

  return rows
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
