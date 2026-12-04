import { log } from "@/lib/log/logger";
import { and, asc, desc, eq, inArray, ne, notInArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { getDb } from "@/lib/domain/db";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { getPrices, getTiers } from "@/lib/ai-gateway/settings";
import { estimateCostUsd } from "@/lib/ai-gateway/spend";
import { ai_runs, jobs, requirements, response_items, workflow_events } from "@/lib/domain/schema";
import type { Via } from "@/lib/domain/enums";
import { recordEvent } from "@/lib/domain/events";
import { txDb } from "@/lib/domain/tx";
import { DRAFTING_KIND, drafterLive, startJob, withExpiry, type JobRow } from "@/lib/extract/jobs";
import { defineJobKind, enqueue, vouch } from "@/lib/chain/queue";
import { plainError } from "@/lib/ai-gateway/plain-error";
import { draftDeclines, draftResponse, draftingRefusal, type DraftResult } from "./draft";
import { checkAnswer } from "./check-answer";
import { byWeight, scoringWeights } from "./bid-context";
import { summaryKind } from "./summary";
import { linkReworded, sameAnswerSource, copySameAnswer } from "@/lib/write/reworded";
import { heldByList } from "@/lib/extract/list-gate";
import { heldByGuess } from "./guess-hold";
import { REDRAFT_KEPT, REDRAFTED, redraftable } from "./redraft";
import { putBackSetAside, setAsideSignetWork, type Actor } from "./untouched";


/**
 * WO-draft item 5. Sequential on purpose: one laptop, one SQLite file, and a
 * spend ceiling that has to stop the run cleanly rather than mid-fan-out. The
 * `jobs` row is the progress the page reads on refresh.
 */

export interface DraftAllOptions {
  /** Hard cap on drafts this run. The UI and the self-check always set it. */
  limit?: number;
  /** A job row the caller already opened (the detached start). Otherwise one is opened here. */
  job_id?: string;
  /** Draft only these questions (the ones the library covers). */
  only?: ReadonlySet<string>;
  /** Carried on the job's payload, so the page can tell an autopilot run from a person's. */
  payload?: Record<string, unknown>;
  /**
   * Runs after each question, drafted or declined, inside the run (so Stop and the
   * ceiling end it too). Autopilot asks an expert here where the library covers a question only in part.
   * Returns the expert question it drafted, if any, and what that cost.
   */
  afterEach?: (question: { requirement_id: string; draft: DraftResult }) => Promise<{ sme_question_id: string | null; cost_usd: number }>;
  /**
   * D-595: Redraft untouched answers. The queue is `only` where it is still redraftable, and each question's Signet work
   * is set aside, under the run's correlation and as this person, just before it is drafted again.
   */
  redraft?: Actor;
  /** Read before each draft: a sentence ends the run there (an agent's daily cap, first drafts' budget, which other runs spend too). */
  stopBefore?: () => string | null | Promise<string | null>;
}

/**
 * One click drafts the whole queue as one background run, with its cost said before
 * the click and a Stop the run checks between drafts. The ceiling still stops it cleanly.
 */

export interface DraftAllResult {
  job_id: string;
  drafted: number;
  skipped: Array<{ requirement_id: string; reason: string }>;
  /** Question requirements still without a draft when the run ended. */
  remaining: number;
  /** Expert questions `afterEach` drafted, each waiting for a person to approve it. */
  asked: string[];
  stopped_reason: string | null;
  cost_usd: number;
}

/**
 * Question requirements with no response item yet, in the package's own order. A question the
 * drafter already declined is left out: retrying it pays for retrieval again to learn the
 * same thing. "Draft this answer" on the question itself still tries it.
 */
export function requirementsNeedingDraft(db: Db, rfp_id: string) {
  const declined = draftDeclines(db, rfp_id);
  // D-196: a question whose list waits on a person's confirm isn't drafted with the rest.
  const held = heldByList(db, rfp_id);
  // D-506: a best guess waiting for a person, or one a person removed, holds its question too.
  const guessed = heldByGuess(db, rfp_id);
  return requirementsWithoutAnswer(db, rfp_id).filter((r) => !declined.has(r.requirement_id) && !held.has(r.requirement_id) && !guessed.has(r.requirement_id));
}

/** D-506. Read just before a run drafts the question: still no answer, and no best guess holding it. */
function stillNeedsDraft(db: Db, rfp_id: string, requirement_id: string): boolean {
  if (db.select({ id: response_items.response_item_id }).from(response_items).where(eq(response_items.requirement_id, requirement_id)).get()) return false;
  return !heldByGuess(db, rfp_id).has(requirement_id);
}

/** D-595. The questions a redraft run may draft again: the requirement rows of `redraftable`, in package order. */
function redraftQueue(db: Db, rfp_id: string, only: ReadonlySet<string> | undefined) {
  const ids = [...redraftable(db, rfp_id)].filter((id) => !only || only.has(id));
  return ids.length ? db.select().from(requirements).where(inArray(requirements.requirement_id, ids)).orderBy(asc(requirements.ordinal)).all() : [];
}

function requirementsWithoutAnswer(db: Db, rfp_id: string) {
  const drafted = db
    .select({ requirement_id: response_items.requirement_id })
    .from(response_items)
    .where(eq(response_items.rfp_id, rfp_id));
  return db
    .select()
    .from(requirements)
    // D-222: a File upload question takes an exhibit in its slot, never a draft.
    .where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "question"), ne(requirements.response_type, "file_upload"), notInArray(requirements.requirement_id, drafted)))
    .orderBy(asc(requirements.ordinal))
    .all();
}

export async function draftAll(
  db: Db,
  gateway: AiGateway,
  rfp_id: string,
  correlation_id: string,
  opts: DraftAllOptions = {},
): Promise<DraftAllResult> {
  const job_id = opts.job_id ?? startJob(db, { kind: DRAFTING_KIND, rfp_id, correlation_id, progress_message: "Finding questions without a draft" }).job_id;
  let stopVouching: (() => void) | null = null;
  const skipped: DraftAllResult["skipped"] = [];
  let drafted = 0;
  const asked: string[] = [];
  let cost_usd = 0;
  let stopped_reason: string | null = null;
  let batchSize = 0;
  let cancelled = false;

  try {
    // A row opened here runs inline, so this call vouches for it; a handed-in row has its worker.
    if (!opts.job_id) stopVouching = vouch(db, job_id);
    const refusal = draftingRefusal(db, rfp_id);
    // D-114: heaviest-scored first, so a run cut short by the cap or Stop has drafted where the points are.
    const weights = scoringWeights(db, rfp_id);
    const heaviest = byWeight(weights);
    const candidates = opts.redraft ? redraftQueue(db, rfp_id, opts.only) : requirementsNeedingDraft(db, rfp_id);
    const queue = candidates
      .filter((r) => !opts.only || opts.only.has(r.requirement_id))
      .sort((a, b) => heaviest(a.requirement_id, b.requirement_id))
      // D-127: an executive summary or cover letter goes last, drafted from the answers before it.
      .sort((a, b) => Number(!!summaryKind(a)) - Number(!!summaryKind(b)));
    const batch = refusal ? [] : opts.limit ? queue.slice(0, opts.limit) : queue;
    batchSize = batch.length;
    if (refusal) stopped_reason = refusal;
    // D-124: a question asked twice in other words is drafted once; the later one copies it.
    if (!refusal && batch.length && !(await opts.stopBefore?.())) {
      try {
        await linkReworded(db, gateway, rfp_id, correlation_id);
      } catch (err) {
        log.warn("draft-batch", "reworded questions not linked", { rfp_id, err });
      }
    }
    db.update(jobs)
      .set({ payload: { ...opts.payload, queued: batch.length, outstanding: queue.length }, progress_message: `${batch.length} to draft`, heartbeat_at: new Date().toISOString() })
      .where(eq(jobs.job_id, job_id))
      .run();

    const progressed = (i: number) =>
      db.update(jobs)
        .set({ progress: (i + 1) / batch.length, progress_message: progressLine(drafted, skipped.length, asked.length, batch.length), payload: { ...opts.payload, queued: batch.length }, heartbeat_at: new Date().toISOString() })
        .where(eq(jobs.job_id, job_id))
        .run();
    for (const [i, requirement] of batch.entries()) {
      // Stop marks the job cancelled; the run ends between drafts, never mid-draft.
      if (db.select({ status: jobs.status }).from(jobs).where(eq(jobs.job_id, job_id)).get()?.status === "cancelled") {
        cancelled = true;
        break;
      }
      // D-506: the run is checked again before each question: a no-pursue or a closed RFP ends it, and a
      // question a person drafted since the batch was set out, or one a best guess holds, is passed by, never written over.
      const stop = draftingRefusal(db, rfp_id) ?? (await opts.stopBefore?.());
      if (stop) {
        const left = batch.length - i;
        stopped_reason = `${stop} ${i === 0 ? "No question was drafted." : left === 1 ? "1 question was not drafted." : `${left} questions were not drafted.`}`;
        break;
      }
      if (opts.redraft) {
        // Someone may have touched it since the run set out: then it is theirs, and stays as it is.
        if (!redraftable(db, rfp_id).has(requirement.requirement_id)) continue;
        setAsideSignetWork(db, requirement.requirement_id, { principal: opts.redraft, correlation_id, reason: REDRAFTED });
      } else if (!stillNeedsDraft(db, rfp_id, requirement.requirement_id)) continue;
      // Code review MUST 1 (D-595 PR B): a redraft that writes no new draft brings the question's work straight back, so it is never left empty.
      const keepOld = () => opts.redraft && putBackSetAside(db, requirement.requirement_id, { principal: opts.redraft, correlation_id, reason: REDRAFT_KEPT });
      try {
        // A redraft drafts a reworded twin itself: copying would carry the older drafter's words, which nothing redrafts again.
        const copied = !opts.redraft && sameAnswerSource(db, rfp_id, requirement.requirement_id)
          ? copySameAnswer(db, { rfp_id, requirement_id: requirement.requirement_id, actor_id: "draft.sameQuestion", actor_type: "system", correlation_id })
          : null;
        const result: DraftResult =
          copied?.ok && copied.response_item
            ? { status: "ok", response_item: copied.response_item, retrieval_snapshot_id: copied.response_item.retrieval_snapshot_id, ai_run_id: null, rejected_source_ids: [], stale_source_ids: [], cost_usd: 0, input_tokens: 0, output_tokens: 0 }
            : await draftResponse(db, gateway, { rfp_id, requirement_id: requirement.requirement_id, correlation_id });
        cost_usd += result.cost_usd;
        if (result.status === "ok" && result.response_item) {
          drafted += 1;
          // Same as "Draft this answer": every claim is read back before anyone sees it.
          // The draft is saved either way. A failed check leaves it unchecked (Approve waits
          // for Run checks) rather than counting it as not drafted and stopping the run.
          try {
            const checked = await checkAnswer(db, gateway, result.response_item.response_item_id, correlation_id);
            cost_usd += checked.citations.cost_usd + checked.governance.cost_usd;
          } catch (err) {
            log.warn("draft-batch", "checks failed", { requirement_id: requirement.requirement_id, err });
          }
        } else {
          keepOld();
          skipped.push({ requirement_id: requirement.requirement_id, reason: result.reason ?? "No draft." });
        }
        // A copy's expert question, if any, was asked for the question it copies.
        if (opts.afterEach && !copied?.ok) {
          const after = await opts.afterEach({ requirement_id: requirement.requirement_id, draft: result });
          cost_usd += after.cost_usd;
          if (after.sme_question_id) asked.push(after.sme_question_id);
        }
      } catch (err) {
        if (!currentVersion(db, requirement.requirement_id)) keepOld();
        stopped_reason = `${plainError(err)} ${batch.length - i} of ${batch.length} were not drafted.`;
        break;
      }
      progressed(i);
    }
  } catch (err) {
    stopped_reason = plainError(err);
  } finally {
    stopVouching?.();
    const remaining = requirementsNeedingDraft(db, rfp_id).length;
    db.update(jobs)
      .set({
        status: cancelled ? "cancelled" : stopped_reason ? "failed" : "succeeded",
        progress: stopped_reason || cancelled ? (drafted + skipped.length) / Math.max(batchSize, 1) : 1,
        progress_message: stopped_reason ?? `${cancelled ? "Stopped. " : ""}${progressLine(drafted, skipped.length, asked.length)}${remaining ? `, ${remaining} still without a draft` : ""}`,
        error: stopped_reason,
        result: { drafted, skipped: skipped.length, remaining, cost_usd, asked },
        finished_at: new Date().toISOString(),
      })
      .where(eq(jobs.job_id, job_id))
      .run();
  }

  return { job_id, drafted, skipped, remaining: requirementsNeedingDraft(db, rfp_id).length, stopped_reason, cost_usd, asked };
}

/** "12 of 40 drafted, 3 not drafted, 2 expert questions to approve". */
function progressLine(drafted: number, declined: number, asked: number, of?: number): string {
  const d = of ? `${drafted} of ${of} drafted` : `${drafted} drafted`;
  return [d, declined ? `${declined} not drafted` : null, asked ? expertLine(asked) : null].filter(Boolean).join(", ");
}

/** Said plainly: nothing goes to an expert until a person approves it (rule 8). */
export const expertLine = (n: number) => `${n} expert ${n === 1 ? "question" : "questions"} to approve`;

/** Whether the question has any answer version now. */
const currentVersion = (db: Db, requirement_id: string) => !!db.select({ id: response_items.response_item_id }).from(response_items).where(eq(response_items.requirement_id, requirement_id)).get();

/** What a drafting row carries: its cap and, for first drafts, the questions it may draft. */
export interface DraftingPayload extends Record<string, unknown> {
  limit?: number;
  only?: string[];
  /** Thin questions whose draft then asks an expert. */
  ask?: string[];
  /** D-595: a Redraft untouched answers run, started by this person. */
  redraft?: boolean;
  by?: { actor_id: string; via: Actor["via"] };
}

/**
 * A drafting run goes in the queue. Draft all, first drafts and a run picked up after
 * a restart all start here, and the row alone is enough to run it. D-506: one run per RFP. Null when
 * one is already live; the check and the insert run with no await between them, so two starts cannot
 * both pass it.
 */
export function enqueueDrafting(db: Db, gateway: AiGateway, rfp_id: string, correlation_id: string, progress_message: string, payload: DraftingPayload = {}): JobRow | null {
  if (drafterLive(latestDraftingJob(db, rfp_id))) return null;
  return enqueue(db, { kind: DRAFTING_KIND, rfp_id, correlation_id, progress_message, payload }, { gateway });
}

/** How many drafts an interrupted run still had to do, from its plan and its progress. */
export function draftsLeft(job: Pick<JobRow, "payload" | "progress">): number {
  const queued = Number((job.payload as { queued?: number }).queued ?? 0);
  return Math.max(0, queued - Math.round(job.progress * queued));
}

defineJobKind(DRAFTING_KIND, {
  run: async ({ db, gateway, job }) => {
    const p = job.payload as DraftingPayload;
    const ask = new Set(Array.isArray(p.ask) ? p.ask : []);
    const done = await draftAll(db, gateway, job.rfp_id!, job.correlation_id, {
      job_id: job.job_id,
      limit: p.limit,
      only: Array.isArray(p.only) ? new Set(p.only) : undefined,
      payload: p,
      redraft: p.redraft && p.by ? { ...p.by, correlation_id: job.correlation_id } : undefined,
      // D-506: first drafts, and redrafts (D-595), stop at the RFP's first-draft budget, and before the week's pool is down to the reserve.
      stopBefore: p.autopilot || p.redraft ? async () => (await import("./autopilot")).firstDraftsStop(db, job.rfp_id!) : undefined,
      afterEach: ask.size
        ? async ({ requirement_id, draft }) => {
            if (!ask.has(requirement_id)) return { sme_question_id: null, cost_usd: 0 };
            // Loaded here, not at the top: autopilot imports this module.
            const { askAboutThinDraft } = await import("./autopilot");
            return askAboutThinDraft(db, gateway, { requirement_id, draft, correlation_id: job.correlation_id });
          }
        : undefined,
    });
    // D-265: the proposal's executive summary page, written from the answers, charged to whoever started the run.
    const stopped = db.select({ status: jobs.status }).from(jobs).where(eq(jobs.job_id, job.job_id)).get()?.status === "cancelled";
    if (!done.stopped_reason && !stopped) {
      const { afterDrafting } = await import("./proposal-summary");
      await afterDrafting(db, gateway, { rfp_id: job.rfp_id!, correlation_id: job.correlation_id, drafted: done.drafted });
      // D-414: the letter's body, the same way.
      const { letterAfterDrafting } = await import("./proposal-letter");
      await letterAfterDrafting(db, gateway, { rfp_id: job.rfp_id!, correlation_id: job.correlation_id, drafted: done.drafted });
      // D-593: the marks a buyer's spreadsheet asks for, suggested in their own run once the answers are written.
      if (done.drafted > 0) (await import("@/lib/write/suggested-mark-run")).marksAfterDrafting(db, gateway, { rfp_id: job.rfp_id!, payload: job.payload as Record<string, unknown> });
    }
  },
  // Never more than it planned and never an answered question: what it had left, under its own filter.
  again: (db, job) => {
    if (!job.rfp_id || draftingRefusal(db, job.rfp_id)) return null;
    const p = job.payload as DraftingPayload;
    if (p.queued === undefined) return p;
    const left = draftsLeft(job);
    return left > 0 ? { ...p, limit: left } : null;
  },
});

/** Stop a drafting run between drafts. Its drafts so far stay. */
export function stopDrafting(db: Db, rfp_id: string): boolean {
  return stopRun(db, rfp_id) !== null;
}

/** How far a stopped run got: the drafts it wrote, which stay, and the questions it will no longer reach. */
export interface Stopped {
  job_id: string;
  correlation_id: string;
  previous_status: string;
  started: boolean;
  drafted: number;
  left: number;
}

function stopRun(db: Db, rfp_id: string): Stopped | null {
  const job = latestDraftingJob(db, rfp_id);
  if (!job || (job.status !== "running" && job.status !== "queued")) return null;
  // A run still waiting its turn never starts; a running one ends after its current draft.
  const waiting = job.status === "queued";
  const p = job.payload as DraftingPayload & { queued?: number };
  // Drafting has begun once the run has set out its batch; before that it stops ahead of the first draft (`draftAll`).
  const started = !waiting && typeof p.queued === "number";
  const drafted = db
    .select({ id: workflow_events.event_id })
    .from(workflow_events)
    .where(and(eq(workflow_events.correlation_id, job.correlation_id), eq(workflow_events.event_type, "response_item.drafted")))
    .all().length;
  const planned = () => {
    const open = requirementsNeedingDraft(db, rfp_id).filter((r) => !Array.isArray(p.only) || p.only.includes(r.requirement_id)).length;
    return p.limit ? Math.min(open, p.limit) : open;
  };
  // The draft in progress still lands, so it isn't one left.
  const left = started ? Math.max(0, draftsLeft(job) - 1) : planned();
  db.update(jobs)
    .set(waiting ? { status: "cancelled", progress_message: "Stopped before it started.", finished_at: new Date().toISOString() } : { status: "cancelled", progress_message: "Stopping after the draft in progress" })
    .where(eq(jobs.job_id, job.job_id))
    .run();
  return { job_id: job.job_id, correlation_id: job.correlation_id, previous_status: job.status, started, drafted, left };
}

/** What a stop says, to the person who pressed it and on the record. */
export function stoppedLine(s: Pick<Stopped, "started" | "drafted" | "left">): string {
  const left = s.left ? ` ${s.left} ${s.left === 1 ? "question is" : "questions are"} left without a draft.` : "";
  if (!s.started) return `Stopped before the first draft.${left}`;
  const kept = s.drafted === 1 ? "The 1 answer drafted so far stays." : s.drafted ? `The ${s.drafted} answers drafted so far stay.` : "Nothing was drafted before it.";
  return `Stopping after the draft in progress. ${kept}${left}`;
}

/**
 * A person stops the run, on the Draft page or Ask's card: the stop is theirs on the
 * record, under the run's own correlation id so Activity reads it with the run, saying how far it got.
 */
export function stopDraftingAs(db: Db, rfp_id: string, by: { actor_type: "user" | "integration"; actor_id: string; via?: Via }): Stopped | null {
  return db.transaction((tx) => {
    const stopped = stopRun(txDb(tx), rfp_id);
    if (!stopped) return null;
    recordEvent(tx, {
      correlation_id: stopped.correlation_id,
      rfp_id,
      event_type: "drafting.stopped",
      actor_type: by.actor_type,
      actor_id: by.actor_id,
      ...(by.via ? { via: by.via } : {}),
      previous_state: stopped.previous_status,
      new_state: "cancelled",
      related_object_type: "job",
      related_object_id: stopped.job_id,
      reason: stoppedLine(stopped),
      metadata: { job_id: stopped.job_id, started: stopped.started, drafted: stopped.drafted, left: stopped.left },
    });
    return stopped;
  });
}

/** A stale `running` row reads as failed. */
export function latestDraftingJob(db: Db, rfp_id: string) {
  return withExpiry(
    db
      .select()
      .from(jobs)
      .where(and(eq(jobs.rfp_id, rfp_id), eq(jobs.kind, DRAFTING_KIND)))
      .orderBy(desc(jobs.created_at))
      .get(),
  );
}

/**
 * What "draft all remaining" will cost, said before the click. Uses what drafts
 * of this RFP actually cost; before the first one, the reasoning tier's price
 * against the observed shape of a draft.
 *
 * ponytail: one flat average, no per-requirement estimate. Good enough to warn,
 * and the real number lands in the header's cost line either way.
 */
export async function estimatedDraftCostUsd(db: Db = getDb(), rfp_id?: string): Promise<number | null> {
  return estimatedTaskCostUsd(db, "AI-TASK-009", { input: 6_000, output: 1_200 }, rfp_id);
}

/**
 * The same estimate for any reasoning-tier task: its observed average, or the tier's price against
 * an assumed shape. It prices an expert question (AI-TASK-011) with it.
 */
export async function estimatedTaskCostUsd(db: Db, task_id: string, assumed: { input: number; output: number }, rfp_id?: string): Promise<number | null> {
  // The average in SQL, not every run loaded to take it. avg() skips null costs.
  const observed = db
    .select({ avg: sql<number | null>`avg(${ai_runs.cost_usd})` })
    .from(ai_runs)
    .where(and(eq(ai_runs.task_id, task_id), eq(ai_runs.status, "ok"), ...(rfp_id ? [eq(ai_runs.rfp_id, rfp_id)] : [])))
    .get()?.avg;
  if (observed !== null && observed !== undefined) return observed;

  const tiers = await getTiers(db);
  const price = (await getPrices(db))[tiers.reasoning.model_id];
  if (!price) return null;
  return estimateCostUsd(assumed.input, assumed.output, price);
}
