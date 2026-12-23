import { eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { document_passages } from "@/lib/domain/schema";
import type { PassageOcr } from "@/lib/ingest/passages/types";

export interface PassageFacts {
  /** The passages the rows name that are still in their file's current read. */
  found: ReadonlySet<string>;
  /** Those read off a scan, with what the scan said of itself. */
  ocr: ReadonlyMap<string, PassageOcr>;
}

/**
 * One read of the RFP's passages for every row at once, with only the scan part of each style. A passage a row
 * names that is not on this RFP is looked up by id, so the answer is the same as reading every id.
 */
export function passageFacts(db: Db, rfp_id: string, reqs: ReadonlyArray<{ passage_ids?: string[] | null }>): PassageFacts {
  const found = new Set<string>();
  const ocr = new Map<string, PassageOcr>();
  const take = (p: { id: string; ocr: string | null }) => {
    found.add(p.id);
    if (p.ocr) ocr.set(p.id, JSON.parse(p.ocr) as PassageOcr);
  };
  const cols = { id: document_passages.passage_id, ocr: sql<string | null>`json_extract(${document_passages.style}, '$.ocr')` };
  for (const p of db.select(cols).from(document_passages).where(eq(document_passages.rfp_id, rfp_id)).all()) take(p);
  const elsewhere = [...new Set(reqs.flatMap((r) => r.passage_ids ?? []))].filter((id) => !found.has(id));
  for (let k = 0; k < elsewhere.length; k += 500) for (const p of db.select(cols).from(document_passages).where(inArray(document_passages.passage_id, elsewhere.slice(k, k + 500))).all()) take(p);
  return { found, ocr };
}

/** The rows whose passages are all gone from their file's current read (a kept row after Read again cut it differently). */
export function goneOf(reqs: ReadonlyArray<{ requirement_id: string; passage_ids?: string[] | null }>, found: ReadonlySet<string>): Set<string> {
  return new Set(reqs.filter((r) => (r.passage_ids ?? []).length > 0 && !(r.passage_ids ?? []).some((id) => found.has(id))).map((r) => r.requirement_id));
}
