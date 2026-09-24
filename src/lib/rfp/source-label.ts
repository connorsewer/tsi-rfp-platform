import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { requirements } from "@/lib/domain/schema";

/**
 * A questionnaire's "1.10" read as the number 1.1 (an older import, or a sheet stored it as a
 * number), so the label reads "1.1" between 1.09 and 1.11. Where a section numbers its items with
 * two digits, a one-digit label in it gets its zero back ("1.1" becomes "1.10"). Everything else
 * is kept. Read-time only: the stored label is left as it was. Pure.
 */
export function restoreLabels(labels: string[]): Map<string, string> {
  const twoDigit = new Set(labels.map((l) => /^(\d+)\.\d{2}$/.exec(l)?.[1]).filter((m): m is string => !!m));
  return new Map(
    labels.map((l) => {
      const m = /^(\d+)\.(\d)$/.exec(l);
      return [l, m && twoDigit.has(m[1]) ? `${l}0` : l] as const;
    }),
  );
}

/** The restored label for any requirement of one RFP; null stays null. */
export function labelFixer(db: Db, rfp_id: string): <T extends string | null>(label: T) => T {
  const labels = db
    .select({ label: requirements.source_label })
    .from(requirements)
    .where(eq(requirements.rfp_id, rfp_id))
    .all()
    .map((r) => r.label)
    .filter((l): l is string => !!l);
  const restored = restoreLabels(labels);
  return <T extends string | null>(label: T) => (label ? ((restored.get(label) ?? label) as T) : label);
}

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/**
 * Questionnaire order by label: "1.2" before "1.10", Section 2 before Section 3, whatever order the
 * sheets were read in. Rows without a label keep their place after the labelled ones. Pure.
 */
export function byLabel<T>(rows: T[], label: (row: T) => string | null, ordinal: (row: T) => number): T[] {
  return [...rows].sort((a, b) => {
    const x = label(a);
    const y = label(b);
    if (x && y) return collator.compare(x, y) || ordinal(a) - ordinal(b);
    if (x || y) return x ? -1 : 1;
    return ordinal(a) - ordinal(b);
  });
}
