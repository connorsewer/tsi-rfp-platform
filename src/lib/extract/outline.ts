import { and, asc, eq, ne, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { requirements } from "@/lib/domain/schema";

/**
 * D-174. The RFP's own outline: headings at four levels (D-178), in the order the RFP reads, so the
 * response can be organized the way the buyer wrote it.
 *
 * Document order is `ordinal`, then the order rows were written (a last guard: each row has its own
 * ordinal). D-429: every page reads this order, and a row a person adds or splits off takes its own
 * ordinal right where it goes (`./place`).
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
  /** D-587: who set the heading's level. A person's level beats every guess below. */
  heading_level_by?: string | null;
}

export const isHeading = (r: { kind: string }) => r.kind === "heading";

/** D-587: a heading whose level a person set or confirmed. */
const levelSetByPerson = (r: OutlineRow) => isHeading(r) && !!r.heading_level_by;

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
 * A heading's place in a run of siblings, read from what the RFP itself wrote.
 *
 * - The RFP's number with two parts or more: "2.4" is in the run "2.x" after "2.3". Its first parts
 *   name the heading that holds the run, so the run can't be mistaken for anything else.
 * - Words that open with a sequence word and a mark: "Tab C – Past Work", "Section 4", "Attachment B:",
 *   "Part II". "Tab I" and "Tab J" are in the run "tab", ordered by the mark (letters, Roman or plain numbers).
 *
 * One-part numbers ("1.", "2.") are left to `holds`: they are as often a list inside a section as the
 * RFP's own top sections.
 */
interface Series {
  key: string;
  /** Where the heading falls in its run. Only a later mark joins a run ("2.4" after "2.3", "Tab J" after "Tab I"); a repeat or a smaller one starts again. A number run allows any gap; a word run allows a step of at most MAX_STEP. */
  at: number;
}

const SEQUENCE_WORDS = new Set(["tab", "section", "part", "attachment", "exhibit", "appendix", "volume", "article", "chapter", "schedule", "phase", "lot", "book", "annex"]);
/** The furthest a word run's next mark may be from its last one: "Section 4" after "Section 3", never "Section 508" after it. */
const MAX_STEP = 5;

/** A sequence word, then its mark in capitals or digits, then a dash, colon, stop, bracket, the end or more words; "Section 2.3" is not "Section 2". */
const SEQUENCE_HEADING = /^\s*([A-Za-z]+)\s+([A-Z]{1,2}|[IVXLC]{2,6}|\d+)(?=\s*(?:[-–—:)]|\.(?!\d))|\s*$|\s+[^\s\d])/;
const ROMAN: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100 };

function romanValue(s: string): number | null {
  if (!/^[IVXLC]+$/.test(s)) return null;
  let n = 0;
  for (let i = 0; i < s.length; i++) n += ROMAN[s[i]] < (ROMAN[s[i + 1]] ?? 0) ? -ROMAN[s[i]] : ROMAN[s[i]];
  return n;
}

const letterValue = (mark: string) => [...mark].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);

/** The runs a heading may belong to: one, or two for a mark that reads as a letter and as a Roman number ("Part I" before "Part II", "Tab I" before "Tab J"). */
function seriesOf(r: OutlineRow): Series[] {
  const numbers = outlineNumbers(r.source_label);
  if (numbers && numbers.length >= 2) return [{ key: `n:${numbers.slice(0, -1).join(".")}`, at: Number(numbers.at(-1)) }];
  const m = SEQUENCE_HEADING.exec(r.requirement_text);
  if (!m || !SEQUENCE_WORDS.has(m[1].toLowerCase())) return [];
  const word = m[1].toLowerCase();
  const mark = m[2];
  if (/^\d+$/.test(mark)) return [{ key: `w:${word}:n`, at: Number(mark) }];
  const roman = romanValue(mark);
  const runs: Series[] = [];
  // Two-letter marks ("AA", "AB") are their own run, so "Section IT Requirements" never continues "Section A".
  if (mark.length <= 2 && /^[A-Z]+$/.test(mark)) runs.push({ key: `w:${word}:${mark.length === 1 ? "a" : "aa"}`, at: letterValue(mark) });
  if (roman !== null) runs.push({ key: `w:${word}:r`, at: roman });
  return runs;
}

/**
 * Whether an open heading still holds the next one although its level says it doesn't ("3 Provider
 * Credentialing" and "3.1 Initial Credentialing" both read as level 4, so 3.1 closed 3 and 3 went
 * missing from the draft). Its number starts the next one's ("3" over
 * "3.1"), or, when the two don't both carry numbers, it is the row just before with nothing of its
 * own. A heading held only that way holds nothing that way itself, so a run of unnumbered headings
 * at one level nests one deep, not one under the next. Levels still decide everything else:
 * "1. Purpose" under "3.1" stays under it.
 *
 * A one-part number that does not carry on from the numbered heading above it ("2." in a list under
 * "2.2.1") counts a list, not the outline, so it holds nothing by its number: "2.3" after it closes
 * it as its level says, rather than exporting 2.3 to 2.10 a level too deep.
 *
 * Two headings in one run of siblings (`seriesOf`) never hold each other: `walk` places the later one
 * beside the earlier before this is asked.
 */
function holds<T extends OutlineRow>(open: T, next: T, adjacent: boolean, heldBeside: ReadonlySet<string>, listNumbered: ReadonlySet<string>, level: (r: T) => number): "number" | "beside" | null {
  const a = outlineNumbers(open.source_label);
  const b = outlineNumbers(next.source_label);
  if (a && b) return !listNumbered.has(open.requirement_id) && a.length < b.length && a.every((n, i) => n === b[i]) ? "number" : null;
  return adjacent && level(open) === level(next) && !heldBeside.has(open.requirement_id) ? "beside" : null;
}

/** How many parts of `numbers` the deepest outline heading in `rows` holds by its number ("1.1" holds 2 of "1.1.2"); 0 for none. */
function deepestHolder(rows: readonly OutlineRow[], numbers: string[], listNumbered: ReadonlySet<string>): number {
  let most = 0;
  for (const h of rows) {
    const a = outlineNumbers(h.source_label);
    if (a && !listNumbered.has(h.requirement_id) && a.length < numbers.length && a.every((n, i) => n === numbers[i])) most = Math.max(most, a.length);
  }
  return most;
}

/**
 * D-608. What the rows after a one-part number say it is:
 * - "list" when the same number comes again ("2." then "2"), a later number goes back to an earlier section
 *   ("2." then "1.2"), or the first numbered heading under it carries on a section already read ("1." then
 *   "1.2" after "1.1");
 * - "outline" when that heading starts a section under it ("2" then "2.1").
 * Neither: the walk decides from what came before.
 */
function oneNumberReads(rows: readonly OutlineRow[]): Map<string, "list" | "outline"> {
  const headings = rows.filter(isHeading);
  const numbers = headings.map((h) => outlineNumbers(h.source_label));
  // Forward: for each heading of two parts or more, whether it carries on a section read before it ("2.3"
  // after "2.2", "2.2.4" under a "2.2" already read), and where the last one-part heading of its first number was.
  const carries = new Map<number, boolean>();
  const lastOneOf = new Map<number, number>();
  const sections = new Set<string>();
  const lastOne = new Map<string, number>();
  numbers.forEach((n, i) => {
    if (!n) return;
    if (n.length === 1) return void lastOne.set(n[0], i);
    carries.set(i, n.length > 2 ? sections.has(`${n[0]}.${n[1]}`) : Number(n[1]) > 1 && sections.has(`${n[0]}.${Number(n[1]) - 1}`));
    lastOneOf.set(i, lastOne.get(n[0]) ?? -1);
    sections.add(`${n[0]}.${n[1]}`);
  });
  // Backward: for each one-part heading, the next heading with the same number and the next of two parts or more.
  const out = new Map<string, "list" | "outline">();
  const nextSame = new Map<string, number>();
  let nextDeeper = Infinity;
  for (let i = headings.length - 1; i >= 0; i--) {
    const own = numbers[i];
    if (!own) continue;
    if (own.length > 1) {
      nextDeeper = i;
      continue;
    }
    const same = nextSame.get(own[0]) ?? Infinity;
    nextSame.set(own[0], i);
    if (same < nextDeeper) out.set(headings[i].requirement_id, "list");
    if (same < nextDeeper || nextDeeper === Infinity) continue;
    const n = numbers[nextDeeper]!;
    // An outline never goes back to an earlier section: "2." then "1.2" was a list.
    if (Number(n[0]) < Number(own[0])) out.set(headings[i].requirement_id, "list");
    // A one-part heading in between holds it ("2", "3", "3.1"): it says nothing about this one.
    else if (lastOneOf.get(nextDeeper)! > i) continue;
    // "2.1" starts a section under "2"; "2.3" after "2.2", or "2.2.4" under a "2.2" already read, carries one on.
    else out.set(headings[i].requirement_id, n[0] !== own[0] || carries.get(nextDeeper) ? "list" : "outline");
  }
  return out;
}

/** The deepest Word heading a response writes an RFP heading at; its questions go one deeper. */
const MAX_LEVEL = 5;

const ROOT = "";

/**
 * The one place an RFP's headings are nested, for every export and every page that shows a heading path.
 *
 * Siblings first: a heading in the same run as a heading already placed (`seriesOf`: "Tab J" after
 * "Tab I", "2.4" after "2.3") goes beside it, under the same heading and at the same level, whatever
 * the two stored levels say and whatever sits under the first one. A heading of another kind placed
 * beside the first one in between breaks the run. Its own stored level is read as its
 * sibling's from then on, so the headings under it nest as they would under the sibling.
 *
 * Every other heading closes the open headings at its level or deeper, unless one holds it (`holds`).
 *
 * D-587: a heading whose level a person set is placed by that level before anything else: no run, no
 * number and no "beside" guess holds it, so a "3.2" a person set to level 1 never prints at level 2 under
 * an empty "3".
 */
function walk<T extends OutlineRow>(rows: T[]) {
  const open: T[] = [];
  const paths = new Map<string, T[]>();
  const levels = new Map<string, number>();
  const stored = new Map<string, number>();
  const heldBeside = new Set<string>();
  const listNumbered = new Set<string>();
  /** The last heading of each run, by the heading that holds the run (ROOT at the top). */
  const lastInRun = new Map<string, { row: T; at: number }>();
  /** The last heading placed directly under each heading (ROOT at the top). */
  const lastChild = new Map<string, T>();
  const level = (r: T) => stored.get(r.requirement_id) ?? levelOf(r);
  /** The last one-part number of the RFP's own outline ("3"), never a list's. */
  let lastTop: number | null = null;
  /** D-608: the headings open before a list closed them, while nothing but the list has come since. */
  let suspended: T[] | null = null;
  const reads = oneNumberReads(rows);
  let prev: T | undefined;
  for (const r of rows) {
    if (isHeading(r)) {
      const series = seriesOf(r);
      const set = levelSetByPerson(r);
      const own = outlineNumbers(r.source_label);
      // D-608: a list closes sections only by the levels a read guessed; a later number the closed sections
      // hold ("1.2" under "1") opens them again, so a list never takes the next section.
      if (suspended && !set && own && own.length >= 2 && deepestHolder(suspended, own, listNumbered) > deepestHolder(open, own, listNumbered)) open.splice(0, open.length, ...suspended);
      const before = [...open];
      let sibling: T | undefined;
      for (const run of set ? [] : series) {
        // A number names its own holder, so the nearest run wins ("3.2" beside "3.1" under "3", not an
        // earlier "3.1" elsewhere). A word run is searched from the outside in, so "Tab G" closes the
        // lists and sub-sections inside Tab F.
        const depths = [...Array(open.length + 1).keys()];
        for (const depth of run.key.startsWith("n:") ? depths.reverse() : depths) {
          const holder = depth === 0 ? ROOT : open[depth - 1].requirement_id;
          const last = lastInRun.get(`${holder}|${run.key}`);
          // Another heading placed under the same holder since then breaks the run: an "Attachment" heading right
          // after an empty "Exhibit" is that exhibit's title, not a sibling of the attachments before the exhibits.
          if (!last || run.at <= last.at || lastChild.get(holder) !== last.row) continue;
          if (run.key.startsWith("w:") && run.at - last.at > MAX_STEP) continue;
          // The cut may close only what sits inside the sibling or deeper than it; a heading that really holds this one stays.
          const sib = last.row;
          if (open.slice(depth).some((o) => o !== sib && !paths.get(o.requirement_id)?.includes(sib) && levels.get(o.requirement_id)! <= levels.get(sib.requirement_id)!)) continue;
          // The sibling is open under that holder, or was closed by a heading deeper than the holder.
          sibling = last.row;
          open.length = depth;
          break;
        }
        if (sibling) break;
      }
      if (sibling) {
        stored.set(r.requirement_id, level(sibling));
        levels.set(r.requirement_id, levels.get(sibling.requirement_id)!);
      } else {
        while (open.length) {
          const top = open[open.length - 1];
          if (level(top) < level(r)) break;
          const why = set ? null : holds(top, r, prev === top, heldBeside, listNumbered, level);
          if (why === "beside") heldBeside.add(r.requirement_id);
          if (why) break;
          open.pop();
        }
        const numberedAbove = [...open].reverse().find((h) => outlineNumbers(h.source_label));
        const above = numberedAbove && outlineNumbers(numberedAbove.source_label)!;
        // D-608: what follows settles a one-part number first. Otherwise it counts a list when it does not carry
        // on from the numbered heading above it, or when it goes back (at or below the outline's last top
        // number, inside a section) after levels closed every heading above it. The outline's next top number
        // ("3" after "2") stays the outline's.
        const k = own?.length === 1 ? Number(own[0]) : null;
        const read = reads.get(r.requirement_id);
        const listed =
          k !== null &&
          (read
            ? read === "list"
            : k !== (lastTop ?? -2) + 1 &&
              ((above && !(above.length < own!.length && above.every((n, i) => n === own![i]))) ||
                (lastTop !== null && k <= lastTop && (suspended !== null || before.some((h) => outlineNumbers(h.source_label) && !listNumbered.has(h.requirement_id))))));
        if (listed) listNumbered.add(r.requirement_id);
        const parent = open.at(-1);
        levels.set(r.requirement_id, Math.min(Math.max(level(r), parent ? levels.get(parent.requirement_id)! + 1 : 1), MAX_LEVEL));
      }
      if (listNumbered.has(r.requirement_id)) {
        if (!suspended && before.some((h) => outlineNumbers(h.source_label) && !open.includes(h))) suspended = before;
      } else {
        suspended = null;
        if (own?.length === 1) lastTop = Number(own[0]);
      }
      const holder = open.at(-1)?.requirement_id ?? ROOT;
      for (const run of series) lastInRun.set(`${holder}|${run.key}`, { row: r, at: run.at });
      lastChild.set(holder, r);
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
