import { eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, rfp_opportunities } from "@/lib/domain/schema";
import { COMPANY } from "@/lib/rfp/entity";
import { createRetrievalSnapshot, type SnapshotRow } from "@/lib/retrieve/snapshot";
import { WRITER_WORD_PREFIX } from "@/lib/retrieve/writer-words";
import { allowedIds, UNUSABLE_QUALITY, UNUSABLE_TRUST, type SearchHit } from "@/lib/retrieve/search";
import { libraryScope } from "./library-scope";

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
  const meta = (item.metadata ?? {}) as { refine?: { duplicate_of?: string; quality?: unknown }; expert_hold?: unknown };
  if (meta.refine?.duplicate_of) return "was folded into another entry; use that one";
  const quality = Array.isArray(meta.refine?.quality) ? (meta.refine.quality as unknown[]) : [];
  if (quality.some((q) => (UNUSABLE_QUALITY as readonly unknown[]).includes(q))) return "only points to words kept elsewhere, so drafting does not use it";
  if (meta.expert_hold) return "is held while its owner reads an expert's word on it";
  if (!item.content_text_or_reference.trim()) return "has no words to draw on";
  return null;
}

export type AddedEntries = { ok: true; items: ItemRow[] } | { ok: false; why: string };

/**
 * The entries, in the order given and without repeats, or every one drafting cannot use and why. An entry
 * of another TSI company (D-202) is refused as retrieval would leave it out, so a person's pick never puts another
 * company's words under the bidder's name.
 */
export function addedEntries(db: Db, rfp_id: string, entry_ids: readonly string[]): AddedEntries {
  const ids = [...new Set(entry_ids.map((id) => id.trim()).filter(Boolean))];
  if (ids.length > ADDED_ENTRIES_MAX) return { ok: false, why: `Name at most ${ADDED_ENTRIES_MAX} library entries for one rewrite.` };
  const rows = new Map((ids.length ? db.select().from(content_items).where(inArray(content_items.content_item_id, ids)).all() : []).map((r) => [r.content_item_id, r]));
  const rfp = db.select({ entity: rfp_opportunities.entity, line_of_business: rfp_opportunities.line_of_business }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  const scope = rfp ? libraryScope(rfp) : null;
  // The company line only: a sister company's entries never, and on a DebtNext or VetVantage bid a shared entry only once read
  // as neutral. Another line of TSI's own business stays open, since a person chose it; retrieval leaves those out for relevance.
  const inScope = scope && rows.size ? allowedIds(db, scope.sharedIfNeutral ? { lob: scope.lob, excludeLob: scope.excludeLob, sharedIfNeutral: true } : { excludeLob: scope.excludeLob }) : null;
  const items: ItemRow[] = [];
  const bad: string[] = [];
  for (const id of ids) {
    const item = rows.get(id);
    const why = unusable(item) ?? (inScope && scope && !inScope.has(id) ? `is not one a ${scope.bidder === "TSI" ? "TSI" : COMPANY[scope.bidder]} bid drafts from` : null);
    if (why) bad.push(`The library entry ${id} ${why}.`);
    else items.push(item!);
  }
  // Every entry that can't be used, in one refusal, so the person fixes them at once.
  return bad.length ? { ok: false, why: bad.join(" ") } : { ok: true, items };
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

/**
 * The snapshot with what a person added first: a writer's words (D-591), then their entries, then its own sources not
 * already among them. What was added is kept in its filters, so a redo adds it again. A writer's word from the base that
 * `keepWord` turns down (the answer no longer cites it, and this rewrite did not bring it again) leaves the set and the
 * filters, so a word an accepted rewrite dropped never comes back through a later one.
 */
export function withAddedEntries(db: Db, base: SnapshotRow, items: readonly ItemRow[], words: readonly SearchHit[] = [], keepWord: (id: string) => boolean = () => true): SnapshotRow {
  const added = new Set([...words.map((w) => w.content_item_id), ...items.map((i) => i.content_item_id)]);
  const dropped = new Set(base.source_set.map((e) => e.content_item_id).filter((id) => id.startsWith(WRITER_WORD_PREFIX) && !added.has(id) && !keepWord(id)));
  if (!items.length && !words.length && !dropped.size) return base;
  const own: SearchHit[] = base.source_set
    .filter((e) => !added.has(e.content_item_id) && !dropped.has(e.content_item_id))
    .map((e) => ({ content_item_id: e.content_item_id, title: e.title, content_hash: e.content_hash, trust_status: e.trust_status, usage_count: e.usage_count, origin: "", line_of_business_tags: [], domain_tags: [], lexical_rank: e.lexical_rank, score: e.score, snippet: "" }));
  // Words frozen earlier still count toward the cap beside the new ones, while they stay.
  const wordIds = [...new Set([...words.map((w) => w.content_item_id), ...addedWordIds(base).filter((id) => !dropped.has(id))])];
  const { writer_words: _was, ...rest } = (base.filters ?? {}) as Record<string, unknown>;
  return createRetrievalSnapshot(db, {
    rfp_id: base.rfp_id,
    requirement_id: base.requirement_id,
    query: base.query,
    // What earlier rewrites added stays in the frozen set, so it still counts toward the cap beside what this one adds.
    filters: {
      ...rest,
      ...(items.length ? { added_entries: [...new Set([...items.map((i) => i.content_item_id), ...addedEntryIds(base)])] } : {}),
      ...(wordIds.length ? { writer_words: wordIds } : {}),
    },
    hits: [...words, ...items.map(hitOf), ...own],
  });
}

const idsIn = (snapshot: Pick<SnapshotRow, "filters"> | undefined, key: "added_entries" | "writer_words"): string[] => {
  const ids = (snapshot?.filters as Record<string, unknown> | undefined)?.[key];
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
};

/** The entries a snapshot was widened with, for a redo of the rewrite drawn from it. */
export const addedEntryIds = (snapshot: Pick<SnapshotRow, "filters"> | undefined): string[] => idsIn(snapshot, "added_entries");

/** D-591: the writer's words a snapshot was widened with, for a redo. */
export const addedWordIds = (snapshot: Pick<SnapshotRow, "filters"> | undefined): string[] => idsIn(snapshot, "writer_words");
