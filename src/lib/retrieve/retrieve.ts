import { randomUUID } from "node:crypto";
import type { Db } from "@/lib/domain/db";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import type { LineOfBusiness } from "@/lib/domain/enums";
import { content_items } from "@/lib/domain/schema";
import { inArray } from "drizzle-orm";
import { UNUSABLE_TRUST, type SearchHit, type TrustStatus } from "./search";
import { POOL_SIZE, findCandidates, type MeaningSearch, type PoolHit } from "./candidates";
import { ownAnswerIds } from "./own-answers";
import { expertReplySources } from "./expert-replies";
import { rerankWithJudge } from "./rerank";
import { createRetrievalSnapshot, loadSnapshotSources, type SnapshotRow, type SnapshotSource } from "./snapshot";
import { recordEvent } from "@/lib/domain/events";

/**
 * Phase 1 end to end (WO-retrieve item 11): search, rerank, freeze.
 * Phase 2 (drafting) never searches — it reads the frozen set through
 * `loadSnapshotSources` (plan §5b rule 2).
 */

export interface RetrieveInput {
  rfp_id: string;
  requirement_id: string;
  requirement_text: string;
  lob?: LineOfBusiness[];
  /** Tags whose entries stay out: another TSI company's own material. */
  excludeLob?: LineOfBusiness[];
  /** D-202: shared entries only once read as company-neutral (search.ts). */
  sharedIfNeutral?: boolean;
  domains?: string[];
  trust?: TrustStatus[];
  /** Defaults to true: drafting never reads rejected, replaced, expired or folded items (D-027). */
  usableOnly?: boolean;
  /** How many candidates Jev reads (D-080: the pooled 30). */
  limit?: number;
  correlation_id?: string;
}

/** What retrieval may call. `judge` reranks; `generate` expands the question (D-080); `embed` searches by meaning (D-083). */
export type RetrieveGateway = Pick<AiGateway, "judge"> & Partial<Pick<AiGateway, "generate" | "embed">>;

export interface RetrieveResult {
  snapshot: SnapshotRow;
  sources: SnapshotSource[];
}

export async function retrieveForRequirement(
  db: Db,
  gateway: RetrieveGateway | undefined,
  input: RetrieveInput,
  deps: { meaning?: MeaningSearch } = {},
): Promise<RetrieveResult> {
  const limit = input.limit ?? POOL_SIZE;
  const usableOnly = input.usableOnly ?? true;
  const filters = { lob: input.lob ?? null, exclude_lob: input.excludeLob ?? null, domains: input.domains ?? null, trust: input.trust ?? null, usable_only: usableOnly, ...(input.sharedIfNeutral ? { shared_if_neutral: true } : {}) };
  const correlation_id = input.correlation_id ?? randomUUID();
  const hits: PoolHit[] = await findCandidates(
    db,
    { gateway, meaning: deps.meaning },
    {
      question: input.requirement_text,
      filters: { lob: input.lob, excludeLob: input.excludeLob, sharedIfNeutral: input.sharedIfNeutral, domains: input.domains, trust: input.trust, usableOnly },
      rfp_id: input.rfp_id,
      correlation_id,
      pool: limit,
    },
  );
  // D-077: an answer written for this very requirement is always among the candidates, first when nothing reranks.
  const own = ownAnswerIds(db, input.requirement_id);
  const missing = [...own].filter((id) => !hits.some((h) => h.content_item_id === id));
  const extra: SearchHit[] = missing.length
    ? db
        .select()
        .from(content_items)
        .where(inArray(content_items.content_item_id, missing))
        .all()
        .filter((c) => !usableOnly || (!(UNUSABLE_TRUST as readonly string[]).includes(c.trust_status) && !(c.metadata as { refine?: { duplicate_of?: string } } | null)?.refine?.duplicate_of && !(c.metadata as { expert_hold?: unknown } | null)?.expert_hold))
        .map((c) => ({
          content_item_id: c.content_item_id,
          title: c.title,
          content_hash: c.content_hash,
          trust_status: c.trust_status,
          usage_count: c.usage_count,
          origin: c.origin,
          line_of_business_tags: c.line_of_business_tags ?? [],
          domain_tags: c.domain_tags ?? [],
          lexical_rank: 0,
          score: null,
          snippet: "",
        }))
    : [];
  const candidates = [...hits.filter((h) => own.has(h.content_item_id)), ...extra, ...hits.filter((h) => !own.has(h.content_item_id))].slice(0, Math.max(limit, own.size));
  const ranked = await rerankWithJudge(gateway, input.requirement_text, candidates, {
    rfp_id: input.rfp_id,
    correlation_id,
    db,
    topN: Math.max(limit, own.size),
    own,
  });
  const snapshot = createRetrievalSnapshot(db, {
    rfp_id: input.rfp_id,
    requirement_id: input.requirement_id,
    query: input.requirement_text,
    filters,
    // Gaps item 1: the expert's replies about this question, not yet in the library, come first.
    hits: [...expertReplySources(db, { rfp_id: input.rfp_id, requirement_id: input.requirement_id }), ...ranked],
  });
  recordEvent(db, {
    correlation_id,
    rfp_id: input.rfp_id,
    event_type: "retrieval.snapshot_created",
    actor_type: "system",
    actor_id: "retrieve.retrieveForRequirement",
    related_object_type: "retrieval_snapshot",
    related_object_id: snapshot.retrieval_snapshot_id,
    metadata: {
      requirement_id: input.requirement_id,
      hit_count: ranked.length,
      reranked: ranked.some((h) => h.score !== null),
      filters,
      // D-080: how many candidates each way of finding contributed that the others missed.
      found_only_by: foundOnlyBy(hits),
    },
  });
  return { snapshot, sources: loadSnapshotSources(db, snapshot.retrieval_snapshot_id) };
}

function foundOnlyBy(hits: PoolHit[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const h of hits) {
    const arms = Object.keys(h.found_by);
    if (arms.length === 1) out[arms[0]] = (out[arms[0]] ?? 0) + 1;
  }
  return out;
}
