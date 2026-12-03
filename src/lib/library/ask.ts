import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { ai_runs, content_items } from "@/lib/domain/schema";
import { getPrices, getTiers } from "@/lib/ai-gateway/settings";
import { CHARS_PER_TOKEN, estimateCostUsd } from "@/lib/ai-gateway/spend";
import { contentRetrievalAndResponseDraftTask } from "@/lib/ai-gateway/tasks";
import { rerankWithJudge, SCORE_SCALE } from "@/lib/retrieve/rerank";
import { POOL_SIZE, findCandidates, type MeaningSearch } from "@/lib/retrieve/candidates";
import type { RetrieveGateway } from "@/lib/retrieve/retrieve";
import { sourceNotes } from "@/lib/draft/source-notes";
import { frozenSlice, sourceStanding } from "@/lib/draft/sources";
import { bracketMarkers } from "@/lib/draft/sentences";
import { readCertificationSet } from "@/lib/governance/certifications-fact";
import { draftingRuleLines } from "@/lib/draft/drafting-rule";

/**
 * D-065. Search and ask: a question in plain words, answered from the library the
 * way drafting would. The pooled search finds the usable entries (D-080), Jev reads them against the question
 * and the best five show with how well each answers it. A composed answer is optional, costs a
 * reasoning-tier call, cites only those five, and is marked suggested: nothing is saved.
 */

/** Entries Jev reads; the same pool drafting's retrieval reads (D-080). */
const READ = POOL_SIZE;
const ASK_SHOWN = 5;

export interface AskHit {
  content_item_id: string;
  title: string;
  trust_status: string;
  snippet: string;
  /** Jev's score on SCORE_SCALE, or null when only the words ranked it. */
  score: number | null;
  /** SCORE_SCALE's words for the score. */
  relevance: string | null;
  /** D-083: found only by meaning or only by other words for the question, not by its own words. */
  found_only?: "meaning" | "expanded";
}

export interface AskResult {
  hits: AskHit[];
  /** "jev": Jev read the matches; "words": the judge was unavailable and the word match stands. */
  ranked_by: "jev" | "words";
  /** Matches the words found before reading. */
  matched: number;
}

export async function askLibrary(db: Db, gateway: RetrieveGateway | undefined, question: string, correlation_id: string, deps: { meaning?: MeaningSearch } = {}): Promise<AskResult> {
  const found = await findCandidates(db, { gateway, meaning: deps.meaning }, { question, filters: { usableOnly: true }, rfp_id: null, correlation_id });
  const ranked = await rerankWithJudge(gateway, question, found, { rfp_id: null, correlation_id, db, topN: READ });
  const hits = ranked.slice(0, ASK_SHOWN).map((h) => ({
    content_item_id: h.content_item_id,
    title: h.title,
    trust_status: h.trust_status,
    snippet: h.snippet,
    score: h.score,
    relevance: h.score === null ? null : (SCORE_SCALE.labels[Math.round(h.score) - SCORE_SCALE.min] ?? null),
    ...foundOnly(found.find((f) => f.content_item_id === h.content_item_id)?.found_by),
  }));
  return { hits, ranked_by: ranked.some((h) => h.score !== null) ? "jev" : "words", matched: found.length };
}

export interface ComposedAnswer {
  text: string;
  /** The entries it could cite, with their place in the list; the text cites them by id in brackets. */
  sources: Array<{ content_item_id: string; rank: number }>;
  open_questions: string[];
  cost_usd: number;
  ai_run_id: string;
}

/** The task's fixed prompt, and a short suggested answer, in tokens (from local runs: about 2,300 in and 800 out). */
const ASK_PROMPT_TOKENS = 1_000;
const ASK_OUTPUT_TOKENS = 800;

/**
 * What one suggested answer costs, shown before it's written. The average of earlier library
 * asks when there are any; otherwise the token math on the entries shown, at the reasoning
 * tier's price. Drafting an RFP answer reads far more (the RFP's context and more sources), so
 * its average isn't used here: it made this read about ten times too high.
 */
export async function estimatedAskCostUsd(db: Db, question: string, ids: string[]): Promise<number | null> {
  const runs = db
    .select({ cost: ai_runs.cost_usd })
    .from(ai_runs)
    .where(and(eq(ai_runs.task_id, contentRetrievalAndResponseDraftTask.id), eq(ai_runs.status, "ok"), isNull(ai_runs.rfp_id)))
    .all()
    .filter((r) => r.cost !== null);
  if (runs.length > 0) return runs.reduce((sum, r) => sum + (r.cost ?? 0), 0) / runs.length;
  const tiers = await getTiers(db);
  const price = (await getPrices(db))[tiers[contentRetrievalAndResponseDraftTask.tier].model_id];
  if (!price) return null;
  const rows = ids.length ? db.select().from(content_items).where(inArray(content_items.content_item_id, ids)).all() : [];
  const chars = question.length + rows.reduce((n, r) => n + frozenSlice({ title: r.title, body: r.content_text_or_reference }, question).length, 0);
  return estimateCostUsd(chars / CHARS_PER_TOKEN + ASK_PROMPT_TOKENS, ASK_OUTPUT_TOKENS, price);
}

/** A suggested answer from the entries shown, citing them. Throws what the gateway throws. */
export async function composeAnswer(db: Db, gateway: Pick<AiGateway, "generate">, question: string, ids: string[], correlation_id: string, spend_owner?: string): Promise<ComposedAnswer | { refused: string }> {
  const rows = ids.length ? db.select().from(content_items).where(inArray(content_items.content_item_id, ids)).all() : [];
  const ordered = ids.map((id) => rows.find((r) => r.content_item_id === id)).filter((r): r is (typeof rows)[number] => !!r);
  if (!ordered.length) return { refused: "Nothing in the library matched, so there is nothing to write from." };
  const run = await gateway.generate(
    contentRetrievalAndResponseDraftTask,
    {
      requirement_id: "library-question",
      requirement_text: question,
      parent_context: null,
      retrieved_sources: ordered.map((r) => ({ source_object_type: "content_item", source_object_id: r.content_item_id, text: frozenSlice({ title: r.title, body: r.content_text_or_reference }, question) })),
      format_constraints: "A short answer a writer can adapt: plain sentences, no headings.",
      drafting_rule: draftingRuleLines(readCertificationSet(db)),
      source_standing: sourceStanding(ordered, new Set(), sourceNotes(db, ordered.map((r) => r.content_item_id))),
    },
    { rfp_id: null, correlation_id, source_reference_ids: ordered.map((r) => r.content_item_id), ...(spend_owner ? { spend_owner, via: "button" as const } : {}) },
  );
  const cost_usd = run.usage.cost_usd ?? 0;
  if (run.output.status !== "ok" || !run.output.result) return { refused: run.output.failure?.summary ?? "The library does not answer this safely. Ask the entry's owner." };
  const out = run.output.result;
  return {
    text: bracketMarkers(out.response_text),
    sources: ordered.map((r, i) => ({ content_item_id: r.content_item_id, rank: i + 1 })),
    open_questions: out.open_questions,
    cost_usd,
    ai_run_id: run.ai_run_id,
  };
}

function foundOnly(by: Partial<Record<string, number>> | undefined): { found_only?: "meaning" | "expanded" } {
  if (!by || by.words) return {};
  if (by.meaning && !by.expanded) return { found_only: "meaning" };
  if (by.expanded && !by.meaning) return { found_only: "expanded" };
  return {};
}
