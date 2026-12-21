import type { Db } from "@/lib/domain/db";
import { contentKey, heldByContent } from "./held-by-content";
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

export function outlineHeld(db: Db, rfp_id: string, rows: readonly Row[]): OutlineHeld {
  const key = contentKey(db, rfp_id, rows, (r) => [r.requirement_id, r.ordinal, r.kind, r.heading_level ?? "", r.heading_level_by ?? "", r.source_label ?? "", r.status, (r.passage_ids ?? []).join(","), r.source_reference_ids.join(","), isHeading(r) ? r.requirement_text : ""]);
  return heldByContent(db, `outline|${rfp_id}`, key, () => {
    const fileOf = fileOfRows(db, rfp_id, rows);
    const paths = headingPaths([...rows]);
    return {
      fileOf,
      restored: restoredLabels(rows, fileOf),
      names: nameRows(rows, fileOf),
      pathIds: new Map([...paths].map(([id, path]) => [id, path.map((h) => h.requirement_id)] as const)),
    };
  });
}
