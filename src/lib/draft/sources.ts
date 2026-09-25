import type { Db } from "@/lib/domain/db";
import type { UntrustedText } from "@/lib/ai-gateway/contracts";
import type { ContentRetrievalAndResponseDraftInput } from "@/lib/ai-gateway/tasks/content-retrieval-and-response-draft";
import { loadSnapshotSources, type SnapshotSource } from "@/lib/retrieve/snapshot";
import { SCORE_SCALE } from "@/lib/retrieve/rerank";
import { plainText } from "@/lib/text/rich";
import { relevantSlice } from "@/lib/retrieve/passages";
import { retrieval_snapshots } from "@/lib/domain/schema";
import { eq, inArray } from "drizzle-orm";
import { content_items } from "@/lib/domain/schema";
import { conditionsForUse } from "@/lib/library/entry-acts";
import { oneClientIds } from "@/lib/retrieve/candidates";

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
  /** Excluded because the judge scored it at or below RELEVANCE_FLOOR. */
  irrelevant: SnapshotSource[];
}

/** Judge scores at or below this ("touches the topic but does not answer it") are not drafted from. */
export const RELEVANCE_FLOOR = 2;

/**
 * Exactly what the drafter reads of one source. The citation judge reads the same slice. D-084: of
 * an entry longer than the budget, the opening and the passages that best match the question
 * (retrieve/passages.ts), not the first 6,000 characters. Without a question, the opening.
 */
export const frozenSlice = (s: Pick<SnapshotSource, "title" | "body">, question = "") =>
  `${s.title}\n${relevantSlice(plainText(s.body), question, MAX_CHARS_PER_SOURCE - s.title.length - 1)}`.slice(0, MAX_CHARS_PER_SOURCE);

export function frozenSourcesFor(db: Db, retrieval_snapshot_id: string): FrozenSources {
  const all = loadSnapshotSources(db, retrieval_snapshot_id);
  const question = db.select({ query: retrieval_snapshots.query }).from(retrieval_snapshots).where(eq(retrieval_snapshots.retrieval_snapshot_id, retrieval_snapshot_id)).get()?.query ?? "";
  const stale = all.filter((s) => s.stale);
  // A judge score sits on SCORE_SCALE; an unreranked snapshot carries null or a (negative) bm25 score.
  const irrelevant = all.filter((s) => !s.stale && s.score !== null && s.score >= SCORE_SCALE.min && s.score <= RELEVANCE_FLOOR);
  const used = all
    .filter((s) => !s.stale && s.body.trim().length > 0 && !irrelevant.includes(s))
    .sort((a, b) => a.rank - b.rank)
    .slice(0, MAX_SOURCES);

  return {
    sources: used.map((s) => ({ source_object_type: "content_item", source_object_id: s.content_item_id, text: frozenSlice(s, question) })),
    ids: used.map((s) => s.content_item_id),
    used,
    stale,
    irrelevant,
  };
}

/** What a person set on a source that the drafter must honour: its conditions, and whether it was written for one client. */
export interface SourceNote {
  conditions?: string;
  one_client?: true;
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
  return notes;
}

/** D-077. Each source's standing (as the snapshot froze it, when drafting), for the drafter's JSON half. */
export function sourceStanding(
  used: Array<{ content_item_id: string; trust_status: string }>,
  own: Set<string>,
  notes: Map<string, SourceNote> = new Map(),
): NonNullable<ContentRetrievalAndResponseDraftInput["source_standing"]> {
  return used.map((s) => {
    const note = notes.get(s.content_item_id);
    return {
      id: s.content_item_id,
      standing: s.trust_status === "approved_trusted" ? "approved" : s.trust_status === "approved_with_conditions" ? "approved_with_conditions" : "unreviewed",
      ...(own.has(s.content_item_id) ? { written_for_this_requirement: true as const } : {}),
      ...(note?.conditions ? { conditions: note.conditions } : {}),
      ...(note?.one_client ? { written_for_one_client: true as const } : {}),
    };
  });
}
