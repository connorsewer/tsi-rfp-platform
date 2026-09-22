import type { Db } from "@/lib/domain/db";
import type { UntrustedText } from "@/lib/ai-gateway/contracts";
import { loadSnapshotSources, type SnapshotSource } from "@/lib/retrieve/snapshot";

/**
 * WO-draft item 1. The only door from a frozen retrieval snapshot into the
 * drafting prompt (plan §5b rule 2). A source whose text changed since the
 * snapshot froze is dropped, not silently used: `stale` is reported so the page
 * and the self-check can say which item fell out and why.
 */

/** Top of the frozen set, each item as one fenced untrusted segment. */
export const MAX_SOURCES = 8;
export const MAX_CHARS_PER_SOURCE = 6_000;

export interface FrozenSources {
  /** What the drafting task sees. `source_object_id` is the content_item_id. */
  sources: UntrustedText[];
  /** The only ids a claim may cite. */
  ids: string[];
  /** The snapshot rows behind `sources`, for the page's source list. */
  used: SnapshotSource[];
  /** Excluded because the content item changed or is gone. */
  stale: SnapshotSource[];
}

export function frozenSourcesFor(db: Db, retrieval_snapshot_id: string): FrozenSources {
  const all = loadSnapshotSources(db, retrieval_snapshot_id);
  const stale = all.filter((s) => s.stale);
  const used = all
    .filter((s) => !s.stale && s.body.trim().length > 0)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, MAX_SOURCES);

  return {
    sources: used.map((s) => ({
      source_object_type: "content_item",
      source_object_id: s.content_item_id,
      text: `${s.title}\n${s.body}`.slice(0, MAX_CHARS_PER_SOURCE),
    })),
    ids: used.map((s) => s.content_item_id),
    used,
    stale,
  };
}
