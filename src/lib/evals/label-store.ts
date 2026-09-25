import { and, asc, desc, eq, isNotNull, isNull, ne, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { jobs, judge_labels } from "@/lib/domain/schema";
import { policy } from "@/config/policy";
import { defineJobKind, enqueue } from "@/lib/chain/queue";
import { isJobLive, withExpiry, type JobRow } from "@/lib/extract/jobs";
import { judgeCandidates } from "./judge-candidates";
import { readPairs, scoreReads, type EvalPair, type EvalRead, type EvalScore, type Expected } from "./judge-eval";
import { pairId, samplePairs, toLabelCsv } from "./judge-labels";
import { readsFromJudgeEval, reportLines, type LineReport } from "./policy-lines";

/**
 * D-116 (AI gaps item 4). Measure before automating, in the app. Settings › System samples real
 * pairs from the app's own drafts (what the sentence check reads), a person labels them with one
 * key each, and Measure reads the labeled ones with the check's own Jev question: agreement, wrong
 * reds, wrong greens, and where the citation line would sit for the 2% target. The same labels
 * download as the sheet `scripts/eval-judge.ts --pairs` reads, so a labeled set can be committed.
 */

export const LABELS = ["supports", "says_nothing", "contradicts", "skip"] as const;
export type Label = (typeof LABELS)[number];
export const SAMPLE_SIZE = 200;
/** The target wrong-act share the policy report uses (docs/evals). */
export const TARGET = 0.02;
export const MEASURE_KIND = "judge_measure";

export type LabelPair = typeof judge_labels.$inferSelect;

export interface LabelProgress {
  total: number;
  labeled: number;
  skipped: number;
  left: number;
}

export function labelProgress(db: Db): LabelProgress {
  const rows = db.select({ label: judge_labels.label, n: sql<number>`count(*)` }).from(judge_labels).groupBy(judge_labels.label).all();
  const count = (f: (l: string | null) => boolean) => rows.filter((r) => f(r.label)).reduce((n, r) => n + Number(r.n), 0);
  const total = count(() => true);
  const skipped = count((l) => l === "skip");
  const left = count((l) => l === null);
  return { total, labeled: total - skipped - left, skipped, left };
}

/**
 * Adds up to `n` new pairs from the drafts, spread over what the check showed (`samplePairs`).
 * Pairs already sampled keep their labels. Reads only; no model or judge calls.
 */
export function samplePairsIntoStore(db: Db, n = SAMPLE_SIZE): { added: number; available: number } {
  const { candidates } = judgeCandidates(db);
  const have = new Set(db.select({ id: judge_labels.pair_id }).from(judge_labels).all().map((r) => r.id));
  const fresh = candidates.filter((c) => !have.has(pairId(c.claim, c.passage)));
  const picked = samplePairs(fresh, n);
  for (const p of picked) {
    db.insert(judge_labels).values({ pair_id: p.id, claim: p.claim, passage: p.passage, source: p.source, shown: p.verdict }).onConflictDoNothing().run();
  }
  return { added: picked.length, available: new Set(fresh.map((c) => pairId(c.claim, c.passage))).size };
}

/** The next pair to label, in a stable order that says nothing about what the check showed. */
export function nextPair(db: Db): LabelPair | undefined {
  return db.select().from(judge_labels).where(isNull(judge_labels.label)).orderBy(asc(judge_labels.pair_id)).get();
}

/** The pair labeled last, for Undo. */
export function lastLabeled(db: Db): LabelPair | undefined {
  return db.select().from(judge_labels).where(isNotNull(judge_labels.label)).orderBy(desc(judge_labels.labeled_at)).get();
}

export type LabelResult = { ok: true } | { ok: false; error: string };

export function recordLabel(db: Db, input: { pair_id: string; label: string; note?: string; actor_id: string }): LabelResult {
  if (!(LABELS as readonly string[]).includes(input.label)) return { ok: false, error: "Pick supports, says nothing, contradicts or skip." };
  const row = db.select().from(judge_labels).where(eq(judge_labels.pair_id, input.pair_id)).get();
  if (!row) return { ok: false, error: "That pair isn't in the sample any more." };
  db.update(judge_labels)
    .set({ label: input.label, note: input.note?.trim() || null, labeled_by: input.actor_id, labeled_at: new Date().toISOString() })
    .where(eq(judge_labels.pair_id, input.pair_id))
    .run();
  return { ok: true };
}

/** Puts a pair back in the queue. */
export function clearLabel(db: Db, pair_id: string): LabelResult {
  const row = db.select().from(judge_labels).where(eq(judge_labels.pair_id, pair_id)).get();
  if (!row?.label) return { ok: false, error: "That pair has no label to undo." };
  db.update(judge_labels).set({ label: null, note: null, labeled_by: null, labeled_at: null }).where(eq(judge_labels.pair_id, pair_id)).run();
  return { ok: true };
}

/** The labeled pairs, skips left out, as the judge eval reads them. */
export function labeledEvalPairs(db: Db): EvalPair[] {
  return db
    .select()
    .from(judge_labels)
    .where(and(isNotNull(judge_labels.label), ne(judge_labels.label, "skip")))
    .orderBy(asc(judge_labels.pair_id))
    .all()
    .map((r) => ({ id: r.pair_id, claim: r.claim, source_passage: r.passage, expected: r.label as Expected, origin: r.labeled_by ?? "labeled" }));
}

const SHEET_WORD: Record<string, string> = { supports: "yes", says_nothing: "no", contradicts: "contradicts" };

/** The labels as the sheet scripts/eval-judge.ts reads (`--pairs`), to commit a labeled set. */
export function labelsCsv(db: Db): string {
  const rows = db.select().from(judge_labels).orderBy(asc(judge_labels.pair_id)).all();
  return toLabelCsv(rows.filter((r) => r.label !== "skip").map((r) => ({ id: r.pair_id, claim: r.claim, passage: r.passage, supported: r.label ? SHEET_WORD[r.label] : "", note: r.note ?? "", source: r.source })));
}

export interface Measurement {
  at: string;
  score: EvalScore;
  /** The citation line, green and red, at today's value and at the target. */
  lines: LineReport[];
  accept: number;
  /** Each pair's read, so the set can be committed as evals/judge/reads.json for CI (scripts/eval-ci.ts). */
  reads?: EvalRead[];
}

export function latestMeasureJob(db: Db): JobRow | undefined {
  return withExpiry(db.select().from(jobs).where(and(eq(jobs.kind, MEASURE_KIND), isNull(jobs.rfp_id))).orderBy(desc(jobs.created_at)).get());
}

export function latestMeasurement(db: Db): Measurement | null {
  const job = db.select().from(jobs).where(and(eq(jobs.kind, MEASURE_KIND), eq(jobs.status, "succeeded"))).orderBy(desc(jobs.created_at)).get();
  return (job?.result as Measurement | undefined) ?? null;
}

/** Starts a measurement: one Jev read per labeled pair; a pair read before reuses its stored read. */
export function startMeasure(db: Db, opts: { gateway?: AiGateway } = {}): { ok: true; job: JobRow } | { ok: false; error: string } {
  const pairs = labeledEvalPairs(db).length;
  if (!pairs) return { ok: false, error: "Label some pairs first. Measure reads the labeled ones." };
  if (isJobLive(latestMeasureJob(db))) return { ok: false, error: "A measurement is already running." };
  const job = enqueue(db, { kind: MEASURE_KIND, rfp_id: null, correlation_id: `judge-measure-${Date.now()}`, progress_message: `Reading ${pairs} labeled pairs` }, opts.gateway ? { gateway: opts.gateway } : undefined);
  return { ok: true, job };
}

defineJobKind(MEASURE_KIND, {
  async run({ db, gateway, job }) {
    const pairs = labeledEvalPairs(db);
    const accept = policy.drafting.citation_check_accept.value;
    const reads = await readPairs(gateway, pairs, { correlation_id: job.correlation_id, accept });
    const score = scoreReads(reads);
    const lines = reportLines(readsFromJudgeEval(reads), TARGET).filter((l) => l.line.path === "drafting.citation_check_accept");
    const result: Measurement = { at: new Date().toISOString(), score, lines, accept, reads };
    const message = score.failed === score.pairs ? "Jev didn't answer. Try again later." : `Read ${score.pairs - score.failed} of ${score.pairs} pairs: ${Math.round(score.agreement * 100)}% agree with the labels.`;
    db.update(jobs)
      .set({ status: score.failed === score.pairs ? "failed" : "succeeded", progress: 1, progress_message: message, result, finished_at: new Date().toISOString() })
      .where(eq(jobs.job_id, job.job_id))
      .run();
  },
});
