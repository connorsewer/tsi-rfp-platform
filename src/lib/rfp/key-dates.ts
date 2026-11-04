import type { Db } from "@/lib/domain/db";
import type { rfp_opportunities } from "@/lib/domain/schema";
import { foundField } from "@/lib/decide/kickoff";
import { and, desc, eq } from "drizzle-orm";
import { extracted_fields } from "@/lib/domain/schema";
import { isoOrNull } from "@/lib/extract/iso";
import { AWARD_FIELD, awardValue } from "./award-date";

type Rfp = typeof rfp_opportunities.$inferSelect;

/**
 * D-259. The buyer's dates around the deadline, in the order they usually fall. The deadline itself
 * is the header's. Each column is named as its field, so a date the read found and nobody confirmed
 * can stand beside the confirmed ones as a suggestion.
 */
export const KEY_DATES = [
  { field: "questions_deadline", label: "Questions due" },
  { field: "pre_bid_datetime", label: "Pre-bid meeting" },
  { field: "q_and_a_release_datetime", label: "Answers posted" },
  { field: "award_expected_datetime", label: "Award expected" },
] as const;

export type KeyDateField = (typeof KEY_DATES)[number]["field"];

export interface KeyDate {
  field: KeyDateField;
  label: string;
  /** On the RFP: a person confirmed or typed it, or the CRM brought it. */
  at: string | null;
  /** Found in the package and not yet confirmed: the read's words, and the instant they read as when they do. */
  found: string | null;
  foundAt: string | null;
}

export function keyDates(db: Db, rfp: Rfp): KeyDate[] {
  return KEY_DATES.map(({ field, label }) => {
    const at = rfp[field];
    const found = at ? null : field === AWARD_FIELD ? foundAward(db, rfp.rfp_id) : foundField(db, rfp.rfp_id, field);
    return { field, label, at, found, foundAt: found ? isoOrNull(found, rfp.submission_timezone) : null };
  });
}

/**
 * D-382. The award the read found: the buyer's own words when they name a day or a month ("December 2026"), else the
 * read's form, so Plan says what Fields says. Only while the field's latest row is still the read's.
 */
function foundAward(db: Db, rfp_id: string): string | null {
  const row = db
    .select()
    .from(extracted_fields)
    .where(and(eq(extracted_fields.rfp_id, rfp_id), eq(extracted_fields.field_name, AWARD_FIELD)))
    .orderBy(desc(extracted_fields.created_at))
    .get();
  if (!row || (row.status !== "found" && row.status !== "human_confirmed")) return null;
  const words = row.human_value ?? (row.extracted_value && awardValue(row.extracted_value) ? row.extracted_value : row.normalized_value) ?? row.extracted_value;
  return words?.trim() || null;
}
