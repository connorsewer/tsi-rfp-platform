import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { extracted_fields } from "@/lib/domain/schema";

/**
 * D-485. A field's current value, read once. Pages, the Ask views and the AI's inputs all take it
 * from here, so a field never reads one way on the Overview and another on Start.
 *
 * - The value: the person's, else the tidied one, else the words the read found.
 * - A page states it as a fact only when the field is settled: found, or confirmed by a person.
 *   An ambiguous, conflicting or missing field waits on Fields, where a person settles it.
 * - A reader that passes the status along with the value (the AI's decision inputs), shows the
 *   package's words as a suggestion, or only borrows the source's clock (the deadline) may read
 *   an unsettled row. It still reads the value from here.
 */

type Row = typeof extracted_fields.$inferSelect;
type ValueParts = Pick<Row, "human_value" | "normalized_value" | "extracted_value">;

export const SETTLED_FIELD_STATUSES = ["found", "human_confirmed"] as const;

export const isSettledField = (status: string | null | undefined): boolean => (SETTLED_FIELD_STATUSES as readonly string[]).includes(status ?? "");

/** The person's value, else the tidied value, else the words the read found. */
export const valueOf = (f: ValueParts | null | undefined): string | null => (f ? (f.human_value ?? f.normalized_value ?? f.extracted_value ?? null) : null);

/**
 * The field as the buyer wrote it, the person's value first. For the buyer's own words (D-117):
 * the tidied value of a long field is a shortened copy, so the read words come before it.
 */
export const wordsOf = (f: ValueParts | null | undefined): string | null => (f ? (f.human_value ?? f.extracted_value ?? f.normalized_value ?? null) : null);

/** The value a page may state as a fact: a settled field's value, else nothing. */
export const settledValue = (f: (ValueParts & Pick<Row, "status">) | null | undefined): string | null => (f && isSettledField(f.status) ? valueOf(f) : null);

/** The same value in SQL, for a reader that reads many RFPs at once. Columns of `extracted_fields`. */
export const VALUE_SQL = "coalesce(human_value, normalized_value, extracted_value)";

/**
 * The row order in SQL, ascending, so the LAST row per RFP and field is the one `fieldRow` picks: the
 * confirmed row, else the newest. A reader that keeps the last row it sees per key reads the same row.
 */
export const LAST_ROW_WINS_SQL = "(status = 'human_confirmed'), created_at";

/**
 * A field's row: the one a person confirmed, else the newest. Extraction replaces every row a person
 * did not settle (metadata.ts), so there is usually one; this says which wins if there are more.
 */
export function fieldRow(db: Db, rfp_id: string, field_name: string): Row | null {
  return pick(db.select().from(extracted_fields).where(and(eq(extracted_fields.rfp_id, rfp_id), eq(extracted_fields.field_name, field_name))).orderBy(desc(extracted_fields.created_at)).all());
}

/** Several fields' rows at once, by field name, chosen the same way as `fieldRow`. */
export function fieldRows(db: Db, rfp_id: string, names: readonly string[]): Map<string, Row> {
  if (names.length === 0) return new Map();
  return byField(db.select().from(extracted_fields).where(and(eq(extracted_fields.rfp_id, rfp_id), inArray(extracted_fields.field_name, [...names]))).all());
}

/** Rows a reader already holds, one per field name, chosen the same way as `fieldRow`. */
export function byField(rows: readonly Row[]): Map<string, Row> {
  const newestFirst = [...rows].sort((a, b) => b.created_at.localeCompare(a.created_at));
  const out = new Map<string, Row>();
  for (const name of new Set(newestFirst.map((r) => r.field_name))) out.set(name, pick(newestFirst.filter((r) => r.field_name === name))!);
  return out;
}

/** A settled field's value, else nothing. */
export const settledField = (db: Db, rfp_id: string, field_name: string): string | null => settledValue(fieldRow(db, rfp_id, field_name));

function pick(newestFirst: Row[]): Row | null {
  return newestFirst.find((r) => r.status === "human_confirmed") ?? newestFirst[0] ?? null;
}
