import { policy } from "@/config/policy";
import type { Db } from "@/lib/domain/db";
import type { UntrustedText } from "@/lib/ai-gateway/contracts";
import type { ContentRetrievalAndResponseDraftInput } from "@/lib/ai-gateway/tasks/content-retrieval-and-response-draft";
import { loadSnapshotSets, loadSnapshotSources, type SnapshotSource } from "@/lib/retrieve/snapshot";
import { SCORE_SCALE } from "@/lib/retrieve/rerank";
import { plainText } from "@/lib/text/rich";
import { relevantSlice } from "@/lib/retrieve/passages";
import { retrieval_snapshots } from "@/lib/domain/schema";
import { eq } from "drizzle-orm";
import { otherCompanyNamed } from "@/lib/rfp/entity";
import { WRITER_WORD_PREFIX } from "@/lib/retrieve/writer-words";
import type { SourceNote } from "./source-notes";
import { addedEntryIds, addedWordIds } from "./added-entries";

/**
 * WO-draft item 1. The only door from a frozen retrieval snapshot into the
 * drafting prompt (plan §5b rule 2). A source whose text changed since the
 * snapshot froze is dropped, not silently used: `stale` is reported so the page
 * and the self-check can say which item fell out and why.
 */

/** Top of the frozen set, each item as one fenced untrusted segment. D-589: plus one for each entry a person added, so an added entry never pushes out a source the answer cites. */
const MAX_SOURCES = 8;
const MAX_CHARS_PER_SOURCE = 6_000;

export interface FrozenSources {
  /** What the drafting task sees. `source_object_id` is the content_item_id. */
  sources: UntrustedText[];
  /** The only ids a claim may cite. */
  ids: string[];
  /** The snapshot rows behind `sources`, for the page's source list. */
  used: SnapshotSource[];
  /** Excluded because the content item changed or is gone. */
  stale: SnapshotSource[];
  /** Excluded because the judge scored it at or below `policy.drafting.rerank_floor`. */
  irrelevant: SnapshotSource[];
}


/**
 * Exactly what the drafter reads of one source. The citation judge reads the same slice. D-084: of
 * an entry longer than the budget, the opening and the passages that best match the question
 * (retrieve/passages.ts), not the first 6,000 characters. Without a question, the opening.
 */
export const frozenSlice = (s: Pick<SnapshotSource, "title" | "body">, question = "") =>
  `${s.title}\n${relevantSlice(plainText(s.body), question, MAX_CHARS_PER_SOURCE - s.title.length - 1)}`.slice(0, MAX_CHARS_PER_SOURCE);

export function frozenSourcesFor(db: Db, retrieval_snapshot_id: string): FrozenSources {
  const all = loadSnapshotSources(db, retrieval_snapshot_id);
  const snapshot = db.select({ query: retrieval_snapshots.query, filters: retrieval_snapshots.filters }).from(retrieval_snapshots).where(eq(retrieval_snapshots.retrieval_snapshot_id, retrieval_snapshot_id)).get();
  return frozenFrom(all, snapshot?.query ?? "", addedEntryIds(snapshot ?? undefined).length + addedWordIds(snapshot ?? undefined).length);
}

/** `frozenSourcesFor` for every snapshot a page reads, in two reads instead of two per answer. A snapshot that is gone is left out. */
export function frozenSourcesForMany(db: Db, retrieval_snapshot_ids: readonly string[]): Map<string, FrozenSources> {
  return new Map([...loadSnapshotSets(db, retrieval_snapshot_ids)].map(([id, { snapshot, sources }]) => [id, frozenFrom(sources, snapshot.query, addedEntryIds(snapshot).length + addedWordIds(snapshot).length)]));
}

function frozenFrom(all: SnapshotSource[], question: string, added = 0): FrozenSources {
  const stale = all.filter((s) => s.stale);
  // A judge score sits on SCORE_SCALE; an unreranked snapshot carries null or a (negative) bm25 score.
  const irrelevant = all.filter((s) => !s.stale && s.score !== null && s.score >= SCORE_SCALE.min && s.score <= policy.drafting.rerank_floor.value);
  const used = all
    .filter((s) => !s.stale && s.body.trim().length > 0 && !irrelevant.includes(s))
    .sort((a, b) => a.rank - b.rank)
    .slice(0, MAX_SOURCES + added);

  return {
    sources: used.map((s) => ({ source_object_type: "content_item", source_object_id: s.content_item_id, text: frozenSlice(s, question) })),
    ids: used.map((s) => s.content_item_id),
    used,
    stale,
    irrelevant,
  };
}

/** D-077. Each source's standing (as the snapshot froze it, when drafting), for the drafter's JSON half. */
export function sourceStanding(
  used: Array<{ content_item_id: string; trust_status: string; title?: string; body?: string }>,
  own: Set<string>,
  notes: Map<string, SourceNote> = new Map(),
  bidder?: { entity: string | null; lob: string | null },
): NonNullable<ContentRetrievalAndResponseDraftInput["source_standing"]> {
  return used.map((s) => {
    const note = notes.get(s.content_item_id);
    const other = bidder ? otherCompanyNamed(`${s.title ?? ""}\n${s.body ?? ""}`, bidder.entity, bidder.lob) : null;
    return {
      id: s.content_item_id,
      standing: s.trust_status === "approved_trusted" ? "approved" : s.trust_status === "approved_with_conditions" ? "approved_with_conditions" : "unreviewed",
      ...(own.has(s.content_item_id) ? { written_for_this_requirement: true as const } : {}),
      ...(note?.conditions ? { conditions: note.conditions } : {}),
      ...(note?.one_client ? { written_for_one_client: true as const } : {}),
      ...(note?.restricted ? { restricted: note.restricted } : {}),
      ...(other ? { names_other_company: other } : {}),
      ...(s.content_item_id.startsWith(WRITER_WORD_PREFIX) ? { writer_word: true as const } : {}),
    };
  });
}
