import { asc, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { keptAtOutline } from "@/lib/domain/revisions";
import { requirements } from "@/lib/domain/schema";
import type { Tx } from "@/lib/domain/tx";
import { headingPaths, REMOVED_STATUS } from "./outline";
import { rowFiles } from "./row-file";

/**
 * D-656. An RFP's outline, kept until it changes. The modules that own names, labels, sections and section gates
 * keep them the same way, from these rows. Every caller shares the values, so none may change them.
 */
type Reader = Db | Tx;

const COLUMNS = {
  requirement_id: requirements.requirement_id,
  ordinal: requirements.ordinal,
  kind: requirements.kind,
  heading_level: requirements.heading_level,
  heading_level_by: requirements.heading_level_by,
  source_label: requirements.source_label,
  status: requirements.status,
  // Only a heading's words: the others would stay in memory for nothing.
  requirement_text: sql<string>`case when ${requirements.kind} = 'heading' then ${requirements.requirement_text} else '' end`,
  passage_ids: requirements.passage_ids,
  source_reference_ids: requirements.source_reference_ids,
};

/** Every row of the RFP in document order, removed ones too. A row that is not a heading has no words here. */
const allRows = (db: Reader, rfp_id: string) =>
  db.select(COLUMNS).from(requirements).where(eq(requirements.rfp_id, rfp_id)).orderBy(asc(requirements.ordinal), sql`rowid`).all();
export type OutlineRows = readonly Readonly<ReturnType<typeof allRows>[number]>[];
export const outlineRows = (db: Reader, rfp_id: string): OutlineRows => keptAtOutline(db, "rows", rfp_id, () => allRows(db, rfp_id));

export const liveRows = (rows: OutlineRows): OutlineRows => rows.filter((r) => r.status !== REMOVED_STATUS);

export const outlineFiles = (db: Reader, rfp_id: string, rows?: OutlineRows): ReadonlyMap<string, string | null> =>
  keptAtOutline(db, "files", rfp_id, () => rowFiles(db as Db, liveRows(rows ?? outlineRows(db, rfp_id))));

/** The ids of the headings each live row sits under (`headingPaths`), outermost first; a heading's own path ends with itself. */
export const outlinePaths = (db: Reader, rfp_id: string, rows?: OutlineRows): ReadonlyMap<string, readonly string[]> =>
  keptAtOutline(db, "paths", rfp_id, () => {
    const paths = headingPaths([...liveRows(rows ?? outlineRows(db, rfp_id))]);
    return new Map([...paths].map(([id, path]) => [id, path.map((h) => h.requirement_id)] as const));
  });
