import { randomUUID } from "node:crypto";
import { sha256Hex } from "@/lib/text/hash";
import { and, desc, eq } from "drizzle-orm";
import { generateObject } from "ai";
import { TypeSafeClient, choice, noul, score } from "@typesafe-ai/sdk";
import type { EntryType, ScoreCriteria } from "@typesafe-ai/sdk";
import { z } from "zod";
import type { Db } from "@/lib/domain/db";
import { getDb } from "@/lib/domain/db";
import { ai_runs } from "@/lib/domain/schema";
import { BATCH_JUDGE_FEATURES, JudgeAnswerSchema, SpendCeilingError, type JudgeAnswer, type JudgeOptions, type JudgeQuestion, type JudgeResult } from "./contracts";
import type { JUDGE_ADAPTER } from "@/lib/domain/enums";
import { TASK_SCHEMA_VERSION } from "./task-schemas";
import { resolveModel } from "./providers";
import { getPrices, getTiers, priceFor } from "./settings";
import { guardJudgeState, wrapUntrusted } from "./trust-boundary";
import { cachedCall, callLimits } from "./gateway";
import { JudgeCallLimitError, ROUGH_MAX_OUTPUT_TOKENS, actualCostUsd, ensureJevAllowed, ensureSpendAllowed, estimateCostUsd, estimateInputTokens, jevCostUsd } from "./spend";
import { policy } from "@/config/policy";
import { captureCases } from "@/lib/evals/jev-cases";

/**
 * `AiGateway.judge` (work order item 6). Two adapters:
 * - `typesafe`: TypeSafe Jev, the SDK shape the spike found (docs/spikes/typesafe-citation-check-2026-09-22.md).
 * - `llm-fallback`: one `generateObject` call on the fast tier, `calibrated: false`.
 * Adapter choice: `opts.adapter` > `TYPESAFE_API_KEY` present ? typesafe : fallback.
 * D-159: on a hosted copy (Railway) a missing key never swaps in the fallback; the read throws
 * `JudgeUnavailableError`, which callers show as "not checked", like the daily limit.
 */
export async function judge(state: Record<string, unknown>, questions: JudgeQuestion[], opts: JudgeOptions, db: Db = getDb()): Promise<JudgeResult> {
  const adapter = opts.adapter ?? judgeAdapter();
  if (!adapter) throw new JudgeUnavailableError();
  if (opts.cache && opts.adapter !== "llm-fallback") {
    const stored = storedJudgeRead(db, state, questions);
    if (stored) return stored;
  }
  // Audit H12: lines a document plants for an AI reader are taken out before any judge sees the state.
  const guard = guardJudgeState(state);
  try {
    const result = await (adapter === "typesafe" ? judgeTypesafe(state, guard, questions, opts, db) : judgeFallback(guard.state, questions, opts, db));
    return guard.removed.length ? { ...result, planted_removed: guard.removed.length } : result;
  } catch (err) {
    // Audit A-04: a failed or timed-out read leaves a row too. The ceiling refusal already wrote its own.
    if (err instanceof JudgeCallLimitError) await logJevRefusal(db, state, questions, opts, err).catch(() => {});
    else if (!(err instanceof SpendCeilingError)) await logJudgeError(db, adapter, state, questions, opts, err).catch(() => {});
    throw err;
  }
}

/** D-159. The judge a read gets when the caller names none: Jev with a key, the fallback only off Railway (or JUDGE_FALLBACK=on), else none. */
export function judgeAdapter(env: Record<string, string | undefined> = process.env): (typeof JUDGE_ADAPTER)[number] | null {
  if (env.TYPESAFE_API_KEY) return "typesafe";
  if (!env.RAILWAY_ENVIRONMENT_NAME || env.JUDGE_FALLBACK === "on") return "llm-fallback";
  return null;
}

/** D-159. No Jev key on a hosted copy: the read is "not checked", never a stand-in verdict. */
export class JudgeUnavailableError extends Error {
  constructor() {
    super("Jev isn't set up on this site (no TYPESAFE_API_KEY), so nothing was checked");
    this.name = "JudgeUnavailableError";
  }
}

const refusalLogged = new Map<string, number>();

/**
 * Jev audit. A read the daily limit refused leaves one row per feature every ten minutes, so the
 * log shows what went unchecked without a batch run writing a row per item it skipped.
 */
async function logJevRefusal(db: Db, state: Record<string, unknown>, questions: JudgeQuestion[], opts: JudgeOptions, err: JudgeCallLimitError): Promise<void> {
  const key = opts.feature ?? "unlabelled";
  const last = refusalLogged.get(key);
  if (last !== undefined && Date.now() - last < 10 * 60_000) return;
  refusalLogged.set(key, Date.now());
  const tiers = await getTiers(db);
  await db.insert(ai_runs).values({
    ai_run_id: randomUUID(),
    rfp_id: opts.rfp_id,
    correlation_id: opts.correlation_id,
    task_id: "JUDGE",
    task_version: "1.0.0",
    kind: "judge",
    provider: tiers.fast.provider,
    model_id: jevModel(),
    tier: null,
    judge_adapter: "typesafe",
    prompt_hash: judgePromptHash(state, questions),
    schema_version: TASK_SCHEMA_VERSION,
    retrieval_snapshot_id: null,
    source_reference_ids: [],
    cost_usd: 0,
    status: "refused_ceiling",
    output: { feature: opts.feature ?? null },
    error: err.message.slice(0, 500),
  });
}

/** Jev audit. The pinned Jev version every read asks for (policy `spend.jev_model`; env TYPESAFE_MODEL overrides). */
export function jevModel(): string {
  return process.env.TYPESAFE_MODEL || policy.spend.jev_model.value;
}

async function logJudgeError(db: Db, adapter: JudgeAdapter, state: Record<string, unknown>, questions: JudgeQuestion[], opts: JudgeOptions, err: unknown): Promise<void> {
  const tiers = await getTiers(db);
  await db.insert(ai_runs).values({
    ai_run_id: randomUUID(),
    rfp_id: opts.rfp_id,
    correlation_id: opts.correlation_id,
    task_id: "JUDGE",
    task_version: "1.0.0",
    kind: "judge",
    provider: tiers.fast.provider,
    model_id: adapter === "typesafe" ? "jev" : tiers.fast.model_id,
    tier: adapter === "typesafe" ? null : "fast",
    judge_adapter: adapter,
    prompt_hash: judgePromptHash(state, questions),
    schema_version: TASK_SCHEMA_VERSION,
    retrieval_snapshot_id: null,
    source_reference_ids: [],
    cost_usd: 0,
    status: "error",
    output: { feature: opts.feature ?? null },
    error: String(err instanceof Error ? `${err.name}: ${err.message}` : err).slice(0, 500),
  });
}

type JudgeAdapter = (typeof JUDGE_ADAPTER)[number];

const sha256 = sha256Hex;

/**
 * The `prompt_hash` a TypeSafe judge run is logged under, so a caller can reuse a stored read (D-040).
 * A state with planted lines hashes apart (audit H12), so a read made before they were taken out is
 * never reused; a clean state hashes as it always has.
 */
export function judgePromptHash(state: Record<string, unknown>, questions: JudgeQuestion[]): string {
  return guardJudgeState(state).removed.length ? sha256(JSON.stringify({ state, questions, guard: 1 })) : sha256(JSON.stringify({ state, questions }));
}

/**
 * Audit A-07. The newest TypeSafe read of exactly this state and these questions, or null. Only
 * TypeSafe reads are reused: they are calibrated, and the fallback logs its runs under the hash
 * of its own prompt.
 */
export function storedJudgeRead(db: Db, state: Record<string, unknown>, questions: JudgeQuestion[]): JudgeResult | null {
  // AI plan phase 1: a read from an older Jev is not reused once a newer Jev has answered.
  const current = currentJevModel(db);
  const row = db
    .select({ ai_run_id: ai_runs.ai_run_id, output: ai_runs.output })
    .from(ai_runs)
    .where(
      and(
        eq(ai_runs.prompt_hash, judgePromptHash(state, questions)),
        eq(ai_runs.judge_adapter, "typesafe"),
        eq(ai_runs.status, "ok"),
        ...(current ? [eq(ai_runs.model_id, current)] : []),
      ),
    )
    .orderBy(desc(ai_runs.generated_at))
    .get();
  const output = row?.output as { answers?: JudgeAnswer[]; calibrated?: boolean; planted_removed?: string[] } | null;
  const answers = output?.answers;
  if (!row || !answers?.length) return null;
  const planted = output?.planted_removed?.length;
  return {
    adapter: "typesafe",
    // Backlog M11: a stored read keeps what was known when it was made.
    calibrated: output?.calibrated !== false,
    answers,
    usage: { input_tokens: 0, output_tokens: 0, cost_usd: 0, latency_ms: 0 },
    ai_run_id: row.ai_run_id,
    cached: true,
    ...(planted ? { planted_removed: planted } : {}),
  };
}

const jevModelSeen = new WeakMap<Db, { value: string | null; at: number }>();

/** The Jev version that answered most recently (for example jev-1.13.0), or null before any read. Remembered a minute per db. */
export function currentJevModel(db: Db): string | null {
  const memo = jevModelSeen.get(db);
  if (memo && Date.now() - memo.at < 60_000) return memo.value;
  const row = db
    .select({ model_id: ai_runs.model_id })
    .from(ai_runs)
    .where(and(eq(ai_runs.judge_adapter, "typesafe"), eq(ai_runs.status, "ok")))
    .orderBy(desc(ai_runs.generated_at))
    .get();
  const value = row?.model_id ?? null;
  jevModelSeen.set(db, { value, at: Date.now() });
  return value;
}

function rememberJev(db: Db, model: string): string {
  jevModelSeen.set(db, { value: model, at: Date.now() });
  return model;
}

// ------------------------------------------------------------ typesafe adapter

interface TypesafeNoulAnswer {
  noul: number;
}
interface TypesafeChoiceAnswer {
  choice: string;
  confidence: number;
  probabilities: Record<string, number>;
}
interface TypesafeScoreAnswer {
  score: number;
  confidence: number;
  probabilities?: Record<string, number>;
}

function buildTypesafeQuestions(questions: JudgeQuestion[]) {
  const out: Record<string, ReturnType<typeof choice> | ReturnType<typeof noul> | ReturnType<typeof score>> = {};
  for (const q of questions) {
    if (q.kind === "noul") {
      out[q.id] = q.criteria ? noul(q.question, q.criteria) : noul(q.question);
    } else if (q.kind === "choice") {
      const options: Record<string, string> = {};
      for (const opt of q.options) options[opt] = q.descriptions?.[opt] ?? opt;
      out[q.id] = choice(q.question, options);
    } else {
      // TypeSafe scores levels 0..n-1 by position in `criteria`; the contract scores min..max.
      // One criterion per level, in order; the answer is shifted back by `min` below.
      out[q.id] = score(q.question, scoreCriteria(q) as unknown as ScoreCriteria);
    }
  }
  return out;
}

/**
 * Backlog M11. A Jev read counts as calibrated only when every answer came back whole: a
 * probability from 0 to 1, a choice among the options asked, a score on the scale. Anything else
 * is labelled "estimated" like the fallback's, rather than trusted because TypeSafe sent it.
 */
export function jevCalibrated(questions: JudgeQuestion[], answers: JudgeAnswer[]): boolean {
  const unit = (p: unknown) => typeof p === "number" && Number.isFinite(p) && p >= 0 && p <= 1;
  return questions.every((q, i) => {
    const a = answers[i];
    if (!a || a.id !== q.id || a.kind !== q.kind) return false;
    if (a.kind === "noul") return unit(a.probability);
    if (a.kind === "choice") return q.kind === "choice" && q.options.includes(a.choice) && Object.values(a.probabilities ?? {}).every(unit);
    return q.kind === "score" && Number.isFinite(a.score) && a.score >= q.scale.min && a.score <= q.scale.max && Object.values(a.probabilities ?? {}).every(unit);
  });
}

/** One label per integer level from min to max; contract labels are used when they fit, else "level N". */
export function scoreCriteria(q: Extract<JudgeQuestion, { kind: "score" }>): string[] {
  const n = q.scale.max - q.scale.min + 1;
  const labels = q.scale.labels ?? [];
  return Array.from({ length: n }, (_, i) => labels[i] ?? `level ${q.scale.min + i}`);
}

/** TypeSafe score (0-based position, may be fractional) -> contract scale; probabilities re-keyed to contract levels. */
export function fromTypesafeScore(q: Extract<JudgeQuestion, { kind: "score" }>, a: TypesafeScoreAnswer): Extract<JudgeAnswer, { kind: "score" }> {
  const probabilities = a.probabilities
    ? Object.fromEntries(Object.entries(a.probabilities).map(([level, p]) => [String(q.scale.min + Number(level)), p]))
    : undefined;
  return { kind: "score", id: q.id, score: q.scale.min + a.score, probabilities, ...(typeof a.confidence === "number" ? { confidence: a.confidence } : {}) };
}

async function judgeTypesafe(
  state: Record<string, unknown>,
  guard: { state: Record<string, unknown>; removed: string[] },
  questions: JudgeQuestion[],
  opts: JudgeOptions,
  db: Db,
): Promise<JudgeResult> {
  // AI plan phase 1: past the day's limit the read is refused, never sent to the uncalibrated fallback.
  ensureJevAllowed(db, opts.feature !== undefined && BATCH_JUDGE_FEATURES.has(opts.feature));
  // Jev audit: pinned, so a TypeSafe release can't move every line without anyone deciding to.
  const client = new TypeSafeClient({ timeout: 30_000, defaultModel: jevModel() }); // apiKey from env TYPESAFE_API_KEY
  const tsQuestions = buildTypesafeQuestions(questions);

  const t0 = performance.now();
  const res = await client.systemOne({ state: guard.state as EntryType, questions: tsQuestions });
  const latencyMs = Math.round(performance.now() - t0);

  const answers: JudgeAnswer[] = questions.map((q) => {
    const raw = res.answers[q.id];
    if (q.kind === "noul") {
      const a = raw as unknown as TypesafeNoulAnswer;
      return { kind: "noul", id: q.id, probability: a.noul };
    }
    if (q.kind === "choice") {
      const a = raw as unknown as TypesafeChoiceAnswer;
      // Jev audit step 7: TypeSafe's confidence is kept, not dropped.
      return { kind: "choice", id: q.id, choice: a.choice, probabilities: a.probabilities, ...(typeof a.confidence === "number" ? { confidence: a.confidence } : {}) };
    }
    return fromTypesafeScore(q, raw as unknown as TypesafeScoreAnswer);
  });

  const calibrated = jevCalibrated(questions, answers);

  const tiers = await getTiers(db);
  const costPerCall = jevCostUsd(res.usage.input_tokens);
  const ai_run_id = randomUUID();

  await db.insert(ai_runs).values({
    ai_run_id,
    rfp_id: opts.rfp_id,
    correlation_id: opts.correlation_id,
    task_id: "JUDGE",
    task_version: "1.0.0",
    kind: "judge",
    // The enum has no TypeSafe value (work order item 6); record the configured fast-tier provider.
    provider: tiers.fast.provider,
    // The Jev version that answered (e.g. jev-1.13.0), so a model change shows in the run log.
    model_id: rememberJev(db, res.model || "jev"),
    tier: null,
    judge_adapter: "typesafe",
    prompt_hash: judgePromptHash(state, questions),
    schema_version: TASK_SCHEMA_VERSION,
    retrieval_snapshot_id: null,
    source_reference_ids: [],
    input_tokens: res.usage.input_tokens,
    output_tokens: res.usage.output_tokens,
    cost_usd: costPerCall,
    latency_ms: latencyMs,
    status: "ok",
    output: { answers, calibrated, typesafe_model: res.model, feature: opts.feature ?? null, ...(guard.removed.length ? { planted_removed: guard.removed.map((l) => l.slice(0, 300)) } : {}) },
    error: null,
  });

  // Jev audit step 4: a few reads near each line are kept for a person to label. Never costs a call or fails the read.
  try {
    captureCases(db, { feature: opts.feature, state: guard.state, questions, answers, rfp_id: opts.rfp_id, jev_model: res.model || null, calibrated });
  } catch {
    // The sample is a nicety; the read stands without it.
  }

  return {
    adapter: "typesafe",
    calibrated,
    answers,
    usage: { input_tokens: res.usage.input_tokens, output_tokens: res.usage.output_tokens, cost_usd: costPerCall, latency_ms: latencyMs },
    ai_run_id,
  };
}

// ------------------------------------------------------------ llm-fallback adapter

// Object root: OpenAI structured outputs reject a top-level array.
const JudgeAnswersSchema = z.object({ answers: z.array(JudgeAnswerSchema) });

async function judgeFallback(state: Record<string, unknown>, questions: JudgeQuestion[], opts: JudgeOptions, db: Db): Promise<JudgeResult> {
  const tiers = await getTiers(db);
  const { provider, model_id: modelId } = tiers.fast;

  const system = [
    "You are a calibrated judge. Answer each question about the supplied state.",
    "For a `noul` question, return a probability the answer is true.",
    "For a `choice` question, return the chosen option and a probability distribution over every option.",
    "For a `score` question, return a numeric score between scale.min and scale.max (inclusive), plus a probability per integer level keyed by the level number.",
    "Return one answer per question, in the same order, matching each question's `id` and `kind` exactly.",
  ].join("\n");
  const user = [
    `Questions (JSON):\n${JSON.stringify(questions, null, 2)}`,
    wrapUntrusted([{ source_object_type: "other", source_object_id: "judge_state", text: JSON.stringify(state) }]),
  ].join("\n\n");

  const prices = await getPrices(db);
  const price = priceFor(prices, modelId);
  const promptHash = sha256(`${system}\n\n${user}`);
  const estimateUsd = estimateCostUsd(estimateInputTokens(system + user), ROUGH_MAX_OUTPUT_TOKENS, price);

  await ensureSpendAllowed(
    provider,
    estimateUsd,
    {
      rfp_id: opts.rfp_id,
      correlation_id: opts.correlation_id,
      task_id: "JUDGE",
      task_version: "1.0.0",
      kind: "judge",
      model_id: modelId,
      tier: "fast",
      judge_adapter: "llm-fallback",
      prompt_hash: promptHash,
      schema_version: TASK_SCHEMA_VERSION,
    },
    db,
  );

  const model = resolveModel(provider, modelId);
  const t0 = performance.now();
  const result = await generateObject({ model, schema: JudgeAnswersSchema, ...cachedCall(provider, "JUDGE", system), prompt: user, temperature: 0, ...callLimits() });
  const latencyMs = Math.round(performance.now() - t0);

  const answers = result.object.answers;
  const usage = { input: result.usage.inputTokens ?? 0, output: result.usage.outputTokens ?? 0 };
  const cache = { read: result.usage.inputTokenDetails?.cacheReadTokens ?? 0, write: result.usage.inputTokenDetails?.cacheWriteTokens ?? 0 };
  const costUsd = actualCostUsd(usage.input, usage.output, price, cache);
  const ai_run_id = randomUUID();

  await db.insert(ai_runs).values({
    ai_run_id,
    rfp_id: opts.rfp_id,
    correlation_id: opts.correlation_id,
    task_id: "JUDGE",
    task_version: "1.0.0",
    kind: "judge",
    provider,
    model_id: modelId,
    tier: "fast",
    judge_adapter: "llm-fallback",
    prompt_hash: promptHash,
    schema_version: TASK_SCHEMA_VERSION,
    retrieval_snapshot_id: null,
    source_reference_ids: [],
    input_tokens: usage.input,
    output_tokens: usage.output,
    cost_usd: costUsd,
    latency_ms: latencyMs,
    status: "ok",
    output: { answers, calibrated: false, feature: opts.feature ?? null },
    error: null,
  });

  return {
    adapter: "llm-fallback",
    calibrated: false,
    answers,
    usage: { input_tokens: usage.input, output_tokens: usage.output, cost_usd: costUsd, latency_ms: latencyMs },
    ai_run_id,
  };
}
