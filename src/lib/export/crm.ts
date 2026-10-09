import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { people, rfp_opportunities, zoho_rfp_records } from "@/lib/domain/schema";
import { readRfxType, rfxTypeLabel } from "@/lib/rfp/rfx-type";
import { formatDeadlineTime } from "@/lib/rfp/dates";
import { label } from "@/lib/rfp/labels";
import { csvCell } from "./csv";
import { exportDir, exportKey, recordEvent, reusableExport, stamp } from "./paths";

/**
 * WO-export item 3. What the tool *would* send to the CRM, and nothing more. There
 * is no connection yet, no network call anywhere in this file, and no write path:
 * BR-010 says nothing overwrites a CRM field silently, so the only honest thing to
 * show is the app's value beside an unknown one. The CRM is Zoho today (D-135), so
 * the field names below are Zoho's; a Salesforce map would replace TEMPLATE only.
 */
export const CRM_PREVIEW_NOTE = "Preview only. Nothing is written to the CRM.";
export const CRM_VALUE_UNKNOWN = "unknown here (see the CRM record)";

/**
 * Zoho's side of the map, transcribed from `vault-v1.0.0/04_Data/reference/zoho_field_map.template.csv`. API names
 * come from Connor's export of the Zoho RFP module (2026-09-23); `confirmed` stays false
 * until the mapping is agreed. Zoho has no support tier field.
 * ponytail: eight rows inline beats reading a CSV out of the vault at runtime.
 */
const TEMPLATE = [
  { app_field: "rfp_name", crm_module: "RFPs", crm_field: "RFP_Name", direction: "bidirectional", conflict_policy: "human_resolution", confirmed: false },
  { app_field: "submission_deadline", crm_module: "RFPs", crm_field: "Due_Date", direction: "bidirectional", conflict_policy: "latest_confirmed_source", confirmed: false },
  { app_field: "decision_status", crm_module: "RFPs", crm_field: "Status_Determining_In_Progress", direction: "app_to_crm", conflict_policy: "no_silent_overwrite", confirmed: false },
  { app_field: "support_tier", crm_module: "RFPs", crm_field: "", direction: "app_to_crm", conflict_policy: "no_silent_overwrite", confirmed: false },
  { app_field: "issuer_name", crm_module: "RFPs", crm_field: "Client_Prospect_Name", direction: "bidirectional", conflict_policy: "human_resolution", confirmed: false },
  { app_field: "opportunity_owner_id", crm_module: "RFPs", crm_field: "Deal_Owner", direction: "app_to_crm", conflict_policy: "no_silent_overwrite", confirmed: false },
  { app_field: "entity", crm_module: "RFPs", crm_field: "Subsidiary", direction: "bidirectional", conflict_policy: "human_resolution", confirmed: false },
  { app_field: "line_of_business", crm_module: "RFPs", crm_field: "BU_Segment", direction: "bidirectional", conflict_policy: "human_resolution", confirmed: false },
  { app_field: "rfx_type", crm_module: "RFPs", crm_field: "RFP_Type", direction: "bidirectional", conflict_policy: "human_resolution", confirmed: false },
] as const;

export interface CrmPreviewRow {
  field: string;
  app_value: string;
  crm_module: string;
  crm_field: string;
  direction: string;
  conflict_policy: string;
  confirmed: boolean;
  crm_value: string;
}

export interface CrmPreview {
  note: string;
  rows: CrmPreviewRow[];
}

/** Read-only. Eleven fields, in the order a person reads a record. */
export function crmPreview(db: Db, rfp_id: string): CrmPreview {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) throw new Error(`crmPreview: no RFP ${rfp_id}`);
  const owner = rfp.opportunity_owner_id
    ? db.select().from(people).where(eq(people.person_id, rfp.opportunity_owner_id)).get()
    : undefined;

  // Set-aside M15: an RFP imported before the column existed still has the CRM's word on its record.
  const crmRow = rfp.rfx_type ? null : db.select({ row: zoho_rfp_records.row }).from(zoho_rfp_records).where(eq(zoho_rfp_records.rfp_id, rfp_id)).get()?.row;
  const rfxType = rfp.rfx_type ?? readRfxType(crmRow?.["RFP Type"]);

  const fields: Array<{ field: string; app_field: string | null; app_value: string }> = [
    { field: "Name", app_field: "rfp_name", app_value: rfp.rfp_name },
    { field: "Issuer", app_field: "issuer_name", app_value: rfp.issuer_name },
    { field: "Entity", app_field: "entity", app_value: rfp.entity ? label(rfp.entity) : "not set" },
    { field: "Line of business", app_field: "line_of_business", app_value: rfp.line_of_business },
    { field: "RFP type", app_field: "rfx_type", app_value: rfxTypeLabel(rfxType) ?? "not set" },
    { field: "Deadline", app_field: "submission_deadline", app_value: rfp.submission_deadline ? formatDeadlineTime(rfp.submission_deadline, rfp.submission_timezone) : "not set" },
    { field: "State", app_field: null, app_value: rfp.lifecycle_state },
    { field: "Decision", app_field: "decision_status", app_value: rfp.decision_state },
    { field: "Tier", app_field: "support_tier", app_value: rfp.support_tier ?? "not assigned" },
    { field: "Owner", app_field: "opportunity_owner_id", app_value: owner?.name ?? (rfp.opportunity_owner_id ? "someone no longer on People" : "unassigned") },
    {
      field: "Value",
      app_field: null,
      app_value: rfp.estimated_annual_value_usd === null ? "not estimated" : `${rfp.estimated_annual_value_usd} USD per year`,
    },
  ];

  const rows = fields.map(({ field, app_field, app_value }) => {
    const mapping = TEMPLATE.find((t) => t.app_field === app_field);
    return {
      field,
      app_value,
      crm_module: mapping?.crm_module ?? "unmapped",
      crm_field: mapping?.crm_field || "unmapped",
      direction: mapping?.direction ?? "unmapped",
      conflict_policy: mapping?.conflict_policy ?? "unmapped",
      confirmed: mapping?.confirmed ?? false,
      crm_value: `CRM value: ${CRM_VALUE_UNKNOWN}`,
    } satisfies CrmPreviewRow;
  });

  return { note: CRM_PREVIEW_NOTE, rows };
}

/**
 * The same table as a file. Writing it is the only side effect in this module. `reuse`: the same
 * rows as the last CSV serve that file again and record nothing (S-04).
 */
export function crmCsv(db: Db, rfp_id: string, actor_id = "export.crmCsv", opts: { reuse?: boolean } = {}): string {
  const { note, rows } = crmPreview(db, rfp_id);
  const header = ["field", "app_value", "crm_module", "crm_field", "direction", "conflict_policy", "confirmed", "crm_value"];
  const body = rows.map((r) => header.map((key) => csvCell(r[key as keyof CrmPreviewRow])).join(","));
  const content = [`# ${note}`, header.join(","), ...body].join("\n") + "\n";
  const key = exportKey([content]);
  if (opts.reuse) {
    const last = reusableExport(db, rfp_id, "export.zoho_csv_created", key);
    if (last) return last.file;
  }
  const file = path.join(exportDir(rfp_id), `${stamp()}-crm-preview.csv`);
  fs.writeFileSync(file, content, "utf8");

  recordEvent(db, {
    rfp_id,
    event_type: "export.zoho_csv_created",
    actor_id,
    correlation_id: `export-${rfp_id}`,
    related_object_type: "export_file",
    metadata: { path: path.relative(process.cwd(), file), row_count: rows.length, mapped: rows.filter((r) => r.crm_field !== "unmapped").length, key },
  });
  return file;
}
