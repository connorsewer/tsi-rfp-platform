import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { people, rfp_opportunities, zoho_rfp_records } from "@/lib/domain/schema";
import { readRfxType, rfxTypeLabel } from "@/lib/rfp/rfx-type";
import { formatDeadlineTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { csvCell } from "./csv";
import { exportDir, exportKey, recordEvent, reusableExport, stamp } from "./paths";

/**
 * WO-export item 3. What the tool *would* send to Zoho, and nothing more. There
 * is no connection in the demo, no network call anywhere in this file, and no
 * write path: BR-010 says nothing overwrites a Zoho field silently, so the only
 * honest thing to show is the app's value beside an unknown one.
 */
export const ZOHO_PREVIEW_NOTE = "Preview only. Nothing is written to Zoho.";
export const ZOHO_VALUE_UNKNOWN = "unknown (Zoho isn't connected)";

/**
 * Transcribed from `vault-v1.0.0/04_Data/reference/zoho_field_map.template.csv`. API names
 * come from Connor's export of the Zoho RFP module (2026-09-23); `confirmed` stays false
 * until the mapping is agreed. Zoho has no support tier field.
 * ponytail: eight rows inline beats reading a CSV out of the vault at runtime.
 */
const TEMPLATE = [
  { app_field: "rfp_name", zoho_module: "RFPs", zoho_api_field: "RFP_Name", direction: "bidirectional", conflict_policy: "human_resolution", confirmed: false },
  { app_field: "submission_deadline", zoho_module: "RFPs", zoho_api_field: "Due_Date", direction: "bidirectional", conflict_policy: "latest_confirmed_source", confirmed: false },
  { app_field: "decision_status", zoho_module: "RFPs", zoho_api_field: "Status_Determining_In_Progress", direction: "app_to_zoho", conflict_policy: "no_silent_overwrite", confirmed: false },
  { app_field: "support_tier", zoho_module: "RFPs", zoho_api_field: "", direction: "app_to_zoho", conflict_policy: "no_silent_overwrite", confirmed: false },
  { app_field: "issuer_name", zoho_module: "RFPs", zoho_api_field: "Client_Prospect_Name", direction: "bidirectional", conflict_policy: "human_resolution", confirmed: false },
  { app_field: "opportunity_owner_id", zoho_module: "RFPs", zoho_api_field: "Deal_Owner", direction: "app_to_zoho", conflict_policy: "no_silent_overwrite", confirmed: false },
  { app_field: "entity", zoho_module: "RFPs", zoho_api_field: "Subsidiary", direction: "bidirectional", conflict_policy: "human_resolution", confirmed: false },
  { app_field: "line_of_business", zoho_module: "RFPs", zoho_api_field: "BU_Segment", direction: "bidirectional", conflict_policy: "human_resolution", confirmed: false },
  { app_field: "rfx_type", zoho_module: "RFPs", zoho_api_field: "RFP_Type", direction: "bidirectional", conflict_policy: "human_resolution", confirmed: false },
] as const;

export interface ZohoPreviewRow {
  field: string;
  app_value: string;
  zoho_module: string;
  zoho_field: string;
  direction: string;
  conflict_policy: string;
  confirmed: boolean;
  zoho_value: string;
}

export interface ZohoPreview {
  note: string;
  rows: ZohoPreviewRow[];
}

/** Read-only. Eleven fields, in the order a person reads a record. */
export function zohoPreview(db: Db, rfp_id: string): ZohoPreview {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) throw new Error(`zohoPreview: no RFP ${rfp_id}`);
  const owner = rfp.opportunity_owner_id
    ? db.select().from(people).where(eq(people.person_id, rfp.opportunity_owner_id)).get()
    : undefined;

  // Set-aside M15: an RFP imported before the column existed still has Zoho's word on its record.
  const zohoRow = rfp.rfx_type ? null : db.select({ row: zoho_rfp_records.row }).from(zoho_rfp_records).where(eq(zoho_rfp_records.rfp_id, rfp_id)).get()?.row;
  const rfxType = rfp.rfx_type ?? readRfxType(zohoRow?.["RFP Type"]);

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
    { field: "Owner", app_field: "opportunity_owner_id", app_value: owner?.name ?? rfp.opportunity_owner_id ?? "unassigned" },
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
      zoho_module: mapping?.zoho_module ?? "unmapped",
      zoho_field: mapping?.zoho_api_field || "unmapped",
      direction: mapping?.direction ?? "unmapped",
      conflict_policy: mapping?.conflict_policy ?? "unmapped",
      confirmed: mapping?.confirmed ?? false,
      zoho_value: `Zoho value: ${ZOHO_VALUE_UNKNOWN}`,
    } satisfies ZohoPreviewRow;
  });

  return { note: ZOHO_PREVIEW_NOTE, rows };
}

/**
 * The same table as a file. Writing it is the only side effect in this module. `reuse`: the same
 * rows as the last CSV serve that file again and record nothing (S-04).
 */
export function zohoCsv(db: Db, rfp_id: string, actor_id = "export.zohoCsv", opts: { reuse?: boolean } = {}): string {
  const { note, rows } = zohoPreview(db, rfp_id);
  const header = ["field", "app_value", "zoho_module", "zoho_field", "direction", "conflict_policy", "confirmed", "zoho_value"];
  const body = rows.map((r) => header.map((key) => csvCell(r[key as keyof ZohoPreviewRow])).join(","));
  const content = [`# ${note}`, header.join(","), ...body].join("\n") + "\n";
  const key = exportKey([content]);
  if (opts.reuse) {
    const last = reusableExport(db, rfp_id, "export.zoho_csv_created", key);
    if (last) return last.file;
  }
  const file = path.join(exportDir(rfp_id), `${stamp()}-zoho-preview.csv`);
  fs.writeFileSync(file, content, "utf8");

  recordEvent(db, {
    rfp_id,
    event_type: "export.zoho_csv_created",
    actor_id,
    correlation_id: `export-${rfp_id}`,
    related_object_type: "export_file",
    metadata: { path: path.relative(process.cwd(), file), row_count: rows.length, mapped: rows.filter((r) => r.zoho_field !== "unmapped").length, key },
  });
  return file;
}
