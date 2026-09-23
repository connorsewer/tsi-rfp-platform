import { randomUUID } from "node:crypto";
import type { Db } from "@/lib/domain/db";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import type { LineOfBusiness } from "@/lib/domain/enums";
import { workflow_events } from "@/lib/domain/schema";
import { searchContent, type TrustStatus } from "./search";
import { rerankWithJudge } from "./rerank";
import { createRetrievalSnapshot, loadSnapshotSources, type SnapshotRow, type SnapshotSource } from "./snapshot";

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
  domains?: string[];
  trust?: TrustStatus[];
  /** Defaults to true: drafting never reads rejected, replaced, expired or folded items (D-027). */
  usableOnly?: boolean;
  limit?: number;
  correlation_id?: string;
}

export interface RetrieveResult {
  snapshot: SnapshotRow;
  sources: SnapshotSource[];
}

export async function retrieveForRequirement(
  db: Db,
  gateway: Pick<AiGateway, "judge"> | undefined,
  input: RetrieveInput,
): Promise<RetrieveResult> {
  const limit = input.limit ?? 20;
  const usableOnly = input.usableOnly ?? true;
  const filters = { lob: input.lob ?? null, domains: input.domains ?? null, trust: input.trust ?? null, usable_only: usableOnly };
  const hits = searchContent(db, {
    query: input.requirement_text,
    lob: input.lob,
    domains: input.domains,
    trust: input.trust,
    usableOnly,
    limit,
  });
  const correlation_id = input.correlation_id ?? randomUUID();
  const ranked = await rerankWithJudge(gateway, input.requirement_text, hits, {
    rfp_id: input.rfp_id,
    correlation_id,
    db,
    topN: limit,
  });
  const snapshot = createRetrievalSnapshot(db, {
    rfp_id: input.rfp_id,
    requirement_id: input.requirement_id,
    query: input.requirement_text,
    filters,
    hits: ranked,
  });
  db.insert(workflow_events)
    .values({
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
      },
    })
    .run();
  return { snapshot, sources: loadSnapshotSources(db, snapshot.retrieval_snapshot_id) };
}
