import { asc, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { requirements } from "@/lib/domain/schema";

/**
 * D-173. The RFP's own outline: headings at three levels, in the order the RFP reads, so the
 * response can be organized the way the buyer wrote it (Nikki, WR Berkley, 7 Oct).
 *
 * Document order is `ordinal`, then the order rows were written. A heading a person inserts
 * takes the ordinal of the row above it and so lands just after that row, without renumbering
 * anything: "#70" stays "#70".
 */

export const HEADING_LEVELS = [1, 2, 3] as const;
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

/** A stored level, kept to 1-3; a heading with none reads as level 1. */
export const levelOf = (r: { heading_level: number | null }): HeadingLevel => (r.heading_level === 2 || r.heading_level === 3 ? r.heading_level : 1);

/** Every live row of one RFP, in the order the RFP reads. */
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
 * itself. A heading closes every open heading at its level or deeper. Pure.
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
 * The Word heading level a question takes: one below the heading it sits under, at most 4.
 * With no heading above it, level 2, as every question was before headings existed. Pure.
 */
export function questionLevel<T extends OutlineRow>(path: T[]): number {
  const under = path.at(-1);
  return Math.min((under ? levelOf(under) : 1) + 1, 4);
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
