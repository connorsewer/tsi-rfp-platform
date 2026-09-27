import { policy } from "@/config/policy";
import { randomUUID } from "node:crypto";
import { textHash32 } from "@/lib/text/hash";
import { inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, workflow_events } from "@/lib/domain/schema";
import type { JudgeFeature, JudgeQuestion, JudgeResult } from "@/lib/ai-gateway/contracts";
import { ensureFts, indexContentItem, metadataTagText, rawClient, tagText } from "./fts";
import { readNoul } from "@/lib/ai-gateway/judge-read";
import { plainText } from "@/lib/text/rich";
import { isRetired } from "@/lib/domain/trust-sets";

/**
 * D-047. A person says a folded answer is not a duplicate. It is kept apart from every answer in
 * its fold, both ways, and the fold is recomputed from cached verdicts (no model calls), so it is
 * back in drafting at once. Logged as `content.edited` under the person.
 */
export async function keepSeparate(db: Db, input: { content_item_id: string; actor_id: string }): Promise<{ ok: true; separated: number } | { ok: false; message: string }> {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const read = (id: string) => db.select().from(content_items).where(sql`${content_items.content_item_id} = ${id}`).get();
  const item = read(input.content_item_id);
  const refine = (item?.metadata as { refine?: RefineState } | undefined)?.refine;
  if (!item || !refine?.duplicate_of) return { ok: false, message: "This entry isn't folded into another." };
  const canon = read(refine.duplicate_of);
  const fold = [refine.duplicate_of, ...(((canon?.metadata as { refine?: RefineState } | undefined)?.refine?.variants ?? []) as string[])].filter((id) => id !== item.content_item_id);
  const mark = (id: string, others: string[]) => {
    const row = read(id);
    if (!row) return;
    const meta = row.metadata as Record<string, unknown>;
    const kept = new Set([...arr(meta.refine_keep_separate), ...others]);
    db.update(content_items).set({ metadata: { ...meta, refine_keep_separate: [...kept] } }).where(sql`${content_items.content_item_id} = ${id}`).run();
  };
  mark(item.content_item_id, fold);
  for (const id of fold) mark(id, [item.content_item_id]);
  db.insert(workflow_events)
    .values({
      correlation_id: randomUUID(),
      event_type: "content.edited",
      actor_type: "user",
      actor_id: input.actor_id,
      related_object_type: "content_item",
      related_object_id: item.content_item_id,
      reason: "Not a duplicate: kept separate from the answer it was folded into.",
      metadata: { kept_separate_from: fold },
    })
    .run();
  await refineLibrary(db, null);
  return { ok: true, separated: fold.length };
}

/**
 * The refine pass (D-027): sifts the answer library after an import so drafting reads one
 * clean copy of each answer.
 *
 * - **Quality flags** (rules, free): an empty answer, an answer that only points elsewhere
 *   ("See attached"), and one carrying merge fields like [ClientName] (counted, not held
 *   against it). Drafting skips the first two.
 * - **Duplicates** fold into one canonical item: answers at `FOLD_LEXICAL` word-pair
 *   similarity or above fold on the words alone; answers between `JUDGE_BAND_MIN` and that go
 *   to TypeSafe Jev, which folds them at `policy.library.fold_accept` if either could stand in for the other.
 *   The canonical item is the one a person approved, else the one a person edited, else the
 *   newer text (Responsive's last update), else the most used (D-047). Two answers whose numbers
 *   differ never fold: they go to the conflict check instead, so a newer figure is never hidden. It takes on its duplicates' lines of business, subject areas and question
 *   wordings, so every way the question was asked still finds it. Folded items stay in the
 *   library, marked `refine.duplicate_of`; drafting skips them.
 * - **Conflicts**: two answers to the same question whose words differ go to Jev, which flags
 *   them at `policy.library.conflict_accept` if they state different facts, so a person can say which is current.
 *
 * Trust status is never touched, and nothing is deleted. A person's "keep separate"
 * (`metadata.refine_keep_separate`, ids; `keepSeparate` below) wins over any fold. Jev verdicts are cached per pair
 * of content hashes in `metadata.refine_judged`, so a rerun costs nothing until the text
 * changes; without a judge (the import runs it that way) only cached verdicts and the words
 * decide. Capped at `maxJudgeCalls` per run.
 */

export const FOLD_LEXICAL = 0.85;
export const JUDGE_BAND_MIN = 0.45;
export const SAME_QUESTION = 0.8;
export const DIFFERENT_ANSWER = 0.4;
/** "Yes", "No", "$0": answers this short are the same words for different questions, so they fold only when the questions match too. */
export const SHORT_ANSWER_WORDS = 15;

const ANSWER_TYPES = ["atomic_answer", "past_response_example"] as const;
const APPROVED = new Set(["approved_trusted", "approved_with_conditions"]);
const JUDGE_CHARS = 3_000;
const MAX_VARIANT_QUESTIONS = 25;

export type QualityFlag = "empty" | "pointer_only" | "placeholder";

export interface RefineState {
  /** The text these marks were computed from; a re-import drops them when it changes. */
  content_hash: string;
  at: string;
  quality: QualityFlag[];
  duplicate_of?: string;
  similarity?: number;
  how?: "lexical" | "jev";
  probability?: number;
  variants?: string[];
  variant_questions?: string[];
  conflicts_with?: Array<{ id: string; probability: number }>;
  /** Tags this pass added to a canonical item, so a later run can take them back. */
  tags_added?: { lob: string[]; domains: string[] };
}

type Verdict = { p: number; calibrated: boolean };

export interface RefineDeps {
  judge: (state: Record<string, unknown>, questions: JudgeQuestion[], opts: { rfp_id: null; correlation_id: string; feature?: JudgeFeature }, db: Db) => Promise<JudgeResult>;
}

export interface RefineOptions {
  maxJudgeCalls?: number;
  concurrency?: number;
  correlation_id?: string;
  now?: Date;
  onProgress?: (message: string) => void;
}

export interface RefineReport {
  correlation_id: string;
  considered: number;
  quality: Record<QualityFlag, number>;
  clusters: number;
  folded: number;
  folded_by_jev: number;
  conflicts: number;
  judge_calls: number;
  /** Pairs in the Jev band left undecided: no judge this run, or the cap was reached. */
  undecided: number;
  stopped: null | "judge_cap";
  failed: number;
  examples: {
    folds: Array<{ canonical: string; duplicate: string; similarity: number; how: "lexical" | "jev" }>;
    conflicts: Array<{ a: string; b: string; probability: number }>;
  };
}

// ------------------------------------------------------------ similarity

export function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/&amp;/g, "&")
    .replace(/[^a-z0-9%$&]+/g, " ")
    .trim();
}

/**
 * Word pairs. Pairs rather than triples because one changed word in a 40-word answer already
 * drops trigram similarity to about 0.5, below where a rewording should still reach Jev.
 * A text shorter than `k` words is one shingle.
 */
export function shingles(text: string, k = 2): Set<string> {
  const words = normalize(text).split(" ").filter(Boolean);
  const out = new Set<string>();
  if (words.length < k) {
    if (words.length) out.add(words.join(" "));
    return out;
  }
  for (let i = 0; i + k <= words.length; i++) out.add(words.slice(i, i + k).join(" "));
  return out;
}

const wordCount = (text: string) => normalize(text).split(" ").filter(Boolean).length;

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  const [small, large] = a.size < b.size ? [a, b] : [b, a];
  let both = 0;
  for (const s of small) if (large.has(s)) both++;
  return both / (a.size + b.size - both);
}

function fnv(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

const BANDS = 25;
const ROWS = 4;
const SEEDS = Array.from({ length: BANDS * ROWS }, (_, i) => [fnv(`a${i}`) | 1, fnv(`b${i}`)] as const);

function minhash(set: Set<string>): number[] {
  const sig = new Array<number>(SEEDS.length).fill(0xffffffff);
  for (const s of set) {
    const h = fnv(s);
    for (let i = 0; i < SEEDS.length; i++) {
      const v = (Math.imul(h, SEEDS[i][0]) + SEEDS[i][1]) >>> 0;
      if (v < sig[i]) sig[i] = v;
    }
  }
  return sig;
}

/**
 * Candidate pairs by locality-sensitive hashing: 25 bands of 4 rows catch pairs from about 0.45
 * similarity up, without comparing every pair (3,500 answers would be six million).
 */
export function candidatePairs(sets: Map<string, Set<string>>): Array<[string, string]> {
  const buckets = new Map<string, string[]>();
  for (const [id, set] of sets) {
    if (!set.size) continue;
    const sig = minhash(set);
    for (let b = 0; b < BANDS; b++) {
      const key = `${b}:${sig.slice(b * ROWS, b * ROWS + ROWS).join(",")}`;
      const bucket = buckets.get(key);
      if (bucket) bucket.push(id);
      else buckets.set(key, [id]);
    }
  }
  const pairs = new Set<string>();
  for (const ids of buckets.values()) {
    if (ids.length < 2 || ids.length > 200) continue; // a 200-wide bucket is boilerplate, not a duplicate
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) pairs.add(ids[i] < ids[j] ? `${ids[i]}|${ids[j]}` : `${ids[j]}|${ids[i]}`);
  }
  return [...pairs].map((p) => p.split("|") as [string, string]);
}

// --------------------------------------------------------------- quality

const POINTER = /^(please\s+)?(see|refer to|reference|as per)\b|\bsee (the )?(attached|attachment|exhibit|appendix|response to)\b|^(n\/?a|not applicable|none)\.?$/i;
const PLACEHOLDER = /\[[^\]\n]{2,40}\]|<<[^>\n]+>>|\{\{[^}\n]+\}\}|\bX{3,}\b|\bTBD\b/;

/** An answer that is only an attachment's file name ("TSI COI 2025.pdf;"): the file is not in the library. */
const ATTACHMENT_ONLY = /^(?:[^\n;]{1,150}\.(?:pdf|docx?|xlsx?|pptx?|csv|zip|msg|txt)\s*[;,]?\s*)+$/i;
/** Markers the import writes on purpose (D-045): a picture's place and the client's name. Not placeholders. */
const IMPORT_MARKERS = /\[image(?: \d+)?\]|\[ClientName\]/gi;

export function qualityFlags(body: string): QualityFlag[] {
  const t = body.trim();
  if (!t) return ["empty"];
  const out: QualityFlag[] = [];
  if (t.length < 160 && (POINTER.test(t) || ATTACHMENT_ONLY.test(t))) out.push("pointer_only");
  if (PLACEHOLDER.test(t.replace(IMPORT_MARKERS, ""))) out.push("placeholder");
  return out;
}

// ------------------------------------------------------------ judge calls

export function interchangeableQuestion(): JudgeQuestion {
  return {
    kind: "noul",
    id: "interchangeable",
    question:
      "These are two answers from TSI's RFP answer library. Could answer B be given in place of answer A, for the same question, without changing any fact, figure, name, date, line of business, scope or commitment TSI states?",
  };
}

export function contradictsQuestion(): JudgeQuestion {
  return {
    kind: "noul",
    id: "contradicts",
    question:
      "These two answers from TSI's RFP answer library respond to the same question. Do they state different facts for it (a different number, date, name, yes or no, certification or scope), so that at most one of them can be current?",
  };
}

// ------------------------------------------------------------------- run

interface Item {
  id: string;
  title: string;
  body: string;
  hash: string;
  trust: string;
  usage: number;
  last_used: string;
  lob: string[];
  domains: string[];
  meta: Record<string, unknown>;
  edited: boolean;
  /** Responsive's last update, else its created date: which text is newer. */
  updated: string;
}

/** Figures an answer states ("20 offices", "$1.5B", "99.5%"), normalized. Years count: a changed year is a changed fact. */
export function numbersIn(text: string): Set<string> {
  return new Set((text.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((n) => n.replace(/,/g, "").replace(/\.0+$/, "")));
}

/** D-047: both answers state figures and the figures differ. */
export function numbersDiffer(a: string, b: string): boolean {
  const x = numbersIn(a);
  const y = numbersIn(b);
  if (!x.size || !y.size || x.size !== y.size) return x.size > 0 && y.size > 0;
  for (const n of x) if (!y.has(n)) return true;
  return false;
}

const parse = (v: unknown): unknown => (typeof v === "string" ? JSON.parse(v || "null") : v);
const arr = (v: unknown) => (Array.isArray(parse(v)) ? (parse(v) as unknown[]).map(String) : []);
/**
 * Verdicts are about the answers, so they key on the answer text: a new title (the D-045 retitle)
 * keeps them. Older caches keyed on content_hash are still read.
 */
const bodyHash = (it: Item) => textHash32(it.body);
const pairKey = (kind: "same" | "conflict", a: Item, b: Item) => `${kind}:b:${[bodyHash(a), bodyHash(b)].sort().join(":")}`;
const oldPairKey = (kind: "same" | "conflict", a: Item, b: Item) => `${kind}:${[a.hash, b.hash].sort().join(":")}`;

/** Canonical first: a person's approval, then an in-app edit, then use, then recent use, then length. */
function better(a: Item, b: Item): number {
  return (
    Number(APPROVED.has(b.trust)) - Number(APPROVED.has(a.trust)) ||
    Number(b.edited) - Number(a.edited) ||
    b.updated.localeCompare(a.updated) ||
    b.usage - a.usage ||
    b.last_used.localeCompare(a.last_used) ||
    b.body.length - a.body.length ||
    a.id.localeCompare(b.id)
  );
}

export async function refineLibrary(db: Db, deps: RefineDeps | null, opts: RefineOptions = {}): Promise<RefineReport> {
  const correlation_id = opts.correlation_id ?? randomUUID();
  const now = (opts.now ?? new Date()).toISOString();
  const maxJudge = opts.maxJudgeCalls ?? 2_000;
  const say = (m: string) => opts.onProgress?.(m);
  const report: RefineReport = {
    correlation_id,
    considered: 0,
    quality: { empty: 0, pointer_only: 0, placeholder: 0 },
    clusters: 0,
    folded: 0,
    folded_by_jev: 0,
    conflicts: 0,
    judge_calls: 0,
    undecided: 0,
    stopped: null,
    failed: 0,
    examples: { folds: [], conflicts: [] },
  };

  const rows = db
    .select({
      id: content_items.content_item_id,
      title: content_items.title,
      body: content_items.content_text_or_reference,
      hash: content_items.content_hash,
      trust: content_items.trust_status,
      usage: content_items.usage_count,
      last_used: content_items.last_used_at,
      lob: content_items.line_of_business_tags,
      domains: content_items.domain_tags,
      meta: content_items.metadata,
    })
    .from(content_items)
    .where(inArray(content_items.content_type, [...ANSWER_TYPES]))
    .all();

  const items: Item[] = [];
  const outside: Item[] = [];
  for (const r of rows) {
    const meta = (parse(r.meta) ?? {}) as Record<string, unknown>;
    const it: Item = {
      id: r.id,
      title: r.title,
      body: r.body ?? "",
      hash: r.hash,
      trust: r.trust,
      usage: r.usage ?? 0,
      last_used: r.last_used ?? "",
      lob: arr(r.lob),
      domains: arr(r.domains),
      meta,
      edited: Boolean(meta.edited_in_app),
      updated: String(meta.responsive_updated ?? meta.created_date ?? ""),
    };
    (isRetired(r.trust) ? outside : items).push(it);
  }
  report.considered = items.length;
  const byId = new Map(items.map((i) => [i.id, i]));

  // 1. Quality.
  const flags = new Map<string, QualityFlag[]>();
  for (const it of items) {
    const f = qualityFlags(it.body);
    flags.set(it.id, f);
    for (const q of f) report.quality[q]++;
  }
  const comparable = items.filter((i) => !flags.get(i.id)!.some((f) => f === "empty" || f === "pointer_only"));

  // 2. Candidate pairs on answers and on questions.
  const answerSets = new Map(comparable.map((i) => [i.id, shingles(i.body)]));
  const questionSets = new Map(comparable.map((i) => [i.id, shingles(i.title)]));
  const pairs = new Map<string, [string, string]>();
  for (const p of [...candidatePairs(answerSets), ...candidatePairs(questionSets)]) pairs.set(p.join("|"), p);
  say(`${comparable.length} answers compared, ${pairs.size} candidate pairs`);

  // 3. Classify each pair; queue the ones only Jev can decide.
  const cache = new Map<string, Map<string, Verdict>>(); // item id -> its refine_judged, updated in place
  const cacheOf = (it: Item) => {
    let c = cache.get(it.id);
    if (!c) {
      c = new Map(Object.entries((it.meta.refine_judged as Record<string, Verdict>) ?? {}));
      cache.set(it.id, c);
    }
    return c;
  };
  const cached = (kind: "same" | "conflict", a: Item, b: Item) =>
    cacheOf(a).get(pairKey(kind, a, b)) ?? cacheOf(b).get(pairKey(kind, a, b)) ?? cacheOf(a).get(oldPairKey(kind, a, b)) ?? cacheOf(b).get(oldPairKey(kind, a, b));
  const keepSeparate = (a: Item, b: Item) => arr(a.meta.refine_keep_separate).includes(b.id) || arr(b.meta.refine_keep_separate).includes(a.id);

  const folds: Array<{ a: Item; b: Item; similarity: number; how: "lexical" | "jev"; probability?: number }> = [];
  const conflicts: Array<{ a: Item; b: Item; probability: number }> = [];
  const queue: Array<{ kind: "same" | "conflict"; a: Item; b: Item; similarity: number }> = [];
  for (const [ida, idb] of pairs.values()) {
    const a = byId.get(ida)!;
    const b = byId.get(idb)!;
    const sa = jaccard(answerSets.get(ida)!, answerSets.get(idb)!);
    const sq = jaccard(questionSets.get(ida)!, questionSets.get(idb)!);
    const short = Math.min(wordCount(a.body), wordCount(b.body)) < SHORT_ANSWER_WORDS;
    const figures = numbersDiffer(a.body, b.body);
    if (sa >= JUDGE_BAND_MIN && figures && !keepSeparate(a, b)) {
      // Close wording, different figures: one of them is out of date. A person picks; nothing folds.
      const v = cached("conflict", a, b);
      if (v) {
        if (v.p >= policy.library.conflict_accept.value) conflicts.push({ a, b, probability: v.p });
      } else queue.push({ kind: "conflict", a, b, similarity: sa });
      continue;
    }
    if (sa >= JUDGE_BAND_MIN && !keepSeparate(a, b) && (!short || sq >= SAME_QUESTION)) {
      if (sa >= FOLD_LEXICAL) folds.push({ a, b, similarity: sa, how: "lexical" });
      else {
        const v = cached("same", a, b);
        if (v) {
          if (v.p >= policy.library.fold_accept.value) folds.push({ a, b, similarity: sa, how: "jev", probability: v.p });
        } else queue.push({ kind: "same", a, b, similarity: sa });
      }
      continue;
    }
    // A person kept these two apart (D-047, D-072): no conflict mark either.
    if (sq >= SAME_QUESTION && sa < DIFFERENT_ANSWER && !keepSeparate(a, b)) {
      const v = cached("conflict", a, b);
      if (v) {
        if (v.p >= policy.library.conflict_accept.value) conflicts.push({ a, b, probability: v.p });
      } else queue.push({ kind: "conflict", a, b, similarity: sa });
    }
  }

  // 4. Jev, most-used pairs first, within the cap.
  queue.sort((x, y) => y.a.usage + y.b.usage - (x.a.usage + x.b.usage));
  if (deps && queue.length) {
    say(`${queue.length} pairs for Jev (cap ${maxJudge})`);
    let next = 0;
    const worker = async () => {
      while (next < queue.length) {
        if (report.judge_calls >= maxJudge) {
          report.stopped = "judge_cap";
          return;
        }
        const job = queue[next++];
        report.judge_calls++;
        const question = job.kind === "same" ? interchangeableQuestion() : contradictsQuestion();
        try {
          const r = await deps.judge(
            {
              question_a: job.a.title.slice(0, 500),
              answer_a: plainText(job.a.body).slice(0, JUDGE_CHARS),
              question_b: job.b.title.slice(0, 500),
              answer_b: plainText(job.b.body).slice(0, JUDGE_CHARS),
            },
            [question],
            { rfp_id: null, correlation_id, feature: "library_refine" },
            db,
          );
          const p = readNoul(r, question.id);
          if (p === null) throw new Error("The judge returned no probability.");
          const v: Verdict = { p: Math.round(p * 1000) / 1000, calibrated: r.calibrated };
          cacheOf(job.a).set(pairKey(job.kind, job.a, job.b), v);
          if (job.kind === "same" && v.p >= policy.library.fold_accept.value) folds.push({ a: job.a, b: job.b, similarity: job.similarity, how: "jev", probability: v.p });
          if (job.kind === "conflict" && v.p >= policy.library.conflict_accept.value) conflicts.push({ a: job.a, b: job.b, probability: v.p });
        } catch {
          report.failed++;
        }
        if (report.judge_calls % 50 === 0) say(`${report.judge_calls} Jev calls`);
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, opts.concurrency ?? 8) }, worker));
  }
  report.undecided = queue.filter((j) => !cached(j.kind, j.a, j.b)).length;

  // 5. Clusters: union-find over the folds.
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    const p = parent.get(x) ?? x;
    if (p === x) return x;
    const root = find(p);
    parent.set(x, root);
    return root;
  };
  for (const f of folds) parent.set(find(f.a.id), find(f.b.id));
  const clusters = new Map<string, Item[]>();
  for (const f of folds) for (const it of [f.a, f.b]) {
    const root = find(it.id);
    const list = clusters.get(root) ?? [];
    if (!list.includes(it)) list.push(it);
    clusters.set(root, list);
  }
  const foldOf = new Map<string, (typeof folds)[number]>();
  for (const f of folds) {
    foldOf.set(`${f.a.id}|${f.b.id}`, f);
    foldOf.set(`${f.b.id}|${f.a.id}`, f);
  }

  const next = new Map<string, RefineState>();
  for (const it of items) next.set(it.id, { content_hash: it.hash, at: now, quality: flags.get(it.id) ?? [] });
  for (const members of clusters.values()) {
    members.sort(better);
    const [canon, ...rest] = members;
    report.clusters++;
    const c = next.get(canon.id)!;
    c.variants = rest.map((r) => r.id);
    const questions = new Set<string>();
    for (const r of rest) if (normalize(r.title) !== normalize(canon.title)) questions.add(r.title.trim());
    c.variant_questions = [...questions].slice(0, MAX_VARIANT_QUESTIONS);
    for (const r of rest) {
      const direct = foldOf.get(`${canon.id}|${r.id}`);
      const s = next.get(r.id)!;
      s.duplicate_of = canon.id;
      s.how = direct?.how ?? (folds.some((f) => (f.a === r || f.b === r) && f.how === "jev") ? "jev" : "lexical");
      s.similarity = Math.round(jaccard(answerSets.get(canon.id)!, answerSets.get(r.id)!) * 1000) / 1000;
      if (direct?.probability !== undefined) s.probability = direct.probability;
      report.folded++;
      if (s.how === "jev") report.folded_by_jev++;
      if (report.examples.folds.length < 25) report.examples.folds.push({ canonical: canon.title.slice(0, 90), duplicate: r.title.slice(0, 90), similarity: s.similarity, how: s.how });
    }
  }
  for (const k of conflicts) {
    // A conflict inside one cluster is already settled by the fold.
    if (next.get(k.a.id)!.duplicate_of === k.b.id || next.get(k.b.id)!.duplicate_of === k.a.id) continue;
    for (const [x, y] of [[k.a, k.b], [k.b, k.a]] as const) {
      const s = next.get(x.id)!;
      s.conflicts_with = [...(s.conflicts_with ?? []).filter((e) => e.id !== y.id), { id: y.id, probability: k.probability }];
    }
    report.conflicts++;
    if (report.examples.conflicts.length < 25) report.examples.conflicts.push({ a: k.a.title.slice(0, 90), b: k.b.title.slice(0, 90), probability: k.probability });
  }

  // 6. Write: take back what the last run added, add what this run found.
  ensureFts(db);
  const write = rawClient(db).transaction(() => {
    for (const it of [...items, ...outside]) {
      const prev = it.meta.refine as RefineState | undefined;
      const state = next.get(it.id) ?? null;
      const judged = cache.get(it.id);
      if (!prev && !state?.quality.length && !state?.variants && !state?.duplicate_of && !state?.conflicts_with && !judged) {
        // Nothing to record and nothing to take back.
        continue;
      }
      let lob = it.lob.filter((t) => !prev?.tags_added?.lob.includes(t));
      let domains = it.domains.filter((t) => !prev?.tags_added?.domains.includes(t));
      if (state?.variants?.length) {
        const variants = state.variants.map((v) => byId.get(v)!);
        const addLob = [...new Set(variants.flatMap((v) => v.lob))].filter((t) => !lob.includes(t));
        const addDomains = [...new Set(variants.flatMap((v) => v.domains))].filter((t) => !domains.includes(t));
        state.tags_added = { lob: addLob, domains: addDomains };
        lob = [...lob, ...addLob];
        domains = [...domains, ...addDomains];
      }
      const meta: Record<string, unknown> = { ...it.meta };
      if (state) meta.refine = state;
      else delete meta.refine;
      if (judged?.size) meta.refine_judged = Object.fromEntries(judged);
      db.update(content_items)
        .set({ metadata: meta, line_of_business_tags: lob, domain_tags: domains })
        .where(sql`${content_items.content_item_id} = ${it.id}`)
        .run();
      const reindex =
        JSON.stringify(prev?.variant_questions ?? []) !== JSON.stringify(state?.variant_questions ?? []) ||
        JSON.stringify(prev?.tags_added ?? null) !== JSON.stringify(state?.tags_added ?? null);
      if (reindex) {
        indexContentItem(db, { content_item_id: it.id, title: it.title, body: it.body, tags: tagText(metadataTagText(meta), lob, domains) });
      }
    }
  });
  write();

  db.insert(workflow_events)
    .values({
      correlation_id,
      event_type: "content.import_completed",
      actor_type: "system",
      actor_id: "retrieve.refineLibrary",
      metadata: { source: "refine", ...report, examples: undefined },
    })
    .run();
  return report;
}
