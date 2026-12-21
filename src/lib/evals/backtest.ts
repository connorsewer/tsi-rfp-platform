import crypto from "node:crypto";
import fs from "node:fs";
import { and, eq, inArray } from "drizzle-orm";
import type { AiGateway, AiRunResult, AiTask, GenerateOptions, JudgeOptions, JudgeQuestion } from "@/lib/ai-gateway/contracts";
import type { EmbedContext } from "@/lib/ai-gateway/embedding-model";
import { backtestGraderTask, type BacktestGrade } from "@/lib/ai-gateway/tasks/backtest-grader";
import type { Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { RETIRED_TRUST } from "@/lib/domain/trust-sets";
import { draftResponse } from "@/lib/draft/draft";
import { gramShare, grams, lastAppEdits, SAME_SHARE, trueAsOf, wordingShare, WordingIndex } from "@/lib/library/shipped";
import { indexedCount, meaningOn } from "@/lib/retrieve/embeddings";
import { reindexAll } from "@/lib/retrieve/fts";
import { proseText } from "@/lib/text/rich";

/**
 * D-512. The Library backtest: questions TSI answered in bids it sent, drafted again from a copy of
 * today's Library, and graded against what TSI sent. It runs only on a copy of the database
 * (`scripts/eval-backtest.ts` makes one); the case file holds client text and stays out of git.
 *
 * Unlike the drafting eval (`./draft-eval.ts`), which replays one task on the UI fixture for CI, the
 * backtest runs retrieval as live does (expansion, meaning search, rerank), is paid once, and keeps
 * its results file as the record. Each row says which retrieval steps ran, so a quiet fall back to
 * word search shows.
 */

/** One sent question and answer, as `past-proposals/pieces.jsonl` holds them. */
export interface SentPiece {
  kind: "question" | "section";
  question: string;
  answer: string;
  bid_key: string;
  buyer: string;
  sector?: string | null;
  entity?: string | null;
  line_of_business?: string | null;
  shipped_on: string;
  ordinal?: number;
}

export const MIN_QUESTION_CHARS = 40;
export const MAX_ANSWER_CHARS = 15_000;
const OWN_WORDS = /\b(TSI|FACS|RevIQ|our|we|us)\b/i;
const SUMMARY = /\b(executive summary|cover letter|letter of transmittal|transmittal letter)\b/i;

export type PieceTag = "kept" | "short_label" | "whole_section" | "summary" | "section" | "answer_fragment";

/** Why a piece is left out of the scored set, or "kept". A piece asking several things is kept and tagged apart. */
export function tagPiece(p: SentPiece): PieceTag {
  if (p.kind === "section") return "section";
  if (p.question.trim().length < MIN_QUESTION_CHARS) return "short_label";
  if (p.answer.length > MAX_ANSWER_CHARS) return "whole_section";
  if (SUMMARY.test(p.question)) return "summary";
  // The Word reader sometimes takes a bold lead-in of TSI's own answer for the question.
  if (!p.question.includes("?") && OWN_WORDS.test(p.question.split(/\s+/).slice(0, 6).join(" "))) return "answer_fragment";
  return "kept";
}

export const manyParts = (q: string) => (q.match(/\?/g) ?? []).length > 1;

export function readPieces(file: string): SentPiece[] {
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as SentPiece);
}

/**
 * Takes every trace of the test bids out of the copy before anything drafts:
 *  - their sent answers leave `shipped_answers`, so Sent before (D-378) cannot rank their own words up;
 *  - an entry whose words were written after a test bid went out and that repeats that bid's answer
 *    (a sent-proposal entry, or a next version made from it, D-380) is retired for the run.
 * Entries written before the bid went out stay: reusing them is what the Library is for.
 * Returns the retired entry ids per bid, so each bid drafts without its own.
 */
export function removeLeaks(db: Db, pieces: SentPiece[]): Map<string, Set<string>> {
  const bids = [...new Set(pieces.map((p) => p.bid_key))];
  if (bids.length) db.delete(S.shipped_answers).where(inArray(S.shipped_answers.bid_key, bids)).run();
  const items = db
    .select({ id: S.content_items.content_item_id, text: S.content_items.content_text_or_reference, created_at: S.content_items.created_at, metadata: S.content_items.metadata, trust: S.content_items.trust_status })
    .from(S.content_items)
    .all()
    .filter((i) => !(RETIRED_TRUST as readonly string[]).includes(i.trust));
  const edits = lastAppEdits(db);
  const asOf = new Map(items.map((i) => [i.id, trueAsOf(i, edits.get(i.id) ?? null)] as const));
  const itemGrams = items.map((i) => ({ id: i.id, asOf: asOf.get(i.id) ?? "", g: grams(i.text ?? "") }));
  const out = new Map<string, Set<string>>();
  for (const p of pieces) {
    const sent = grams(p.answer);
    const day = p.shipped_on.slice(0, 10);
    // Any entry that leans on the sent answer (or the answer on it), written on or after the day the bid went out.
    for (const i of itemGrams) {
      if (i.asOf < day) continue;
      if (gramShare(i.g, sent) >= 0.5 || gramShare(sent, i.g) >= 0.5) {
        const set = out.get(p.bid_key) ?? new Set<string>();
        set.add(i.id);
        out.set(p.bid_key, set);
      }
    }
  }
  return out;
}

/** The leak check on a draft: a cited source that repeats this question's sent answer, written after it went out. */
export function leakedSources(db: Db, cited: string[], piece: SentPiece): string[] {
  if (!cited.length) return [];
  const rows = db.select({ id: S.content_items.content_item_id, text: S.content_items.content_text_or_reference, created_at: S.content_items.created_at, metadata: S.content_items.metadata }).from(S.content_items).where(inArray(S.content_items.content_item_id, cited)).all();
  const edits = lastAppEdits(db, cited);
  return rows.filter((r) => trueAsOf(r, edits.get(r.id) ?? null) >= piece.shipped_on.slice(0, 10) && wordingShare(piece.answer, proseText(r.text ?? "")) >= SAME_SHARE).map((r) => r.id);
}

/**
 * Which retrieval steps ran, per correlation id. The meaning search embeds a question under one shared
 * id ("meaning-search"), so it is checked once for the run (`meaningSearchReady`), not per question.
 */
export type Steps = { expand: number; embed: number; rerank: number; draft: number; other: string[] };

/** The live gateway with a record of every call, by correlation id. */
export function recordingGateway(live: AiGateway, steps: Map<string, Steps>): AiGateway {
  const at = (id: string) => {
    let s = steps.get(id);
    if (!s) steps.set(id, (s = { expand: 0, embed: 0, rerank: 0, draft: 0, other: [] }));
    return s;
  };
  return {
    async generate<TInput, TOutput>(task: AiTask<TInput, TOutput>, input: TInput, opts: GenerateOptions): Promise<AiRunResult<TOutput>> {
      const s = at(opts.correlation_id);
      if (task.id === "AI-TASK-013") s.expand++;
      else if (task.id === "AI-TASK-009") s.draft++;
      else s.other.push(task.id);
      return live.generate(task, input, opts);
    },
    async judge(state: Record<string, unknown>, questions: JudgeQuestion[], opts: JudgeOptions) {
      at(opts.correlation_id).rerank++;
      return live.judge(state, questions, opts);
    },
    ...(live.embed
      ? {
          embed: async (texts: string[], ctx: EmbedContext) => {
            at(ctx.correlation_id).embed++;
            return live.embed!(texts, ctx);
          },
        }
      : {}),
  };
}

export type BacktestResult = BacktestGrade["result"];
export type BacktestReason = "none" | "gap" | "wrong_source" | "old_content" | "bid_specific";

export interface BacktestRow {
  bid_key: string;
  buyer: string;
  sector: string;
  line_of_business: string;
  shipped_on: string;
  question: string;
  many_parts: boolean;
  /** Code's own: ok, declined (nothing relevant), skipped (the app called no model). */
  draft_status: string;
  /** The first draft as a writer would read it, so a person can check the grade. */
  draft: string;
  result: BacktestResult;
  reason: BacktestReason;
  missing: string;
  /** False when the grader declined; the row is listed but not counted. */
  graded: boolean;
  cited: string[];
  /** The entry sharing the most of the sent answer's wording, and how much. */
  closest_entry: string | null;
  closest_share: number;
  closest_cited: boolean;
  leaked: string[];
  retired_for_bid: number;
  steps: Steps;
  cost_usd: number;
}

/**
 * A miss's reason. The grader says what is missing; code says whether the Library held it: when the
 * entry closest to the sent answer repeats most of it and the draft did not cite it, the source was
 * there and retrieval chose another.
 */
export function reasonFor(grade: BacktestGrade, closest: { share: number; cited: boolean }): BacktestReason {
  if (grade.result === "usable") return "none";
  if (grade.reason === "bid_specific") return "bid_specific";
  if (grade.reason === "old_content") return "old_content";
  return closest.share >= 0.5 && !closest.cited ? "wrong_source" : "gap";
}

const LOB = new Set(["HCRCM", "ARM", "CXBPO", "DEBTNEXT", "LOAN_SERVICING", "TSI_CANADA", "VETVANTAGE", "OTHER"]);

/** Drafts one bid's questions on the copy, with that bid's own later entries retired for the run, and grades each. */
export async function backtestBid(db: Db, gateway: AiGateway, pieces: SentPiece[], retired: Set<string>, opts: { concurrency?: number; notes?: string; onRow?: (r: BacktestRow) => void; stop?: () => boolean } = {}): Promise<BacktestRow[]> {
  const first = pieces[0];
  const before = retired.size
    ? db.select({ id: S.content_items.content_item_id, trust: S.content_items.trust_status }).from(S.content_items).where(inArray(S.content_items.content_item_id, [...retired])).all()
    : [];
  if (retired.size) {
    db.update(S.content_items).set({ trust_status: "archived" }).where(inArray(S.content_items.content_item_id, [...retired])).run();
    reindexAll(db);
  }
  const rfp_id = crypto.randomUUID();
  const lob = first.line_of_business && LOB.has(first.line_of_business) ? first.line_of_business : "OTHER";
  db.insert(S.rfp_opportunities)
    .values({ rfp_id, rfp_name: `Backtest: ${first.bid_key}`, issuer_name: first.buyer, lifecycle_state: "pursue_approved", drafting_notes: opts.notes ?? null, line_of_business: lob as (typeof S.rfp_opportunities.$inferInsert)["line_of_business"], entity: (first.entity ?? null) as (typeof S.rfp_opportunities.$inferInsert)["entity"] })
    .run();
  const index = new WordingIndex(
    db
      .select({ id: S.content_items.content_item_id, text: S.content_items.content_text_or_reference, trust: S.content_items.trust_status })
      .from(S.content_items)
      .all()
      .filter((i) => !(RETIRED_TRUST as readonly string[]).includes(i.trust))
      .map((i) => ({ content_item_id: i.id, text: proseText(i.text ?? "") })),
  );
  const steps = new Map<string, Steps>();
  const rec = recordingGateway(gateway, steps);
  const rows: BacktestRow[] = [];
  const queue = [...pieces];
  const worker = async () => {
    for (let p = queue.shift(); p && !opts.stop?.(); p = queue.shift()) {
      const requirement_id = crypto.randomUUID();
      const correlation_id = `backtest-${requirement_id}`;
      db.insert(S.requirements).values({ requirement_id, rfp_id, requirement_text: p.question, normalized_requirement: p.question.toLowerCase(), category: "other" }).run();
      let cost = 0;
      const res = await draftResponse(db, rec, { rfp_id, requirement_id, correlation_id });
      cost += res.cost_usd;
      const item = res.response_item;
      const draft = item ? proseText(item.response_text) : null;
      const cited = item?.source_content_item_ids ?? [];
      const closest = index.best(p.answer);
      const closestCited = !!closest && cited.includes(closest.content_item_id);
      let grade: BacktestGrade;
      let graded = true;
      if (!draft) grade = { result: "nothing", reason: "missing", missing: (res.reason ?? "").slice(0, 300) };
      else {
        const g = await rec.generate(backtestGraderTask, { question: p.question, sent_answer: p.answer, draft }, { rfp_id, correlation_id: `${correlation_id}-grade` });
        cost += g.usage.cost_usd ?? 0;
        graded = g.output.status === "ok" && !!g.output.result;
        grade = g.output.result ?? { result: "rewrite", reason: "missing", missing: "The grader declined to grade." };
      }
      const row: BacktestRow = {
        bid_key: p.bid_key,
        buyer: p.buyer,
        sector: p.sector ?? "",
        line_of_business: p.line_of_business ?? "",
        shipped_on: p.shipped_on,
        question: p.question,
        many_parts: manyParts(p.question),
        draft_status: res.status,
        draft: draft ?? "",
        result: grade.result,
        reason: reasonFor(grade, { share: closest?.share ?? 0, cited: closestCited }),
        missing: grade.missing,
        graded,
        cited,
        closest_entry: closest?.content_item_id ?? null,
        closest_share: closest ? Math.round(closest.share * 100) / 100 : 0,
        closest_cited: closestCited,
        leaked: leakedSources(db, cited, p),
        retired_for_bid: retired.size,
        steps: steps.get(correlation_id) ?? { expand: 0, embed: 0, rerank: 0, draft: 0, other: [] },
        cost_usd: cost,
      };
      rows.push(row);
      opts.onRow?.(row);
    }
  };
  await Promise.all(Array.from({ length: opts.concurrency ?? 3 }, worker));
  for (const b of before) db.update(S.content_items).set({ trust_status: b.trust }).where(and(eq(S.content_items.content_item_id, b.id))).run();
  if (before.length) reindexAll(db);
  return rows;
}

export interface BacktestSummary {
  questions: number;
  /** Drafted but not graded (the grader declined): listed in the rows, left out of every count here. */
  ungraded: number;
  by_result: Record<string, number>;
  by_reason: Record<string, number>;
  /** Usable plus small edits, over every scored question. */
  near_ready: number;
  per_bid: Array<{ bid_key: string; questions: number; near_ready: number }>;
  /** Drafted rows where retrieval fell back: no question expansion or no rerank. */
  fell_back: number;
  leaks: number;
  cost_usd: number;
}

export function summarize(all: BacktestRow[]): BacktestSummary {
  const rows = all.filter((r) => r.graded);
  const count = <K extends string>(f: (r: BacktestRow) => K) => rows.reduce<Record<string, number>>((m, r) => ((m[f(r)] = (m[f(r)] ?? 0) + 1), m), {});
  const near = (rs: BacktestRow[]) => (rs.length ? Math.round((rs.filter((r) => r.result === "usable" || r.result === "small_edits").length / rs.length) * 1000) / 1000 : 0);
  const bids = [...new Set(rows.map((r) => r.bid_key))];
  return {
    questions: rows.length,
    ungraded: all.length - rows.length,
    by_result: count((r) => r.result),
    by_reason: count((r) => r.reason),
    near_ready: near(rows),
    per_bid: bids.map((b) => {
      const rs = rows.filter((r) => r.bid_key === b);
      return { bid_key: b, questions: rs.length, near_ready: near(rs) };
    }),
    fell_back: rows.filter((r) => r.draft_status === "ok" && (!r.steps.expand || !r.steps.rerank)).length,
    leaks: rows.filter((r) => r.leaked.length).length,
    cost_usd: Math.round(rows.reduce((s, r) => s + r.cost_usd, 0) * 100) / 100,
  };
}

/** Why the meaning search would not run on this copy, or null when it will: it is on, the gateway embeds, and entries have vectors. */
export function meaningSearchReady(db: Db, gateway: AiGateway): string | null {
  if (!meaningOn()) return "The meaning search is switched off (EMBEDDINGS).";
  if (!gateway.embed) return "The gateway has no embedding model.";
  if (indexedCount(db) === 0) return "No entry on this copy has a meaning vector.";
  return null;
}
