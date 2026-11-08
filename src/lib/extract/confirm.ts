import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { EventActor } from "@/lib/review/states";
import { extracted_fields, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { EXTRACTED_FIELD_STATUS } from "@/lib/domain/enums";
import { validZone } from "@/lib/time/zone";
import { isoOrNull } from "./metadata";
import { submissionMethodsIn } from "./submission-method";
import { recordEvent } from "@/lib/domain/events";
import { AWARD_FIELD, AWARD_FORMAT, awardValue } from "@/lib/rfp/award-date";
import { fieldLabel, mayBeNotStated, NOT_STATED_CONFIRMED, NOT_STATED_REFUSAL } from "@/lib/today/fields";

/**
 * WO-extract item 3. The human gate on an extracted field. This is the only
 * path that sets `human_confirmed` and, apart from the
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
  award_expected_datetime: "award_expected_datetime",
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

export interface ConfirmFieldInput extends EventActor {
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
  // D-440: a confirmed field is a person's word, whoever calls this. An outside agent never confirms one.
  if (confirmed_by.startsWith("agent.")) return { ok: false, error: "Only a person confirms a field." };

  const row = db.select().from(extracted_fields).where(eq(extracted_fields.extracted_field_id, input.extracted_field_id)).get();
  if (!row) return { ok: false, error: "That extracted field is gone." };

  const human_value = input.human_value.trim();
  const now = new Date().toISOString();

  // A date the schedule hangs on must read as one, or it lands on the RFP as raw text.
  const column = FIELD_TO_COLUMN[row.field_name as keyof typeof FIELD_TO_COLUMN] ?? null;
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, row.rfp_id)).get();
  const zone = validZone(rfp?.submission_timezone);
  if (column && DATETIME_COLUMNS.has(column) && human_value && !isoOrNull(human_value, zone)) {
    return { ok: false, error: "Enter a date and time, for example 2026-10-03 14:00." };
  }
  // D-382: the award is a day or a month, never a time.
  if (column === AWARD_FIELD && human_value && !awardValue(human_value, zone)) return { ok: false, error: AWARD_FORMAT };

  db.update(extracted_fields)
    .set({ status: "human_confirmed", human_value, confirmed_by, confirmed_at: now })
    .where(eq(extracted_fields.extracted_field_id, row.extracted_field_id))
    .run();

  let applied_column: string | null = null;
  if (column && human_value) {
    const value = DATETIME_COLUMNS.has(column) ? (isoOrNull(human_value, zone) as string) : column === AWARD_FIELD ? (awardValue(human_value, zone) as string) : human_value;
    const moved = column === "submission_timezone" && rfp ? rereadInZone(db, rfp, zone, validZone(human_value)) : {};
    db.update(rfp_opportunities)
      .set({ ...moved, [column]: value, updated_at: now })
      .where(eq(rfp_opportunities.rfp_id, row.rfp_id))
      .run();
    applied_column = column;
  }
  // D-151: a confirmed submission method lands on the RFP when its words name one.
  const methods = row.field_name === "submission_method" ? submissionMethodsIn(human_value) : [];
  if (methods.length > 0) {
    db.update(rfp_opportunities).set({ submission_method: methods, updated_at: now }).where(eq(rfp_opportunities.rfp_id, row.rfp_id)).run();
    applied_column = "submission_method";
  }

  recordEvent(db, {
    correlation_id: input.correlation_id ?? row.rfp_id,
    rfp_id: row.rfp_id,
    event_type: "extraction.field_confirmed",
    actor_type: input.actor_type ?? "user",
    actor_id: confirmed_by,
    related_object_type: "extracted_field",
    related_object_id: row.extracted_field_id,
    previous_state: row.status,
    new_state: "human_confirmed",
    reason: `Confirmed ${row.field_name}`,
    metadata: { field_name: row.field_name, human_value, applied_column },
  });

  return { ok: true, field_name: row.field_name, applied_column };
}

export interface NotStatedInput extends EventActor {
  extracted_field_id: string;
  confirmed_by: string;
}

/**
 * D-382. A person's word that the RFP does not state a field ("Not stated in the RFP"). The field is settled as
 * not applicable under their name, so Today stops asking for it. A value already on the RFP (from the CRM, say) stays.
 * A person may still confirm a value later. The dates the plan is built on can't be settled this way.
 */
export function markNotStated(db: Db, input: NotStatedInput): ConfirmFieldResult {
  const confirmed_by = input.confirmed_by.trim();
  if (!confirmed_by) return { ok: false, error: "Recording this needs an actor." };
  const row = db.select().from(extracted_fields).where(eq(extracted_fields.extracted_field_id, input.extracted_field_id)).get();
  if (!row) return { ok: false, error: "That extracted field is gone." };
  if (!mayBeNotStated(row.field_name)) return { ok: false, error: NOT_STATED_REFUSAL };
  // A confirmed value is on the RFP already; saying the RFP does not state it would leave two answers.
  if (row.status === "human_confirmed") return { ok: false, error: NOT_STATED_CONFIRMED };
  const now = new Date().toISOString();
  db.update(extracted_fields)
    .set({ status: "not_applicable", human_value: null, confirmed_by, confirmed_at: now })
    .where(eq(extracted_fields.extracted_field_id, row.extracted_field_id))
    .run();
  recordEvent(db, {
    correlation_id: input.correlation_id ?? row.rfp_id,
    rfp_id: row.rfp_id,
    event_type: "extraction.field_confirmed",
    actor_type: input.actor_type ?? "user",
    actor_id: confirmed_by,
    related_object_type: "extracted_field",
    related_object_id: row.extracted_field_id,
    previous_state: row.status,
    new_state: "not_applicable",
    reason: `Not stated in the RFP: ${fieldLabel(row.field_name)}`,
    metadata: { field_name: row.field_name, not_stated: true },
  });
  return { ok: true, field_name: row.field_name, applied_column: null };
}

/**
 * D-382. Undo of "Not stated in the RFP": the field goes back to what the read left (missing, found…), so Today
 * asks for it again. An appended event says so; the one it takes back stays on the record.
 */
export function undoNotStated(db: Db, input: NotStatedInput): ConfirmFieldResult {
  const by = input.confirmed_by.trim();
  if (!by) return { ok: false, error: "Recording this needs an actor." };
  const row = db.select().from(extracted_fields).where(eq(extracted_fields.extracted_field_id, input.extracted_field_id)).get();
  if (!row) return { ok: false, error: "That extracted field is gone." };
  if (row.status !== "not_applicable") return { ok: false, error: "This field is not marked as not stated, so there is nothing to undo." };
  const said = db
    .select({ previous_state: workflow_events.previous_state, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.related_object_type, "extracted_field"), eq(workflow_events.related_object_id, row.extracted_field_id), eq(workflow_events.new_state, "not_applicable")))
    .orderBy(desc(workflow_events.sequence))
    .get();
  const back = (EXTRACTED_FIELD_STATUS as readonly string[]).includes(said?.previous_state ?? "") && said?.previous_state !== "not_applicable" ? (said?.previous_state as typeof row.status) : "missing";
  db.update(extracted_fields)
    .set({ status: back, confirmed_by: null, confirmed_at: null })
    .where(eq(extracted_fields.extracted_field_id, row.extracted_field_id))
    .run();
  recordEvent(db, {
    correlation_id: input.correlation_id ?? row.rfp_id,
    rfp_id: row.rfp_id,
    event_type: "extraction.field_confirmed",
    actor_type: input.actor_type ?? "user",
    actor_id: by,
    related_object_type: "extracted_field",
    related_object_id: row.extracted_field_id,
    previous_state: "not_applicable",
    new_state: back,
    reason: `Not stated taken back: ${fieldLabel(row.field_name)}`,
    metadata: { field_name: row.field_name, not_stated_undone: true },
  });
  return { ok: true, field_name: row.field_name, applied_column: null };
}

/**
 * D-052. A date read from a wall clock with no offset was stored in the zone known then.
 * When a person names the zone, each such date is read again in it, but only while the
 * column still holds what that read produced (an addendum or a hand edit since stays).
 */
function rereadInZone(db: Db, rfp: typeof rfp_opportunities.$inferSelect, before: string | null, after: string | null): Record<string, string> {
  if (before === after) return {};
  const fields = db.select().from(extracted_fields).where(eq(extracted_fields.rfp_id, rfp.rfp_id)).all();
  const patch: Record<string, string> = {};
  // D-382: an award stored as an instant before keeps the day it read as, now written as that day.
  const award = rfp.award_expected_datetime;
  if (award && /T\d{2}:\d{2}/.test(award)) {
    const day = awardValue(award, before);
    if (day) patch.award_expected_datetime = day;
  }
  for (const column of DATETIME_COLUMNS) {
    const current = rfp[column as keyof typeof rfp] as string | null;
    const field = fields.find((f) => f.field_name === column);
    const source = field ? (field.status === "human_confirmed" ? field.human_value : (field.normalized_value ?? field.extracted_value)) : null;
    if (!current || !source || /(Z|[+-]\d{2}:?\d{2})$/i.test(source.trim())) continue;
    if (isoOrNull(source, before) !== current) continue;
    const reread = isoOrNull(source, after);
    if (reread) patch[column] = reread;
  }
  return patch;
}
