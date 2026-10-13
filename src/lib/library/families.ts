import { policy } from "@/config/policy";
import { createHash, randomUUID } from "node:crypto";
import { inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import type { JudgeFeature, JudgeQuestion, JudgeResult } from "@/lib/ai-gateway/contracts";
import { rawClient } from "@/lib/retrieve/fts";
import { candidatePairs, jaccard, normalize, shingles } from "@/lib/retrieve/refine";
import { readNoul } from "@/lib/ai-gateway/judge-read";
import { plainText } from "@/lib/text/rich";
import { isRetired } from "@/lib/domain/trust-sets";
import { APPROVED_TRUST } from "@/lib/domain/trust-sets";

/**
 * D-051. Answer families: the answers in the library that respond to the same buyer question in
 * different words or for different clients and lines of business ("What is your company
 * history?" is asked dozens of ways). A fold (D-027) hides a copy; a family hides nothing. It
 * names one main answer so a reviewer approves that once and reads each variant against it.
 *
 * Candidates come from the plain questions (the summarizer's, D-045, else the title) and from
 * the answer text; Jev decides whether each pair asks the same thing. Groups are stars around a
 * main answer, never chains, so "company history" does not drift into "company overview" and
 * then "ownership". Verdicts are cached on the pair's text in `metadata.family_judged`.
 */

/** Below these, a pair is not worth a Jev call. */
const QUESTION_FLOOR = 0.34;
const ANSWER_FLOOR = 0.3;
const JUDGE_CHARS = 700;

const ANSWER_TYPES = ["atomic_answer", "past_response_example"] as const;
const APPROVED = new Set<string>(APPROVED_TRUST);

const STOP = new Set(
  "a an and are as at be by can do does for from has have how i if in include including is it its of on or our please provide describe detail details explain list the their this to us we what when where which who will with would you your tsi company organization organizations firm vendor proposer bidder offeror contractor clientname".split(
    " ",
  ),
);

export interface FamilyMark {
  /** The main answer's id; equal to the item's own id on the main answer. */
  main_id: string;
  size: number;
  /** Jev's probability that this answer asks the same as the main one. Absent on the main. */
  probability?: number;
  at: string;
}

type Verdict = { p: number; calibrated: boolean };

export interface FamilyDeps {
  judge: (state: Record<string, unknown>, questions: JudgeQuestion[], opts: { rfp_id: null; correlation_id: string; feature?: JudgeFeature }, db: Db) => Promise<JudgeResult>;
}

export interface FamilyOptions {
  maxJudgeCalls?: number;
  concurrency?: number;
  now?: Date;
  onProgress?: (message: string) => void;
}

export interface FamilyReport {
  correlation_id: string;
  considered: number;
  candidates: number;
  families: number;
  in_families: number;
  largest: Array<{ main: string; size: number }>;
  judge_calls: number;
  failed: number;
  undecided: number;
  stopped: null | "judge_cap";
}

export function sameQuestion(): JudgeQuestion {
  return {
    kind: "noul",
    id: "same_question",
    question:
      "These are two entries from TSI's RFP answer library. Do question A and question B ask a buyer's same thing, so that answer B is a version of answer A (reworded, or written for another client or line of business) rather than an answer to a different question?",
  };
}

/** The question an answer answers, in plain words: the summarizer's when it wrote one. */
function plainQuestion(title: string, meta: Record<string, unknown>): string {
  const q = (meta.enrichment as { question?: string | null } | undefined)?.question;
  return q && q.trim() ? q.trim() : title;
}

/** Content words of a question, for candidate pairs. */
export function questionWords(text: string): Set<string> {
  return new Set(
    normalize(text)
      .split(" ")
      .filter((w) => w.length > 2 && !STOP.has(w))
      .map((w) => (w.length > 4 && w.endsWith("s") ? w.slice(0, -1) : w)),
  );
}

interface Item {
  id: string;
  question: string;
  body: string;
  trust: string;
  usage: number;
  updated: string;
  meta: Record<string, unknown>;
  key: string;
}

const parse = (v: unknown): unknown => (typeof v === "string" ? JSON.parse(v || "null") : v);

/** Main answer first: approved, then most used, then newest, then longest. */
function mainFirst(a: Item, b: Item): number {
  return Number(APPROVED.has(b.trust)) - Number(APPROVED.has(a.trust)) || b.usage - a.usage || b.updated.localeCompare(a.updated) || b.body.length - a.body.length || a.id.localeCompare(b.id);
}

export async function groupFamilies(db: Db, deps: FamilyDeps | null, opts: FamilyOptions = {}): Promise<FamilyReport> {
  const correlation_id = randomUUID();
  const now = (opts.now ?? new Date()).toISOString();
  const maxJudge = opts.maxJudgeCalls ?? 3_000;
  const say = (m: string) => opts.onProgress?.(m);
  const report: FamilyReport = { correlation_id, considered: 0, candidates: 0, families: 0, in_families: 0, largest: [], judge_calls: 0, failed: 0, undecided: 0, stopped: null };

  const rows = db
    .select({
      id: content_items.content_item_id,
      title: content_items.title,
      body: content_items.content_text_or_reference,
      trust: content_items.trust_status,
      usage: content_items.usage_count,
      meta: content_items.metadata,
    })
    .from(content_items)
    .where(inArray(content_items.content_type, [...ANSWER_TYPES]))
    .all();

  const all: Array<{ id: string; meta: Record<string, unknown> }> = [];
  const items: Item[] = [];
  for (const r of rows) {
    const meta = (parse(r.meta) ?? {}) as Record<string, unknown>;
    all.push({ id: r.id, meta });
    const refine = meta.refine as { duplicate_of?: string; quality?: string[] } | undefined;
    // Folded copies ride with their canonical answer; empty and pointer-only answers have nothing to compare.
    if (isRetired(r.trust) || refine?.duplicate_of || refine?.quality?.some((q) => q === "empty" || q === "pointer_only")) continue;
    const question = plainQuestion(r.title, meta);
    const body = r.body ?? "";
    items.push({
      id: r.id,
      question,
      body,
      trust: r.trust,
      usage: r.usage ?? 0,
      updated: String(meta.responsive_updated ?? meta.created_date ?? ""),
      meta,
      key: createHash("sha256").update(`${normalize(question)}\n${body}`, "utf8").digest("hex").slice(0, 32),
    });
  }
  report.considered = items.length;
  const byId = new Map(items.map((i) => [i.id, i]));

  const qWords = new Map(items.map((i) => [i.id, questionWords(i.question)]));
  const answers = new Map(items.map((i) => [i.id, shingles(i.body)]));
  const pairs = new Map<string, [string, string]>();
  for (const p of [...candidatePairs(qWords), ...candidatePairs(answers)]) pairs.set(p.join("|"), p);

  const cache = new Map<string, Map<string, Verdict>>();
  const cacheOf = (it: Item) => {
    let c = cache.get(it.id);
    if (!c) {
      c = new Map(Object.entries((it.meta.family_judged as Record<string, Verdict>) ?? {}));
      cache.set(it.id, c);
    }
    return c;
  };
  const pairKey = (a: Item, b: Item) => [a.key, b.key].sort().join(":");
  const cached = (a: Item, b: Item) => cacheOf(a).get(pairKey(a, b)) ?? cacheOf(b).get(pairKey(a, b));

  const edges = new Map<string, Map<string, number>>();
  const edge = (a: Item, b: Item, p: number) => {
    if (p < policy.library.family_accept.value) return;
    for (const [x, y] of [[a, b], [b, a]]) {
      const m = edges.get(x.id) ?? new Map<string, number>();
      m.set(y.id, p);
      edges.set(x.id, m);
    }
  };

  const queue: Array<{ a: Item; b: Item }> = [];
  for (const [ida, idb] of pairs.values()) {
    const a = byId.get(ida)!;
    const b = byId.get(idb)!;
    const sq = jaccard(qWords.get(ida)!, qWords.get(idb)!);
    const sa = jaccard(answers.get(ida)!, answers.get(idb)!);
    if (sq < QUESTION_FLOOR && sa < ANSWER_FLOOR) continue;
    report.candidates++;
    const v = cached(a, b);
    if (v) edge(a, b, v.p);
    else queue.push({ a, b });
  }

  // Jev, busiest pairs first, within the cap.
  queue.sort((x, y) => y.a.usage + y.b.usage - (x.a.usage + x.b.usage));
  if (deps && queue.length) {
    say(`${queue.length} pairs for Jev (cap ${maxJudge})`);
    let next = 0;
    const question = sameQuestion();
    const worker = async () => {
      while (next < queue.length) {
        if (report.judge_calls >= maxJudge) {
          report.stopped = "judge_cap";
          return;
        }
        const job = queue[next++];
        report.judge_calls++;
        try {
          const r = await deps.judge(
            {
              question_a: job.a.question.slice(0, 400),
              answer_a: plainText(job.a.body).slice(0, JUDGE_CHARS),
              question_b: job.b.question.slice(0, 400),
              answer_b: plainText(job.b.body).slice(0, JUDGE_CHARS),
            },
            [question],
            { rfp_id: null, correlation_id, feature: "library_families" },
            db,
          );
          const p = readNoul(r, question.id);
          if (p === null) throw new Error("The judge returned no probability.");
          const v: Verdict = { p: Math.round(p * 1000) / 1000, calibrated: r.calibrated };
          cacheOf(job.a).set(pairKey(job.a, job.b), v);
          edge(job.a, job.b, v.p);
        } catch {
          report.failed++;
        }
        if (report.judge_calls % 100 === 0) say(`${report.judge_calls} Jev calls`);
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, opts.concurrency ?? 8) }, worker));
  }
  report.undecided = queue.filter((j) => !cached(j.a, j.b)).length;

  // Stars: the busiest answer not yet placed is a main; its same-question neighbours join it.
  const placed = new Map<string, FamilyMark>();
  for (const main of [...items].filter((i) => edges.has(i.id)).sort(mainFirst)) {
    if (placed.has(main.id)) continue;
    const members = [...(edges.get(main.id) ?? new Map<string, number>())].filter(([id]) => !placed.has(id));
    if (!members.length) continue;
    const size = members.length + 1;
    placed.set(main.id, { main_id: main.id, size, at: now });
    for (const [id, p] of members) placed.set(id, { main_id: main.id, size, probability: p, at: now });
    report.families++;
    report.in_families += size;
    report.largest.push({ main: main.question.slice(0, 90), size });
  }
  report.largest = report.largest.sort((a, b) => b.size - a.size).slice(0, 15);

  // Write: every answer's mark (or none) and its verdict cache.
  const write = rawClient(db).transaction(() => {
    for (const { id, meta } of all) {
      const mark = placed.get(id);
      const judged = cache.get(id);
      const had = meta.family !== undefined;
      if (!mark && !had && !judged?.size) continue;
      const next: Record<string, unknown> = { ...meta };
      if (mark) next.family = mark;
      else delete next.family;
      if (judged?.size) next.family_judged = Object.fromEntries(judged);
      db.update(content_items).set({ metadata: next }).where(sql`${content_items.content_item_id} = ${id}`).run();
    }
  });
  write();
  return report;
}
