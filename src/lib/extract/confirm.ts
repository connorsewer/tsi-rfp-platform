import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { extracted_fields, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { isoOrNull } from "./metadata";

/**
 * WO-extract item 3. The human gate on an extracted field. This is the only
 * path that sets `human_confirmed` (day-review H4) and, apart from the
 * 0.8-and-`found` rule in `extractMetadata`, the only writer of a deadline onto
 * `rfp_opportunities`.
 */

/** Field name -> column on `rfp_opportunities`. Fields not listed stay on the extraction row only. */
const FIELD_TO_COLUMN = {
  issuer_name: "issuer_name",
  rfp_name: "rfp_name",
  solicitation_number: "solicitation_number",
  release_datetime: "release_datetime",
  questions_deadline: "questions_deadline",
  q_and_a_release_datetime: "q_and_a_release_datetime",
  pre_bid_datetime: "pre_bid_datetime",
  submission_deadline: "submission_deadline",
  submission_timezone: "submission_timezone",
} as const;

const DATETIME_COLUMNS = new Set([
  "release_datetime",
  "questions_deadline",
  "q_and_a_release_datetime",
  "pre_bid_datetime",
  "submission_deadline",
]);

export interface ConfirmFieldInput {
  extracted_field_id: string;
  human_value: string;
  confirmed_by: string;
}

export interface ConfirmFieldResult {
  ok: boolean;
  error?: string;
  field_name?: string;
  applied_column?: string | null;
}

export function confirmField(db: Db, input: ConfirmFieldInput): ConfirmFieldResult {
  const confirmed_by = input.confirmed_by.trim();
  if (!confirmed_by) return { ok: false, error: "Confirming needs an actor." };

  const row = db.select().from(extracted_fields).where(eq(extracted_fields.extracted_field_id, input.extracted_field_id)).get();
  if (!row) return { ok: false, error: "That extracted field is gone." };

  const human_value = input.human_value.trim();
  const now = new Date().toISOString();

  // A date the schedule hangs on must read as one, or it lands on the RFP as raw text.
  const column = FIELD_TO_COLUMN[row.field_name as keyof typeof FIELD_TO_COLUMN] ?? null;
  if (column && DATETIME_COLUMNS.has(column) && human_value && !isoOrNull(human_value)) {
    return { ok: false, error: "Enter a date and time, for example 2026-10-03 14:00." };
  }

  db.update(extracted_fields)
    .set({ status: "human_confirmed", human_value, confirmed_by, confirmed_at: now })
    .where(eq(extracted_fields.extracted_field_id, row.extracted_field_id))
    .run();

  let applied_column: string | null = null;
  if (column && human_value) {
    const value = DATETIME_COLUMNS.has(column) ? (isoOrNull(human_value) as string) : human_value;
    db.update(rfp_opportunities)
      .set({ [column]: value, updated_at: now })
      .where(eq(rfp_opportunities.rfp_id, row.rfp_id))
      .run();
    applied_column = column;
  }

  db.insert(workflow_events)
    .values({
      correlation_id: row.rfp_id,
      rfp_id: row.rfp_id,
      event_type: "extraction.field_confirmed",
      actor_type: "user",
      actor_id: confirmed_by,
      related_object_type: "extracted_field",
      related_object_id: row.extracted_field_id,
      previous_state: row.status,
      new_state: "human_confirmed",
      reason: `Confirmed ${row.field_name}`,
      metadata: { field_name: row.field_name, human_value, applied_column },
    })
    .run();

  return { ok: true, field_name: row.field_name, applied_column };
}
