import { inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { document_passages, source_references } from "@/lib/domain/schema";

/**
 * Which file each requirement row came from, read from the database alone. Its own module, with no import that
 * reaches the file system, because the label repair (`@/lib/rfp/source-label`) needs it and pages in the browser
 * import that (D-587).
 */

/** What finding a row's file reads: its first passage, else its citations. */
export type FileRow = { requirement_id: string; passage_ids: string[] | null; source_reference_ids: string[] };

/**
 * The file each row came from: the file of its first passage, or for a row read before passages (or added with
 * a citation) the one file all its citations name. Hand-added rows without a citation, and rows citing several
 * files, belong to no file.
 */
export function rowFiles(db: Db, rows: readonly FileRow[]): Map<string, string | null> {
  const firstPassage = new Map(rows.filter((r) => r.passage_ids?.length).map((r) => [r.requirement_id, r.passage_ids![0]] as const));
  const passageIds = [...new Set(firstPassage.values())];
  const passageFile = new Map(
    passageIds.length
      ? db.select({ id: document_passages.passage_id, file: document_passages.package_item_id }).from(document_passages).where(inArray(document_passages.passage_id, passageIds)).all().map((p) => [p.id, p.file] as const)
      : [],
  );
  // A row whose passage the file's current read no longer has (Read again cut it differently) finds its file by its citations.
  const refIds = [...new Set(rows.filter((r) => !passageFile.has(firstPassage.get(r.requirement_id) ?? "")).flatMap((r) => r.source_reference_ids))];
  const refFile = new Map(
    refIds.length
      ? db
          .select({ id: source_references.source_reference_id, type: source_references.source_object_type, file: source_references.source_object_id })
          .from(source_references)
          .where(inArray(source_references.source_reference_id, refIds))
          .all()
          .filter((r) => r.type === "package_item")
          .map((r) => [r.id, r.file] as const)
      : [],
  );
  return new Map(
    rows.map((r) => {
      const file = passageFile.get(firstPassage.get(r.requirement_id) ?? "");
      if (file) return [r.requirement_id, file] as const;
      const files = new Set(r.source_reference_ids.map((id) => refFile.get(id)).filter((f) => f !== undefined));
      return [r.requirement_id, files.size === 1 ? [...files][0] : null] as const;
    }),
  );
}
