import { chargedToStarter } from "@/lib/domain/charge";
import { countLocale } from "@/lib/format/count";
import { usd } from "@/lib/format/money";
import { randomUUID } from "node:crypto";
import { desc, eq, isNull, and, notInArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, jobs } from "@/lib/domain/schema";
import { generate } from "@/lib/ai-gateway/gateway";
import { judge } from "@/lib/ai-gateway/judge";
import { getPrices, getTiers, priceFor } from "@/lib/ai-gateway/settings";
import { CHARS_PER_TOKEN, estimateCostUsd } from "@/lib/ai-gateway/spend";
import { libraryItemSummarizerTask } from "@/lib/ai-gateway/tasks/library-item-summarizer";
import { isJobLive, withExpiry, type JobRow } from "@/lib/extract/jobs";
import { defineJobKind, enqueue } from "@/lib/chain/queue";
import { enrichLibrary, type EnrichDeps } from "@/lib/retrieve/enrich";
import { refineLibrary, type RefineDeps } from "@/lib/retrieve/refine";
import { readStaleness } from "./stale-read";
import { stalenessOf, staleText, type StaleMark } from "./staleness";
import { RETIRED_TRUST } from "@/lib/domain/trust-sets";

/** The tagging script's estimate per entry: the first characters of its text it reads, its fixed prompt in, and its answer out. */
const TAG_TEXT_CHARS = 4000;
const TAG_PROMPT_TOKENS = 600;
const TAG_OUTPUT_TOKENS = 200;

/**
 * D-070. The library's AI passes from the Library page instead of the command
 * line: what the tagging pass has read at the current words, what changed since, and a capped
 * Run that shows its estimate first. A run is one background job: the refine pass (Jev only,
 * cached verdicts), then the tagging pass on the changed entries (Jev and the fast tier, capped
 * in entries and dollars), then the out-of-date re-read for entries whose only read is the old
 * one (D-063). Nothing changes trust status; every call writes its `ai_runs` row.
 */

export const CLEANUP_KIND = "library_cleanup";
/** Entries one run tags, and its OpenAI cap. Jev calls are capped separately. */
const CLEANUP_CAP = { entries: 200, usd: 1, refine_jev: 500, tag_jev: 2_000, reread: 200 } as const;


type Row = { content_item_id: string; title: string; content_text_or_reference: string; content_hash: string; metadata: unknown };

const meta = (r: Row) => (r.metadata ?? {}) as { enrichment?: { content_hash?: string; at?: string }; refine?: { duplicate_of?: string }; stale_read?: StaleMark };

/** The tagging pass's own rule (enrich.ts): not read at the current words, and not folded into another answer. */
const needsTag = (r: Row) => meta(r).enrichment?.content_hash !== r.content_hash && !meta(r).refine?.duplicate_of;
/** Flagged by the old out-of-date question and never read again at the current words. */
const needsReread = (r: Row) => meta(r).stale_read?.content_hash !== r.content_hash && !!stalenessOf({ ...r, metadata: r.metadata as Record<string, unknown> })?.stale;

export interface CleanupStatus {
  in_use: number;
  /** Read by the tagging pass at their current words. */
  tagged: number;
  changed: number;
  /** Never tagged. */
  untagged: number;
  /** Flagged out of date by the old question only. */
  reread: number;
  last_tagged_at: string | null;
  /** This run's share: entries, and the OpenAI estimate for them (null when the model has no price). */
  next: { entries: number; usd: number | null };
  job: { status: "running" | "succeeded" | "failed"; message: string; at: string } | null;
}

function inUse(db: Db): Row[] {
  return db
    .select({ content_item_id: content_items.content_item_id, title: content_items.title, content_text_or_reference: content_items.content_text_or_reference, content_hash: content_items.content_hash, metadata: content_items.metadata })
    .from(content_items)
    .where(notInArray(content_items.trust_status, [...RETIRED_TRUST]))
    .all();
}

export function latestCleanupJob(db: Db): JobRow | undefined {
  return withExpiry(db.select().from(jobs).where(and(eq(jobs.kind, CLEANUP_KIND), isNull(jobs.rfp_id))).orderBy(desc(jobs.created_at)).get());
}

export async function cleanupStatus(db: Db): Promise<CleanupStatus> {
  // A duplicate folded into another answer is never tagged (enrich.ts), so it isn't counted.
  const rows = inUse(db).filter((r) => !meta(r).refine?.duplicate_of);
  const todo = rows.filter(needsTag);
  const changed = todo.filter((r) => !!meta(r).enrichment).length;
  const last = rows.map((r) => meta(r).enrichment?.at).filter((a): a is string => !!a).sort().at(-1) ?? null;
  const share = todo.slice(0, CLEANUP_CAP.entries);
  // The tagging script's estimate: about 4 characters a token plus the task's fixed prompt in, about 200 tokens out.
  const tiers = await getTiers(db);
  const price = priceFor(await getPrices(db), tiers.fast.model_id);
  const inTok = share.reduce((n, r) => n + (Math.min(r.content_text_or_reference.length, TAG_TEXT_CHARS) + r.title.length) / CHARS_PER_TOKEN + TAG_PROMPT_TOKENS, 0);
  // Each entry is its own short call, far under any long-prompt line, so the sum is priced at the usual price.
  const usd = price ? estimateCostUsd(inTok, share.length * TAG_OUTPUT_TOKENS, { ...price, long_prompt: undefined }) : null;
  const j = latestCleanupJob(db);
  return {
    in_use: rows.length,
    tagged: rows.filter((r) => meta(r).enrichment?.content_hash === r.content_hash).length,
    changed,
    untagged: todo.length - changed,
    reread: rows.filter(needsReread).length,
    last_tagged_at: last,
    next: { entries: share.length, usd },
    job: j
      ? { status: isJobLive(j) ? "running" : j.status === "succeeded" ? "succeeded" : "failed", message: j.progress_message ?? j.error ?? "", at: j.finished_at ?? j.started_at ?? j.created_at }
      : null,
  };
}

export interface CleanupDeps {
  refine: RefineDeps;
  enrich: EnrichDeps;
}

const live: CleanupDeps = {
  refine: { judge: (state, questions, opts, d) => judge(state, questions, opts, d) },
  enrich: { judge: (state, questions, opts, d) => judge(state, questions, opts, d), summarize: (input, opts, d) => generate(libraryItemSummarizerTask, input, opts, d) },
};

export async function runCleanup(db: Db, deps: CleanupDeps, correlation_id: string, say: (m: string) => void = () => {}): Promise<string> {
  say("Checking for duplicates and answers that disagree");
  const refine = await refineLibrary(db, deps.refine, { maxJudgeCalls: CLEANUP_CAP.refine_jev, concurrency: 8, correlation_id });
  const waiting = inUse(db).filter(needsTag).length;
  say(waiting ? `Tagging ${countLocale(Math.min(waiting, CLEANUP_CAP.entries), "changed entry", "changed entries")}` : "Nothing to tag");
  const tagged = await enrichLibrary(db, deps.enrich, { limit: CLEANUP_CAP.entries, maxUsd: CLEANUP_CAP.usd, maxJudgeCalls: CLEANUP_CAP.tag_jev, concurrency: 8, correlation_id });
  const todo = inUse(db).filter(needsReread).slice(0, CLEANUP_CAP.reread);
  let reread = 0;
  if (todo.length) {
    say("Reading flagged entries again for out-of-date dates");
    const judgeFor = deps.enrich.judge;
    const r = await readStaleness(db, { judge: (s, q, o) => judgeFor(s, q, { ...o, rfp_id: null }, db) }, todo.map((t) => ({ source_id: t.content_item_id, text: staleText(t.title, t.content_text_or_reference) })), { rfp_id: null, correlation_id, feature: "library_stale" });
    reread = r.reads.length;
  }
  const spend = tagged.spend_usd ? ` (${tagged.spend_usd < 0.01 ? "under $0.01" : usd(tagged.spend_usd)})` : "";
  const parts = [`Tagged ${countLocale(tagged.done, "entry", "entries")}${spend}${reread ? ` and read ${countLocale(reread, "date flag")} again` : ""}.`];
  if (tagged.failed.length) parts.push(`${countLocale(tagged.failed.length, "entry", "entries")} could not be read; run again to retry.`);
  if (refine.folded || refine.conflicts) {
    parts.push(`The library holds ${[refine.folded ? countLocale(refine.folded, "folded duplicate") : null, refine.conflicts ? `${countLocale(refine.conflicts, "pair")} that disagree` : null].filter(Boolean).join(" and ")}.`);
  }
  if (tagged.stopped === "spend_cap" || tagged.stopped === "spend_ceiling") parts.push("Stopped at the spend cap; run again to continue.");
  else if (tagged.stopped === "limit") parts.push("More remain; run again to continue.");
  return parts.join(" ");
}

export type StartCleanup = { ok: true; message: string } | { ok: false; message: string };

/** Starts a run in the background. One at a time. With `actor_id`, the run is charged to the person who started it (D-182, WO-ask slice B). */
export function startCleanup(db: Db, deps: CleanupDeps = live, actor_id?: string): StartCleanup {
  if (isJobLive(latestCleanupJob(db))) return { ok: false, message: "Library cleanup is already running." };
  const correlation_id = `library-cleanup-${randomUUID()}`;
  enqueue(db, { kind: CLEANUP_KIND, rfp_id: null, correlation_id, progress_message: "Starting library cleanup", ...(actor_id ? { payload: { ...chargedToStarter(actor_id) } } : {}) }, { deps });
  return { ok: true, message: "Library cleanup started. You can leave this page; the result stays." };
}

// A run in the queue. It is paid and capped, so a run cut short is closed, not repeated.
defineJobKind(CLEANUP_KIND, {
  run: async ({ db, job, deps }) => {
    const say = (m: string) => db.update(jobs).set({ progress_message: m }).where(eq(jobs.job_id, job.job_id)).run();
    const message = await runCleanup(db, (deps as CleanupDeps | undefined) ?? live, job.correlation_id, say);
    db.update(jobs).set({ status: "succeeded", progress: 1, progress_message: message, result: { message }, finished_at: new Date().toISOString() }).where(eq(jobs.job_id, job.job_id)).run();
  },
});
