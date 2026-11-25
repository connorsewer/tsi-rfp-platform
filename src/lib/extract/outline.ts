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
  /** The RFP's own number: "3.1" under "3" holds even when both read as the same level. */
  source_label?: string | null;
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

export function inDocumentOrder(db: Db, rfp_id: string, opts: { removed?: boolean } = {}) {
  return db
    .select()
    .from(requirements)
    .where(eq(requirements.rfp_id, rfp_id))
    .orderBy(asc(requirements.ordinal), sql`rowid`)
    .all()
    .filter((r) => opts.removed || r.status !== REMOVED_STATUS);
}

/** "3", "3.1" or "1." as its numbers; null for "#70", "A." or no label. */
function outlineNumbers(label: string | null | undefined): string[] | null {
  const m = /^\s*(\d+(?:\.\d+)*)\.?\s*$/.exec(label ?? "");
  return m ? m[1].split(".") : null;
}

/**
 * Whether an open heading still holds the next one although its level says it doesn't (Nikki,
 * FAU 2026-10-16: "3 Provider Credentialing" and "3.1 Initial Credentialing" both read as level 4,
 * so 3.1 closed 3 and 3 went missing from the draft). Its number starts the next one's ("3" over
 * "3.1"), or, when the two don't both carry numbers, it is the row just before with nothing of its
 * own. A heading held only that way holds nothing that way itself, so a run of unnumbered headings
 * at one level nests one deep, not one under the next. Levels still decide everything else:
 * "1. Purpose" under "3.1" stays under it.
 *
 * A numbered heading whose number does not carry on from the numbered heading above it ("2." in a
 * list under "2.2.1") counts a list, not the outline, so it holds nothing by its number: "2.3" after
 * it closes it as its level says (Joana, Maryland 2026-11-25: 2.3 to 2.10 exported a level too deep).
 */
function holds<T extends OutlineRow>(open: T, next: T, adjacent: boolean, heldBeside: ReadonlySet<string>, listNumbered: ReadonlySet<string>): "number" | "beside" | null {
  const a = outlineNumbers(open.source_label);
  const b = outlineNumbers(next.source_label);
  if (a && b) return !listNumbered.has(open.requirement_id) && a.length < b.length && a.every((n, i) => n === b[i]) ? "number" : null;
  return adjacent && levelOf(open) === levelOf(next) && !heldBeside.has(open.requirement_id) ? "beside" : null;
}

/** The deepest Word heading a response writes an RFP heading at; its questions go one deeper. */
const MAX_LEVEL = 5;

function walk<T extends OutlineRow>(rows: T[]) {
  const open: T[] = [];
  const paths = new Map<string, T[]>();
  const levels = new Map<string, number>();
  const heldBeside = new Set<string>();
  const listNumbered = new Set<string>();
  let prev: T | undefined;
  for (const r of rows) {
    if (isHeading(r)) {
      while (open.length) {
        const top = open[open.length - 1];
        if (levelOf(top) < levelOf(r)) break;
        const why = holds(top, r, prev === top, heldBeside, listNumbered);
        if (why === "beside") heldBeside.add(r.requirement_id);
        if (why) break;
        open.pop();
      }
      const own = outlineNumbers(r.source_label);
      const numberedAbove = [...open].reverse().find((h) => outlineNumbers(h.source_label));
      const above = numberedAbove && outlineNumbers(numberedAbove.source_label)!;
      if (own && above && !(above.length < own.length && above.every((n, i) => n === own[i]))) listNumbered.add(r.requirement_id);
      const parent = open.at(-1);
      levels.set(r.requirement_id, Math.min(Math.max(levelOf(r), parent ? levels.get(parent.requirement_id)! + 1 : 1), MAX_LEVEL));
      open.push(r);
    }
    paths.set(r.requirement_id, [...open]);
    prev = r;
  }
  return { paths, levels };
}

/**
 * For each row, the headings it sits under, outermost first. A heading's own path ends with
 * itself. A heading closes every open heading at its level or deeper, unless that one holds it.
 */
export function headingPaths<T extends OutlineRow>(rows: T[]): Map<string, T[]> {
  return walk(rows).paths;
}

/**
 * Each heading's level in the response: its own, or one under the heading that holds it when that
 * one is at the same level or deeper (so "3" at level 4 over "3.1" at level 4 makes 3.1 level 5).
 */
export function headingLevels<T extends OutlineRow>(rows: T[]): Map<string, number> {
  return walk(rows).levels;
}

/** D-261: how a heading prints; a heading missing from the map prints as it always has, in the table of contents. */
export type PrintOf = (id: string) => "contents" | "inside" | "hidden";

/**
 * D-261. The outline a response prints: each row's path with the headings that don't print taken out,
 * and each printed heading's Word level, one up for every heading above it that doesn't print, so a
 * response with no setting prints exactly as before. `inside` holds the headings that print inside the
 * response only, with their TSI Heading level: one under the nearest one above, or 1 under a heading in the
 * table of contents, at most 3.
 */
export function printedOutline<T extends OutlineRow>(rows: T[], print: PrintOf): { paths: Map<string, T[]>; levels: Map<string, number>; inside: Map<string, number> } {
  const { paths: all, levels: base } = walk(rows);
  const paths = new Map<string, T[]>();
  const levels = new Map<string, number>();
  const inside = new Map<string, number>();
  for (const r of rows) {
    const path = all.get(r.requirement_id) ?? [];
    paths.set(r.requirement_id, path.filter((h) => print(h.requirement_id) !== "hidden"));
    if (!isHeading(r) || print(r.requirement_id) === "hidden") continue;
    const above = path.slice(0, -1);
    const skipped = above.filter((h) => print(h.requirement_id) === "hidden").length;
    levels.set(r.requirement_id, Math.max((base.get(r.requirement_id) ?? levelOf(r)) - skipped, 1));
    if (print(r.requirement_id) === "inside") {
      const parent = [...above].reverse().find((h) => print(h.requirement_id) !== "hidden");
      inside.set(r.requirement_id, Math.min(parent ? (inside.get(parent.requirement_id) ?? 0) + 1 : 1, 3));
    }
  }
  return { paths, levels, inside };
}

/**
 * The Word heading level a question takes: one below the heading it sits under. With no heading
 * above it, level 2, as every question was before headings existed. `levels` is `headingLevels`;
 * without it the stored levels count.
 */
export function questionLevel<T extends OutlineRow>(path: T[], levels?: ReadonlyMap<string, number>): number {
  const under = path.at(-1);
  return Math.min((under ? (levels?.get(under.requirement_id) ?? levelOf(under)) : 1) + 1, MAX_LEVEL + 1);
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

/** Kept here for the callers that read it from the outline; it lives apart so the page can name a heading the same way. */
export { headingPathLine, headingWords, printedHeading, withoutTrailingColon } from "./heading-words";
