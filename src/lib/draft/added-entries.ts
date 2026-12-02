import { inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import { createRetrievalSnapshot, type SnapshotRow } from "@/lib/retrieve/snapshot";
import { UNUSABLE_TRUST, type SearchHit } from "@/lib/retrieve/search";

/**
 * D-589. A rewrite may draw on library entries a person points to, beside the sources its answer
 * was drafted from. They join the frozen set as a new snapshot (rule 2: phase 1 still freezes ids and
 * hashes, phase 2 still drafts from that set alone), first in order so the drafter's cap never drops
 * them. The answer's own sources stay, so the citations it has still resolve (D-115).
 */

/** How many entries one rewrite may add. A paragraph's worth of direction, not a second retrieval. */
export const ADDED_ENTRIES_MAX = 5;

type ItemRow = typeof content_items.$inferSelect;

/** Why an entry can't be drawn on, in the app's words, or null when it can. */
function unusable(item: ItemRow | undefined): string | null {
  if (!item) return "is not in the library";
  if ((UNUSABLE_TRUST as readonly string[]).includes(item.trust_status)) return `is ${item.trust_status.replace(/_/g, " ")}, so drafting does not use it`;
  const meta = (item.metadata ?? {}) as { refine?: { duplicate_of?: string }; expert_hold?: unknown };
  if (meta.refine?.duplicate_of) return "was folded into another entry; use that one";
  if (meta.expert_hold) return "is held while its owner reads an expert's word on it";
  if (!item.content_text_or_reference.trim()) return "has no words to draw on";
  return null;
}

export type AddedEntries = { ok: true; items: ItemRow[] } | { ok: false; why: string };

/** The entries, in the order given and without repeats, or the first one drafting cannot use and why. */
export function addedEntries(db: Db, entry_ids: readonly string[]): AddedEntries {
  const ids = [...new Set(entry_ids.map((id) => id.trim()).filter(Boolean))];
  if (ids.length > ADDED_ENTRIES_MAX) return { ok: false, why: `Name at most ${ADDED_ENTRIES_MAX} library entries for one rewrite.` };
  const rows = new Map((ids.length ? db.select().from(content_items).where(inArray(content_items.content_item_id, ids)).all() : []).map((r) => [r.content_item_id, r]));
  const items: ItemRow[] = [];
  for (const id of ids) {
    const item = rows.get(id);
    const why = unusable(item);
    if (why) return { ok: false, why: `The library entry ${id} ${why}.` };
    items.push(item!);
  }
  return { ok: true, items };
}

const hitOf = (i: ItemRow): SearchHit => ({
  content_item_id: i.content_item_id,
  title: i.title,
  content_hash: i.content_hash,
  trust_status: i.trust_status,
  usage_count: i.usage_count,
  origin: i.origin,
  line_of_business_tags: i.line_of_business_tags ?? [],
  domain_tags: i.domain_tags ?? [],
  lexical_rank: 0,
  // No judge score: an entry a person chose is never set aside as off the question.
  score: null,
  snippet: "",
});

/** The snapshot with the person's entries first, then its own sources not already among them. The ids added are kept in its filters, so a redo adds them again. */
export function withAddedEntries(db: Db, base: SnapshotRow, items: readonly ItemRow[]): SnapshotRow {
  if (!items.length) return base;
  const added = new Set(items.map((i) => i.content_item_id));
  const own: SearchHit[] = base.source_set
    .filter((e) => !added.has(e.content_item_id))
    .map((e) => ({ content_item_id: e.content_item_id, title: e.title, content_hash: e.content_hash, trust_status: e.trust_status, usage_count: e.usage_count, origin: "", line_of_business_tags: [], domain_tags: [], lexical_rank: e.lexical_rank, score: e.score, snippet: "" }));
  return createRetrievalSnapshot(db, {
    rfp_id: base.rfp_id,
    requirement_id: base.requirement_id,
    query: base.query,
    filters: { ...base.filters, added_entries: [...added] },
    hits: [...items.map(hitOf), ...own],
  });
}

/** The entries a snapshot was widened with, for a redo of the rewrite drawn from it. */
export function addedEntryIds(snapshot: Pick<SnapshotRow, "filters"> | undefined): string[] {
  const ids = (snapshot?.filters as { added_entries?: unknown } | undefined)?.added_entries;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
}
