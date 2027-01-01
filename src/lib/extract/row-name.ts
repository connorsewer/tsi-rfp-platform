import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { Tx } from "@/lib/domain/tx";
import { requirements } from "@/lib/domain/schema";
import { keptAtOutline } from "@/lib/domain/revisions";
import { labelFixer, restoreByFile } from "@/lib/rfp/source-label";
import { clipAtWord } from "@/lib/text/clip";
import { rowsAsWords } from "@/lib/text/rich";
import { headingWords } from "./heading-words";
import { outlineFiles, outlineRows } from "./rfp-outline";
import { rowFiles } from "./row-file";
import { headingPaths, isHeading, REMOVED_STATUS } from "./outline";

/**
 * D-585. A row's name, the same everywhere: the Requirements page, a toast, Today, Ask, an export.
 * Made only by `nameRows`, `rowNamer` or `rowName`, so no page builds its own ("#69" where the
 * page shows "#69a", "#12" for a heading).
 */
export type RowName = string & { readonly __brand: "RowName" };

/** D-660. A row as the buyer reads it. Its own brand, so the compiler refuses a `RowName`, which Signet may have made ("#14"). */
export type BuyerRef = string & { readonly __brand: "BuyerRef" };

/** The columns the rules read. A heading's text is read; a question's is not needed. */
export interface NamedRow {
  requirement_id: string;
  kind: string;
  heading_level: number | null;
  source_label: string | null;
  ordinal: number;
  status: string;
  requirement_text: string;
}

/** D-585: a heading's words are clipped at a word to this many characters. */
const TITLE_MAX = 60;
/** D-585: a whole name, parent included, is clipped to this many characters. */
const NAME_MAX = 80;

const clipped = (text: string, max: number) => {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > max ? `${clipAtWord(t, max - 1)}…` : t;
};

/**
 * D-585. Every row of one RFP named by the page's rules, in order:
 * 1. A question with a label: its label, restored ("1.1" back to "1.10" where the section pads).
 * 2. A heading: its label and words ("2.3 Contractor Duties"), or its words alone.
 * 3. A heading with no label whose words repeat in the RFP: ", under" its parent ("General, under 2.3.1 Placement").
 * 4. A question with no label: "#N" by place, and "#69a", "#69b" for rows a person added that share a place.
 * A heading's words are clipped at a word to 60 characters, a whole name to 80. `rows` is every row of
 * the RFP, removed ones too; a removed row with no label is "#N".
 */
/** Which file each row came from (`rowFiles`), so a label is restored within its own file (D-587). */
export type RowFileOf = ReadonlyMap<string, string | null>;

/**
 * The live rows' labels restored as the page shows them, file by file (D-587): "1.1" reads "1.10" where its
 * file numbers 1.01 to 1.09. Removed rows have no say, so a removed "1.10" never keeps a live "1.1" as written.
 */
export function restoredLabels(rows: readonly Pick<NamedRow, "requirement_id" | "source_label" | "status">[], files?: RowFileOf): Map<string, string> {
  const live = rows.filter((r) => r.status !== REMOVED_STATUS && r.source_label);
  return restoreByFile(live.map((r) => ({ label: r.source_label!, file: files?.get(r.requirement_id) ?? null })));
}

export function nameRows(rows: readonly NamedRow[], files?: RowFileOf): Map<string, RowName> {
  const ordered = [...rows].sort((a, b) => a.ordinal - b.ordinal);
  const live = ordered.filter((r) => r.status !== REMOVED_STATUS);
  const restored = restoredLabels(live, files);
  const labelOf = (r: NamedRow) => (r.source_label ? (restored.get(r.source_label) ?? r.source_label) : null);
  const headingOf = (h: NamedRow) => clipped(headingWords(h, labelOf), TITLE_MAX);

  const bare = new Map<string, number>();
  for (const h of live) if (isHeading(h) && !h.source_label) bare.set(headingOf(h), (bare.get(headingOf(h)) ?? 0) + 1);
  const paths = [...bare.values()].some((n) => n > 1) ? headingPaths(live) : new Map<string, NamedRow[]>();

  const repeats = new Map<number, number>();
  const names = new Map<string, RowName>();
  for (const r of ordered) {
    const label = labelOf(r);
    let name: string;
    if (isHeading(r)) {
      name = headingOf(r);
      const parent = !r.source_label && (bare.get(name) ?? 0) > 1 ? paths.get(r.requirement_id)?.filter((h) => h.requirement_id !== r.requirement_id).at(-1) : undefined;
      if (parent) name = `${name}, under ${headingOf(parent)}`;
    } else if (label) {
      name = label;
    } else if (r.status === REMOVED_STATUS) {
      name = `#${r.ordinal + 1}`;
    } else {
      const n = repeats.get(r.ordinal) ?? 0;
      repeats.set(r.ordinal, n + 1);
      name = `#${r.ordinal + 1}${n ? String.fromCharCode(96 + Math.min(n, 26)) : ""}`;
    }
    names.set(r.requirement_id, clipped(name, NAME_MAX) as RowName);
  }
  return names;
}

type Fix = (label: string | null) => string | null;

/** D-660. The RFP's own number for a row, restored; null when the RFP gives it none. */
export const buyerNumber = (row: Pick<NamedRow, "source_label">, fix: Fix) => fix(row.source_label) as BuyerRef | null;

/** D-660. A row for the buyer: its number, a heading's number and words, or a row's own words in quotes. `fix` is the RFP's `labelFixer`. */
export function buyerRef(row: Pick<NamedRow, "kind" | "source_label" | "requirement_text">, fix: Fix): BuyerRef {
  const label = buyerNumber(row, fix);
  if (isHeading(row)) return clipped(headingWords(row, () => label), NAME_MAX) as BuyerRef;
  return (label ?? `“${clipped(rowsAsWords(row.requirement_text).trim().replace(/\s*:+$/, ""), TITLE_MAX)}”`) as BuyerRef;
}

/** A connection or a transaction: names are read inside a write too, as the write sees the rows. */
type Reader = Db | Tx;

const COLUMNS = {
  requirement_id: requirements.requirement_id,
  kind: requirements.kind,
  heading_level: requirements.heading_level,
  source_label: requirements.source_label,
  ordinal: requirements.ordinal,
  status: requirements.status,
  // A question's words are never read for its name, so only a heading's are fetched.
  requirement_text: sql<string>`case when ${requirements.kind} = 'heading' then ${requirements.requirement_text} else '' end`,
  // Where the row came from, for a label restored within its own file (D-587).
  passage_ids: requirements.passage_ids,
  source_reference_ids: requirements.source_reference_ids,
};
type ReadRow = NamedRow & { passage_ids: string[] | null; source_reference_ids: string[] };

/**
 * Each labelled live row's file, read only when a label could be restored at all: a section numbered with a
 * leading zero ("1.01"). Most RFPs have none, so naming their rows reads nothing more.
 */
const labelledOf = (rows: readonly ReadRow[]) => rows.filter((r) => r.source_label && r.status !== REMOVED_STATUS);
const filesMatter = (labelled: readonly ReadRow[]) => labelled.some((r) => /^\d+\.0\d$/.test(r.source_label!));
function filesOf(db: Reader, rows: readonly ReadRow[]): RowFileOf | undefined {
  const labelled = labelledOf(rows);
  return filesMatter(labelled) ? rowFiles(db as Db, labelled) : undefined;
}

/**
 * D-585. One read of the RFP's rows, then any row's name. Every path that names more than one row
 * takes this once and passes it down (Code MUST: never `rowName` in a loop). An id the RFP lacks
 * reads "That row".
 */
export function rowNamer(db: Reader, rfp_id: string): (row: string | { requirement_id: string }) => RowName {
  const names = rowNames(db, rfp_id);
  return (row) => names.get(typeof row === "string" ? row : row.requirement_id) ?? GONE;
}

/** Every row's name in one RFP, by requirement id, removed rows too. Kept until the RFP's outline changes (D-656). Read only. */
export const rowNames = (db: Reader, rfp_id: string): ReadonlyMap<string, RowName> =>
  keptAtOutline(db, "names", rfp_id, () => {
    const rows = outlineRows(db, rfp_id);
    return nameRows(rows, filesMatter(labelledOf(rows)) ? outlineFiles(db, rfp_id, rows) : undefined);
  });

/** The name of a row the RFP no longer has. */
const GONE = "That row" as RowName;

/** D-585. One row's name, for a toast or an undo line; null for a row that isn't there. Reads the RFP's rows once. */
export function rowName(db: Reader, requirement_id: string): RowName | null {
  const r = db.select({ rfp_id: requirements.rfp_id }).from(requirements).where(eq(requirements.requirement_id, requirement_id)).get();
  return r ? rowNamer(db, r.rfp_id)(requirement_id) : null;
}

/**
 * D-585. A namer for rows read one at a time across a run, such as an Undo over many answers: each RFP's rows
 * are read once, the first time one of its rows is named. Null for a row that isn't there.
 */
export function rowNamers(db: Reader): (requirement_id: string) => RowName | null {
  const byRfp = new Map<string, (row: string) => RowName>();
  return (requirement_id) => {
    const r = db.select({ rfp_id: requirements.rfp_id }).from(requirements).where(eq(requirements.requirement_id, requirement_id)).get();
    if (!r) return null;
    let named = byRfp.get(r.rfp_id);
    if (!named) byRfp.set(r.rfp_id, (named = rowNamer(db, r.rfp_id)));
    return named(requirement_id);
  };
}

/**
 * D-585. The names of rows that may come from several RFPs (the Library inbox, carry, Insights):
 * one read of the ids' RFPs and one of their rows, however many ids there are.
 */
export function rowNamesFor(db: Reader, requirement_ids: readonly string[]): Map<string, RowName> {
  const wanted = new Set(requirement_ids);
  const ids = [...wanted];
  if (!ids.length) return new Map();
  const rfps = [...new Set(db.select({ rfp_id: requirements.rfp_id }).from(requirements).where(inArray(requirements.requirement_id, ids)).all().map((r) => r.rfp_id))];
  const rows = db.select({ ...COLUMNS, rfp_id: requirements.rfp_id }).from(requirements).where(inArray(requirements.rfp_id, rfps)).orderBy(asc(requirements.ordinal), sql`rowid`).all();
  const byRfp = Map.groupBy(rows, (r) => r.rfp_id);
  const out = new Map<string, RowName>();
  for (const list of byRfp.values()) for (const [id, name] of nameRows(list, filesOf(db, list))) if (wanted.has(id)) out.set(id, name);
  return out;
}

/** D-660. Some rows of one RFP as the buyer reads them (`buyerRef`), by requirement id. */
export function buyerRefsOf(db: Db, rfp_id: string, requirement_ids: readonly string[]): Map<string, BuyerRef> {
  const ids = [...new Set(requirement_ids)];
  if (!ids.length) return new Map();
  const fix = labelFixer(db, rfp_id);
  const rows = db
    .select({ requirement_id: requirements.requirement_id, kind: requirements.kind, source_label: requirements.source_label, requirement_text: requirements.requirement_text })
    .from(requirements)
    .where(and(eq(requirements.rfp_id, rfp_id), inArray(requirements.requirement_id, ids)))
    .all();
  return new Map(rows.map((r) => [r.requirement_id, buyerRef(r, fix)] as const));
}
