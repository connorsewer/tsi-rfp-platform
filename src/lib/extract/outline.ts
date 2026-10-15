import { and, asc, eq, ne, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { requirements } from "@/lib/domain/schema";

/**
 * D-174. The RFP's own outline: headings at four levels (D-178), in the order the RFP reads, so the
 * response can be organized the way the buyer wrote it.
 *
 * Document order is `ordinal`, then the order rows were written. A heading a person inserts
 * takes the ordinal of the row above it and so lands just after that row, without renumbering
 * anything: "#70" stays "#70".
 */

export const HEADING_LEVELS = [1, 2, 3, 4] as const;
export type HeadingLevel = (typeof HEADING_LEVELS)[number];

/** The status a removed requirement carries (src/lib/extract/edit.ts). Nothing else sets it. */
export const REMOVED_STATUS = "not_applicable";

export interface OutlineRow {
  requirement_id: string;
  kind: string;
  heading_level: number | null;
  requirement_text: string;
}

export const isHeading = (r: { kind: string }) => r.kind === "heading";

/** A stored level, kept to 1-4; a heading with none reads as level 1. */
export const levelOf = (r: { heading_level: number | null }): HeadingLevel => ((HEADING_LEVELS as readonly number[]).includes(r.heading_level ?? 0) ? (r.heading_level as HeadingLevel) : 1);

/** How many requirements an RFP has, as every count of them reads: kept rows, headings left out. */
export function requirementCount(db: Db, rfp_id: string): number {
  return (
    db
      .select({ n: sql<number>`count(*)` })
      .from(requirements)
      .where(and(eq(requirements.rfp_id, rfp_id), ne(requirements.status, REMOVED_STATUS), ne(requirements.kind, "heading")))
      .get()?.n ?? 0
  );
}

export function inDocumentOrder(db: Db, rfp_id: string) {
  return db
    .select()
    .from(requirements)
    .where(eq(requirements.rfp_id, rfp_id))
    .orderBy(asc(requirements.ordinal), sql`rowid`)
    .all()
    .filter((r) => r.status !== REMOVED_STATUS);
}

/**
 * For each row, the headings it sits under, outermost first. A heading's own path ends with
 * itself. A heading closes every open heading at its level or deeper.
 */
export function headingPaths<T extends OutlineRow>(rows: T[]): Map<string, T[]> {
  const open: T[] = [];
  const paths = new Map<string, T[]>();
  for (const r of rows) {
    if (isHeading(r)) {
      while (open.length && levelOf(open[open.length - 1]) >= levelOf(r)) open.pop();
      open.push(r);
    }
    paths.set(r.requirement_id, [...open]);
  }
  return paths;
}

/**
 * The Word heading level a question takes: one below the heading it sits under, at most 5.
 * With no heading above it, level 2, as every question was before headings existed.
 */
export function questionLevel<T extends OutlineRow>(path: T[]): number {
  const under = path.at(-1);
  return Math.min((under ? levelOf(under) : 1) + 1, 5);
}

/**
 * The headings to write before `row` in a response that leaves some rows out: the ones on its
 * path not written yet. `written` is updated. Pure apart from `written`.
 */
export function headingsToWrite<T extends OutlineRow>(path: T[], written: Set<string>): T[] {
  const out = path.filter((h) => !written.has(h.requirement_id));
  for (const h of out) written.add(h.requirement_id);
  return out;
}

/** "3.2.1", "#70" or "Q 12" as numbers to compare, or null when it holds none. */
function labelNumbers(label: string | null | undefined): number[] | null {
  const parts = (label ?? "").match(/\d+/g);
  return parts ? parts.map(Number) : null;
}

const compareNumbers = (a: number[], b: number[]) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? -1) - (b[i] ?? -1);
    if (d) return d;
  }
  return 0;
};

/**
 * Where a row added with a number goes:
 * after the last numbered row whose number comes before it, so "70" lands between #69 and today's
 * #70. `{ first: true }` when every numbered row comes after it; null when the label has no number
 * or no row has one, and the row goes at the end. Rows in document order.
 */
export function placeForLabel<T extends { requirement_id: string; source_label: string | null }>(rows: T[], label: string | null | undefined): { after: string } | { first: true } | null {
  const mine = labelNumbers(label);
  if (!mine) return null;
  const numbered = rows.filter((r) => labelNumbers(r.source_label));
  if (!numbered.length) return null;
  let after: string | null = null;
  for (const r of rows) {
    const theirs = labelNumbers(r.source_label);
    if (theirs && compareNumbers(theirs, mine) >= 0) break;
    after = r.requirement_id;
  }
  return after ? { after } : { first: true };
}

/**
 * When the RFP numbers none of its rows, "#70" or "70" means the row that reads #70 now (#n is
 * ordinal + 1): its index in `rows`, for a new row to go in front of it, or rows.length past the
 * last. Null when a question carries the RFP's own number or the label is not a bare number. Rows in document order.
 */
export function positionFor<T extends { source_label: string | null; ordinal: number; kind: string }>(rows: T[], label: string | null | undefined): number | null {
  if (rows.some((r) => r.source_label && !isHeading(r))) return null;
  const m = /^\s*#?\s*(\d+)\s*$/.exec(label ?? "");
  if (!m) return null;
  const i = rows.findIndex((r) => !isHeading(r) && r.ordinal + 1 >= Number(m[1]));
  return i < 0 ? rows.length : i;
}
