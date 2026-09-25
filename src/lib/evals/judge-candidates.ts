import { and, desc, isNotNull } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { response_items } from "@/lib/domain/schema";
import { citationPairs } from "@/lib/draft/citation-check";
import { answerSentences } from "@/lib/draft/sentences";
import { frozenSourcesFor } from "@/lib/draft/sources";
import { notPractice } from "@/lib/tour/practice-scope";
import type { CandidatePair } from "./judge-labels";

/**
 * The (sentence, passage) pairs the sentence check itself reads: each drafted answer's sentences
 * against the best-matching passage of the sources frozen for it (draft/citation-check.ts
 * `citationPairs`), with what the check showed when it read them. Reads only. Every version of
 * every drafted answer, newest first, since an edit is a new set of sentences.
 */
export function judgeCandidates(db: Db): { answers: number; candidates: CandidatePair[] } {
  // D-132: practice RFPs stay out of the eval sample.
  const items = db.select().from(response_items).where(and(isNotNull(response_items.retrieval_snapshot_id), notPractice(response_items.rfp_id))).orderBy(desc(response_items.created_at)).all();
  const candidates: CandidatePair[] = [];
  for (const item of items) {
    const frozen = frozenSourcesFor(db, item.retrieval_snapshot_id!);
    const sliceById = new Map(frozen.sources.map((s) => [s.source_object_id, s.text] as const));
    const titleById = new Map(frozen.used.map((s) => [s.content_item_id, s.title] as const));
    // The check's flag for a sentence is the only record of what it showed; it names one source.
    const shown = new Map(item.governance_flags.filter((f) => f.kind === "citation_check" && f.claim_text).map((f) => [`${f.claim_text}\n${f.source_id ?? ""}`, f.verdict] as const));
    for (const p of citationPairs(answerSentences(item.response_text), sliceById)) {
      const verdict = shown.get(`${p.sentence}\n${p.source_id}`) ?? null;
      candidates.push({ claim: p.sentence, passage: p.text.trim(), source: titleById.get(p.source_id) ?? p.source_id, verdict: verdict === "green" || verdict === "amber" || verdict === "red" ? verdict : null });
    }
  }
  return { answers: items.length, candidates };
}
