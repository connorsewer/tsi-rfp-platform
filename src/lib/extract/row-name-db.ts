import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { requirements } from "@/lib/domain/schema";
import { labelFixer } from "@/lib/rfp/source-label";
import { inDocumentOrder } from "./outline";
import { rowNames } from "./row-name";

/** D-433 names (src/lib/extract/row-name.ts) read from the database. */

/** One RFP's names, as its pages show them. */
export function rowNamesFor(db: Db, rfp_id: string): Map<string, string> {
  return rowNames(inDocumentOrder(db, rfp_id), labelFixer(db, rfp_id));
}

/**
 * Names for rows of any RFPs, read once per RFP. A removed row keeps the name it would have had
 * where it sat, so a message about it still says which one it was.
 */
export function rowNamesOf(db: Db, requirement_ids: readonly string[]): Map<string, string> {
  if (!requirement_ids.length) return new Map();
  const want = new Set(requirement_ids);
  const rfps = new Set<string>();
  for (const id of want) {
    const r = db.select({ rfp_id: requirements.rfp_id }).from(requirements).where(eq(requirements.requirement_id, id)).get();
    if (r) rfps.add(r.rfp_id);
  }
  const out = new Map<string, string>();
  for (const rfp_id of rfps) {
    const live = rowNamesFor(db, rfp_id);
    const all = rowNames(inDocumentOrder(db, rfp_id, { removed: true }), labelFixer(db, rfp_id));
    for (const id of want) {
      const n = live.get(id) ?? all.get(id);
      if (n) out.set(id, n);
    }
  }
  return out;
}

/** One row's name; null for a row that is not there or an unnumbered heading. */
export function rowNameOf(db: Db, requirement_id: string): string | null {
  return rowNamesOf(db, [requirement_id]).get(requirement_id) ?? null;
}

export interface RowLike {
  requirement_id: string;
  source_label: string | null;
  ordinal: number;
}

/**
 * Names one RFP's rows, read once: for a message or a list that names several rows. A row the
 * names do not cover (an unnumbered heading) falls back to its text's place, as before.
 */
export function namer(db: Db, rfp_id: string): (r: RowLike) => string {
  const fix = labelFixer(db, rfp_id);
  const live = rowNames(inDocumentOrder(db, rfp_id), fix);
  let all: Map<string, string> | null = null;
  return (r) => {
    const n = live.get(r.requirement_id);
    if (n) return n;
    all ??= rowNames(inDocumentOrder(db, rfp_id, { removed: true }), fix);
    return all.get(r.requirement_id) ?? fix(r.source_label) ?? `#${r.ordinal + 1}`;
  };
}

/** One row's name, for a message about one row (reads its RFP once). */
export const rowName = (db: Db, r: RowLike & { rfp_id: string }) => namer(db, r.rfp_id)(r);

/**
 * Names rows of any RFPs as they are asked for, reading each RFP once: for a list that spans RFPs
 * (Library, Insights). Null for a row that is not there.
 */
export function lazyRowNames(db: Db): (requirement_id: string) => string | null {
  const byRfp = new Map<string, Map<string, string>>();
  return (id) => {
    const r = db.select({ rfp_id: requirements.rfp_id }).from(requirements).where(eq(requirements.requirement_id, id)).get();
    if (!r) return null;
    let names = byRfp.get(r.rfp_id);
    if (!names) byRfp.set(r.rfp_id, (names = rowNamesForAll(db, r.rfp_id)));
    return names.get(id) ?? null;
  };
}

/** Live rows first, then a removed row's name where it sat. */
function rowNamesForAll(db: Db, rfp_id: string): Map<string, string> {
  const fix = labelFixer(db, rfp_id);
  const all = rowNames(inDocumentOrder(db, rfp_id, { removed: true }), fix);
  for (const [id, n] of rowNames(inDocumentOrder(db, rfp_id), fix)) all.set(id, n);
  return all;
}
