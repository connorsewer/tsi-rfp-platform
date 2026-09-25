import { inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import { conditionsForUse } from "@/lib/library/entry-acts";
import { oneClientIds } from "@/lib/retrieve/candidates";
import { restrictedIds, restrictedWords } from "@/lib/library/restricted";

/*
 * Server-only: kept out of sources.ts, which client pages import for frozenSlice.
 */

/** What a person set on a source that the drafter must honour: its conditions, and whether it was written for one client. */
export interface SourceNote {
  conditions?: string;
  one_client?: true;
  /** D-141: what makes the entry restricted, in words. The drafter may use it where it fits; the draft is labeled. */
  restricted?: string;
}

/**
 * Audit L-05 / M12. A trust decision holds in drafting only if the drafter hears it: the conditions
 * an entry was approved under (or its usage conditions), and the tagging pass's one-client mark on
 * its current text. Read live, so a condition added after the snapshot froze still binds.
 */
export function sourceNotes(db: Db, ids: string[]): Map<string, SourceNote> {
  const notes = new Map<string, SourceNote>();
  if (!ids.length) return notes;
  const rows = db
    .select({ content_item_id: content_items.content_item_id, trust_status: content_items.trust_status, usage_conditions: content_items.usage_conditions })
    .from(content_items)
    .where(inArray(content_items.content_item_id, ids))
    .all();
  for (const r of rows) {
    const conditions = conditionsForUse(db, r)?.trim();
    if (conditions) notes.set(r.content_item_id, { conditions });
  }
  for (const id of oneClientIds(db, ids)) notes.set(id, { ...notes.get(id), one_client: true });
  for (const [id, r] of restrictedIds(db, ids)) notes.set(id, { ...notes.get(id), restricted: restrictedWords(r) });
  return notes;
}
