import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { retrieval_snapshots } from "@/lib/domain/schema";
import { citedIds } from "./citations";

/**
 * D-628 (rule 30). An answer cites the sources its draft read. An edit keeps the sources the version had; a source a
 * person cites that the version never had (a pasted citation, or one typed in) is theirs, and the edit's event names it
 * (`added_sources`). Nothing is refused for it (D-545), and it never joins the drafter's sources.
 */
export function addedSourceIds(
  db: Db,
  from: { retrieval_snapshot_id: string | null; source_content_item_ids: readonly string[]; response_text: string } | null,
  text: string,
): string[] {
  const had = new Set(from ? [...from.source_content_item_ids, ...citedIds(from.response_text)] : []);
  if (from?.retrieval_snapshot_id) {
    const set = db.select({ set: retrieval_snapshots.source_set }).from(retrieval_snapshots).where(eq(retrieval_snapshots.retrieval_snapshot_id, from.retrieval_snapshot_id)).get()?.set ?? [];
    for (const s of set) had.add(s.content_item_id);
  }
  return citedIds(text).filter((id) => !had.has(id));
}
