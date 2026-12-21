import { createHash } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, retrieval_snapshots } from "@/lib/domain/schema";
import { UNUSABLE_TRUST, type SearchHit } from "./search";
import { isOutsideSourceId, outsideSource } from "./outside-sources";

/**
 * Phase 1 of two-phase retrieval (WO-retrieve item 10, plan §5b rule 2).
 * The snapshot id is a sha256 over the ordered (content_item_id, content_hash)
 * pairs, so the same frozen set always has the same id and any reorder or edit
 * produces a different one. Phase 2 (drafting) reads only through
 * `loadSnapshotSources`, which flags items whose text has changed since.
 */

export type SnapshotRow = typeof retrieval_snapshots.$inferSelect;
export type SourceSetEntry = SnapshotRow["source_set"][number];

export function snapshotId(scope: { rfp_id: string; requirement_id: string }, pairs: Array<{ content_item_id: string; content_hash: string }>): string {
  const material = [`${scope.rfp_id}/${scope.requirement_id}`, ...pairs.map((p) => `${p.content_item_id}:${p.content_hash}`)].join("\n");
  return createHash("sha256").update(material, "utf8").digest("hex");
}

export interface CreateSnapshotInput {
  rfp_id: string;
  requirement_id: string;
  query: string;
  filters?: Record<string, unknown>;
  hits: SearchHit[];
}

export function createRetrievalSnapshot(db: Db, input: CreateSnapshotInput): SnapshotRow {
  const source_set: SourceSetEntry[] = input.hits.map((h, i) => ({
    content_item_id: h.content_item_id,
    content_hash: h.content_hash,
    rank: i + 1,
    lexical_rank: h.lexical_rank,
    score: h.score,
    title: h.title,
    trust_status: h.trust_status,
    usage_count: h.usage_count,
  }));
  const id = snapshotId({ rfp_id: input.rfp_id, requirement_id: input.requirement_id }, source_set);
  const values = {
    retrieval_snapshot_id: id,
    rfp_id: input.rfp_id,
    requirement_id: input.requirement_id,
    query: input.query,
    filters: input.filters ?? {},
    source_set,
  };
  // Same frozen set twice is the same snapshot; keep the first row.
  db.insert(retrieval_snapshots).values(values).onConflictDoNothing().run();
  return db.select().from(retrieval_snapshots).where(eq(retrieval_snapshots.retrieval_snapshot_id, id)).get()!;
}

export interface SnapshotSource extends SourceSetEntry {
  /** Current text. `stale` means it no longer hashes to what the snapshot froze. */
  body: string;
  current_hash: string;
  stale: boolean;
  missing: boolean;
  /** D-145. Retired, folded into another entry, or on an expert hold since it was frozen: counted as stale, so a revision drafts without it. */
  retired?: boolean;
}

type ItemRow = typeof content_items.$inferSelect;

/** The frozen entries' current rows, one read for every snapshot asked for. */
function itemsOf(db: Db, snaps: readonly SnapshotRow[]): Map<string, ItemRow> {
  const ids = [...new Set(snaps.flatMap((s) => s.source_set.map((e) => e.content_item_id)).filter((id) => !isOutsideSourceId(id)))];
  return new Map((ids.length ? db.select().from(content_items).where(inArray(content_items.content_item_id, ids)).all() : []).map((i) => [i.content_item_id, i]));
}

function sourcesOf(db: Db, snap: SnapshotRow, items: ReadonlyMap<string, ItemRow>): SnapshotSource[] {
  return snap.source_set.map((entry) => {
    // A source outside the library, such as an expert's reply, is frozen by its words, like a library entry (retrieve/outside-sources.ts).
    if (isOutsideSourceId(entry.content_item_id)) {
      const source = outsideSource(db, entry.content_item_id);
      // D-591: words a writer took back are retired, as a library entry is, so a revision drafts without them.
      const retired = !!source?.taken_back;
      return { ...entry, body: source?.body ?? "", current_hash: source?.hash ?? "", stale: !source || source.hash !== entry.content_hash || retired, missing: !source, ...(retired ? { retired } : {}) };
    }
    const item = items.get(entry.content_item_id);
    const meta = (item?.metadata ?? {}) as { refine?: { duplicate_of?: string }; expert_hold?: unknown };
    const retired = !!item && ((UNUSABLE_TRUST as readonly string[]).includes(item.trust_status) || !!meta.refine?.duplicate_of || !!meta.expert_hold);
    return {
      ...entry,
      body: item?.content_text_or_reference ?? "",
      current_hash: item?.content_hash ?? "",
      stale: !item || item.content_hash !== entry.content_hash || retired,
      missing: !item,
      ...(retired ? { retired } : {}),
    };
  });
}

/** The only door into a frozen source set. */
export function loadSnapshotSources(db: Db, retrieval_snapshot_id: string): SnapshotSource[] {
  const snap = db
    .select()
    .from(retrieval_snapshots)
    .where(eq(retrieval_snapshots.retrieval_snapshot_id, retrieval_snapshot_id))
    .get();
  if (!snap) throw new Error(`loadSnapshotSources: no snapshot ${retrieval_snapshot_id}`);
  return sourcesOf(db, snap, itemsOf(db, [snap]));
}

/**
 * The same door for many at once (a page that reads every answer's sources): the snapshots in one
 * read and their entries in another. A snapshot that doesn't exist is left out rather than thrown.
 */
export function loadSnapshotSets(db: Db, retrieval_snapshot_ids: readonly string[]): Map<string, { snapshot: SnapshotRow; sources: SnapshotSource[] }> {
  const ids = [...new Set(retrieval_snapshot_ids)];
  if (!ids.length) return new Map();
  const snaps = db.select().from(retrieval_snapshots).where(inArray(retrieval_snapshots.retrieval_snapshot_id, ids)).all();
  const items = itemsOf(db, snaps);
  return new Map(snaps.map((snapshot) => [snapshot.retrieval_snapshot_id, { snapshot, sources: sourcesOf(db, snapshot, items) }]));
}
