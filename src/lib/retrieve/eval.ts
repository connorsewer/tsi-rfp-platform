import { createHash } from "node:crypto";
import type { Db } from "@/lib/domain/db";
import { rawClient } from "./fts";
import { UNUSABLE_QUALITY, UNUSABLE_TRUST, searchContent } from "./search";
import { poolCandidates, type CandidateFilters } from "./candidates";
import { expansionText } from "./expand";
import { notPracticeRaw } from "@/lib/tour/practice-scope";
import { APPROVED_SQL_LIST } from "@/lib/review/approved";

/**
 * D-080. The retrieval test: questions whose right answer is known, asked of the search, scored by
 * where the right answer lands. Two sources, both already in the library:
 * - `alternate`: Responsive's alternate questions for an entry (and the title the clean-up replaced).
 *   They are real rewordings, so they are asked held out: the caller rebuilds the word index on a
 *   copy of the database without them (`reindexAll(db, { omitAlternates: true })`).
 * - `approved`: an approved or final answer's requirement, with the library entries its claims cite.
 * Read-only on whatever database it is given. scripts/eval-retrieval.ts runs it on a copy.
 */

export interface GoldenCase {
  id: string;
  source: "alternate" | "approved";
  question: string;
  /** Any of these counts as found: the entry and its folded copies, or every entry the answer cited. */
  expected: string[];
  filters: CandidateFilters;
}

const hashOrder = (s: string) => createHash("sha256").update(s).digest("hex");

interface ItemRow {
  id: string;
  title: string;
  metadata: string;
  trust_status: string;
}

function usableIds(db: Db): Set<string> {
  const rows = rawClient(db)
    .prepare(
      `SELECT content_item_id AS id FROM content_items c
       WHERE trust_status NOT IN (${UNUSABLE_TRUST.map(() => "?").join(", ")})
         AND json_extract(metadata, '$.refine.duplicate_of') IS NULL
         AND NOT EXISTS (SELECT 1 FROM json_each(c.metadata, '$.refine.quality') WHERE value IN (${UNUSABLE_QUALITY.map(() => "?").join(", ")}))`,
    )
    .all(...UNUSABLE_TRUST, ...UNUSABLE_QUALITY) as Array<{ id: string }>;
  return new Set(rows.map((r) => r.id));
}

/** Alternate questions of usable entries, at most `max`, picked the same way every run. */
export function goldenFromAlternates(db: Db, max = 400): GoldenCase[] {
  const usable = usableIds(db);
  const rows = rawClient(db).prepare(`SELECT content_item_id AS id, title, metadata, trust_status FROM content_items`).all() as ItemRow[];
  const foldedInto = new Map<string, string[]>();
  for (const r of rows) {
    const dup = (JSON.parse(r.metadata || "{}") as { refine?: { duplicate_of?: string } }).refine?.duplicate_of;
    if (dup) foldedInto.set(dup, [...(foldedInto.get(dup) ?? []), r.id]);
  }
  const titles = new Set(rows.map((r) => norm(r.title)));
  const cases: GoldenCase[] = [];
  for (const r of rows) {
    if (!usable.has(r.id)) continue;
    const alts = String((JSON.parse(r.metadata || "{}") as { alternate_questions?: unknown }).alternate_questions ?? "")
      .split("\n")
      .map((a) => a.trim())
      .filter((a) => a.split(/\s+/).length >= 4 && norm(a) !== norm(r.title) && !titles.has(norm(a)));
    for (const [i, a] of alts.entries()) {
      cases.push({ id: `alt:${r.id}:${i}`, source: "alternate", question: a, expected: [r.id, ...(foldedInto.get(r.id) ?? [])], filters: { usableOnly: true } });
    }
  }
  return cases.sort((a, b) => hashOrder(a.id).localeCompare(hashOrder(b.id))).slice(0, max);
}

/** Approved answers and the usable entries they cite. Entries written from the answer itself are left out, and so are practice RFPs (D-132). */
export function goldenFromApproved(db: Db, max = 400): GoldenCase[] {
  const usable = usableIds(db);
  const rows = rawClient(db)
    .prepare(
      `SELECT r.response_item_id AS id, q.requirement_text AS question, r.claims, r.source_content_item_ids AS sources
       FROM response_items r JOIN requirements q ON q.requirement_id = r.requirement_id
       WHERE r.status IN ${APPROVED_SQL_LIST} AND ${notPracticeRaw("r.rfp_id")}`,
    )
    .all() as Array<{ id: string; question: string; claims: string; sources: string }>;
  const ownOf = rawClient(db).prepare(`SELECT content_item_id AS id FROM content_items WHERE origin = 'rfp_answer' AND origin_ref = ?`);
  const cases: GoldenCase[] = [];
  for (const r of rows) {
    const cited = new Set<string>();
    for (const c of JSON.parse(r.claims || "[]") as Array<{ source_ids?: string[] }>) for (const s of c.source_ids ?? []) cited.add(s);
    for (const s of JSON.parse(r.sources || "[]") as string[]) cited.add(s);
    const own = new Set((ownOf.all(r.id) as Array<{ id: string }>).map((x) => x.id));
    const expected = [...cited].filter((id) => usable.has(id) && !own.has(id));
    if (expected.length && r.question.trim()) cases.push({ id: `ans:${r.id}`, source: "approved", question: r.question, expected, filters: { usableOnly: true } });
  }
  return cases.sort((a, b) => hashOrder(a.id).localeCompare(hashOrder(b.id))).slice(0, max);
}

function norm(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export type EvalArm = "words" | "expanded" | "meaning" | "pooled";

export interface EvalInputs {
  /** Expansion terms per question text (expand.ts), when the run has a gateway. */
  expansions?: Map<string, string[]>;
  /** Meaning-search ids per question text, when the run has vectors. */
  meaning?: Map<string, string[]>;
  depth?: number;
}

export interface ArmScore {
  cases: number;
  top1: number;
  top5: number;
  top20: number;
  top30: number;
  mrr: number;
}

export interface EvalReport {
  by_source: Record<string, Partial<Record<EvalArm, ArmScore>>>;
  misses: Array<{ id: string; question: string; words_rank: number | null; pooled_rank: number | null }>;
}

/** Where the first expected id lands in each way of finding (1-based, null when absent). */
export function runEval(db: Db, cases: GoldenCase[], inputs: EvalInputs = {}): EvalReport {
  const depth = inputs.depth ?? 20;
  const ranks: Record<string, Partial<Record<EvalArm, Array<number | null>>>> = {};
  const misses: EvalReport["misses"] = [];
  const firstOf = (ids: string[], expected: Set<string>) => {
    const i = ids.findIndex((id) => expected.has(id));
    return i < 0 ? null : i + 1;
  };
  for (const c of cases) {
    const exp = new Set(c.expected);
    const bucket = (ranks[c.source] ??= {});
    const push = (arm: EvalArm, r: number | null) => (bucket[arm] ??= []).push(r);
    const words = searchContent(db, { query: c.question, ...c.filters, limit: depth, snippets: false }).map((h) => h.content_item_id);
    push("words", firstOf(words, exp));
    const expansion = inputs.expansions?.get(c.question);
    if (inputs.expansions) {
      const ex = expansion?.length ? searchContent(db, { query: `${expansionText(expansion)} ${c.question}`, ...c.filters, limit: depth, snippets: false }).map((h) => h.content_item_id) : words;
      push("expanded", firstOf(ex, exp));
    }
    const meaning = inputs.meaning?.get(c.question);
    if (inputs.meaning) push("meaning", firstOf(meaning ?? [], exp));
    const pooled = poolCandidates(db, { question: c.question, filters: c.filters, expansion, meaning, depth }).map((h) => h.content_item_id);
    const pr = firstOf(pooled, exp);
    push("pooled", pr);
    const wr = firstOf(words, exp);
    if (wr === null || (pr !== null && pr > 5) || pr === null) misses.push({ id: c.id, question: c.question, words_rank: wr, pooled_rank: pr });
  }
  const score = (rs: Array<number | null>): ArmScore => {
    const n = rs.length || 1;
    const at = (k: number) => Math.round((1000 * rs.filter((r) => r !== null && r <= k).length) / n) / 10;
    return { cases: rs.length, top1: at(1), top5: at(5), top20: at(20), top30: at(30), mrr: Math.round((1000 * rs.reduce<number>((s, r) => s + (r ? 1 / r : 0), 0)) / n) / 1000 };
  };
  const by_source: EvalReport["by_source"] = {};
  for (const [src, arms] of Object.entries(ranks)) {
    by_source[src] = {};
    for (const [arm, rs] of Object.entries(arms)) by_source[src][arm as EvalArm] = score(rs ?? []);
  }
  return { by_source, misses };
}
