import { createHash } from "node:crypto";
import { eq, max } from "drizzle-orm";
import type BetterSqlite3 from "better-sqlite3";
import type { Db } from "@/lib/domain/db";
import { document_reads } from "@/lib/domain/schema";
import { fileOfRows } from "./list-confirm";
import { headingPaths, isHeading, type inDocumentOrder } from "./outline";
import { nameRows, restoredLabels, type RowName } from "./row-name";

type Row = ReturnType<typeof inDocumentOrder>[number];

export interface OutlineHeld {
  fileOf: ReadonlyMap<string, string | null>;
  restored: ReadonlyMap<string, string>;
  names: ReadonlyMap<string, RowName>;
  pathIds: ReadonlyMap<string, readonly string[]>;
}

// Speed: kept while each row's place, kind, level, label, status, passages, citations, heading words and the files' last cut stay the same.
export function outlineHeld(db: Db, rfp_id: string, rows: readonly Row[]): OutlineHeld {
  const key = outlineKey(db, rfp_id, rows);
  const byRfp = heldOn(db);
  const hit = byRfp.get(rfp_id);
  if (hit?.key === key) {
    byRfp.delete(rfp_id);
    byRfp.set(rfp_id, hit);
    return hit.value;
  }
  const fileOf = fileOfRows(db, rfp_id, rows);
  const paths = headingPaths([...rows]);
  const value: OutlineHeld = {
    fileOf,
    restored: restoredLabels(rows, fileOf),
    names: nameRows(rows, fileOf),
    pathIds: new Map([...paths].map(([id, path]) => [id, path.map((h) => h.requirement_id)] as const)),
  };
  byRfp.delete(rfp_id);
  byRfp.set(rfp_id, { key, value });
  if (byRfp.size > RFPS_KEPT) byRfp.delete(byRfp.keys().next().value!);
  return value;
}

const RFPS_KEPT = 6;

function outlineKey(db: Db, rfp_id: string, rows: readonly Row[]): string {
  const cut = db.select({ at: max(document_reads.read_at) }).from(document_reads).where(eq(document_reads.rfp_id, rfp_id)).get()?.at ?? "";
  const h = createHash("sha1").update(cut);
  for (const r of rows)
    h.update(
      [r.requirement_id, r.ordinal, r.kind, r.heading_level ?? "", r.heading_level_by ?? "", r.source_label ?? "", r.status, (r.passage_ids ?? []).join(","), r.source_reference_ids.join(","), isHeading(r) ? r.requirement_text : ""].join("\u0001") + "\u0002",
    );
  return h.digest("base64");
}

const held = new WeakMap<BetterSqlite3.Database, Map<string, { key: string; value: OutlineHeld }>>();
function heldOn(db: Db) {
  const c = (db as unknown as { $client: BetterSqlite3.Database }).$client;
  let byRfp = held.get(c);
  if (!byRfp) held.set(c, (byRfp = new Map()));
  return byRfp;
}
