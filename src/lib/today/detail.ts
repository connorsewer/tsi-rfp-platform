import { and, asc, desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { extracted_fields, portal_checklists } from "@/lib/domain/schema";
import { CRITICAL_FIELDS, fieldLabel } from "./fields";

/** Read-only loaders for the three forms the Today detail pane renders inline (WO-UI-06). */

export interface OpenField {
  id: string;
  name: string;
  label: string;
  status: "missing" | "ambiguous" | "conflicting";
  extracted: string | null;
  critical: boolean;
}

export interface FieldsDetail {
  open: OpenField[];
  settled: number;
  confirmedBy: Map<string, number>;
}

/** The latest row per field; open ones in extraction order, plus how many are already settled and by whom. */
export function confirmFieldsDetail(db: Db, rfpId: string): FieldsDetail {
  const rows = db.select().from(extracted_fields).where(eq(extracted_fields.rfp_id, rfpId)).orderBy(asc(extracted_fields.created_at)).all();
  const latest = new Map(rows.map((r) => [r.field_name, r] as const));
  const open: OpenField[] = [];
  let settled = 0;
  const confirmedBy = new Map<string, number>();
  for (const r of latest.values()) {
    if (r.status === "missing" || r.status === "ambiguous" || r.status === "conflicting") {
      open.push({ id: r.extracted_field_id, name: r.field_name, label: fieldLabel(r.field_name), status: r.status, extracted: r.extracted_value, critical: CRITICAL_FIELDS.has(r.field_name) });
    } else {
      settled += 1;
      if (r.confirmed_by) confirmedBy.set(r.confirmed_by, (confirmedBy.get(r.confirmed_by) ?? 0) + 1);
    }
  }
  return { open, settled, confirmedBy };
}

export interface AttestDefaults {
  portal_name: string | null;
  portal_url: string | null;
  checks: Record<string, boolean>;
  package_complete: boolean;
  known_gaps: string[];
  access_blockers: string[];
}

/** The last checklist on file, so a second attestation starts from the first. */
export function attestDefaults(db: Db, rfpId: string): AttestDefaults | null {
  const row = db.select().from(portal_checklists).where(and(eq(portal_checklists.rfp_id, rfpId))).orderBy(desc(portal_checklists.attested_at)).get();
  if (!row) return null;
  return {
    portal_name: row.portal_name,
    portal_url: row.portal_url,
    checks: {
      downloadable_files_checked: row.downloadable_files_checked,
      questionnaire_sections_checked: row.questionnaire_sections_checked,
      upload_sections_checked: row.upload_sections_checked,
      q_and_a_checked: row.q_and_a_checked,
      addenda_checked: row.addenda_checked,
      submission_instructions_checked: row.submission_instructions_checked,
      non_downloadable_content_captured: row.non_downloadable_content_captured,
      hidden_tabs_or_sections_checked: row.hidden_tabs_or_sections_checked,
      character_limits_checked: row.character_limits_checked,
    },
    package_complete: row.package_complete,
    known_gaps: row.known_gaps,
    access_blockers: row.access_blockers,
  };
}
