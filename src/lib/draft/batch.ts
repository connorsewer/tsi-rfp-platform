import { and, asc, desc, eq, notInArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { getDb } from "@/lib/domain/db";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { getPrices, getTiers } from "@/lib/ai-gateway/settings";
import { ai_runs, jobs, requirements, response_items } from "@/lib/domain/schema";
import { startJob, withExpiry } from "@/lib/extract/jobs";
import { plainError } from "@/lib/ai-gateway/plain-error";
import { draftDeclines, draftResponse, draftingRefusal } from "./draft";
import { checkAnswer } from "./check-answer";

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
  /** AI plan phase 3: draft only these questions (the ones the library covers). */
  only?: ReadonlySet<string>;
  /** Carried on the job's payload, so the page can tell an autopilot run from a person's. */
  payload?: Record<string, unknown>;
}

/**
 * Audit W-04. One click drafts the whole queue as one background run, with its cost said before
 * the click and a Stop the run checks between drafts. The ceiling still stops it cleanly.
 */

export interface DraftAllResult {
  job_id: string;
  drafted: number;
  skipped: Array<{ requirement_id: string; reason: string }>;
  /** Question requirements still without a draft when the run ended. */
  remaining: number;
  stopped_reason: string | null;
  cost_usd: number;
}

/**
 * Question requirements with no response item yet, in the package's own order. A question the
 * drafter already declined is left out (W-04): retrying it pays for retrieval again to learn the
 * same thing. "Draft this answer" on the question itself still tries it.
 */
export function requirementsNeedingDraft(db: Db, rfp_id: string) {
  const declined = draftDeclines(db, rfp_id);
  return requirementsWithoutAnswer(db, rfp_id).filter((r) => !declined.has(r.requirement_id));
}

function requirementsWithoutAnswer(db: Db, rfp_id: string) {
  const drafted = db
    .select({ requirement_id: response_items.requirement_id })
    .from(response_items)
    .where(eq(response_items.rfp_id, rfp_id));
  return db
    .select()
    .from(requirements)
    .where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "question"), notInArray(requirements.requirement_id, drafted)))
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
  const job_id = opts.job_id ?? startJob(db, { kind: "drafting", rfp_id, correlation_id, progress_message: "Finding questions without a draft" }).job_id;
  const skipped: DraftAllResult["skipped"] = [];
  let drafted = 0;
  let cost_usd = 0;
  let stopped_reason: string | null = null;
  let batchSize = 0;
  let cancelled = false;

  try {
    const refusal = draftingRefusal(db, rfp_id);
    const queue = requirementsNeedingDraft(db, rfp_id).filter((r) => !opts.only || opts.only.has(r.requirement_id));
    const batch = refusal ? [] : opts.limit ? queue.slice(0, opts.limit) : queue;
    batchSize = batch.length;
    if (refusal) stopped_reason = refusal;
    db.update(jobs)
      .set({ payload: { ...opts.payload, queued: batch.length, outstanding: queue.length, heartbeat_at: new Date().toISOString() }, progress_message: `${batch.length} to draft` })
      .where(eq(jobs.job_id, job_id))
      .run();

    for (const [i, requirement] of batch.entries()) {
      // W-04: Stop marks the job cancelled; the run ends between drafts, never mid-draft.
      if (db.select({ status: jobs.status }).from(jobs).where(eq(jobs.job_id, job_id)).get()?.status === "cancelled") {
        cancelled = true;
        break;
      }
      try {
        const result = await draftResponse(db, gateway, { rfp_id, requirement_id: requirement.requirement_id, correlation_id });
        cost_usd += result.cost_usd;
        if (result.status === "ok" && result.response_item) {
          drafted += 1;
          // Same as "Draft this answer": every claim is read back before anyone sees it (day review E9).
          // Audit H3: the draft is saved either way. A failed check leaves it unchecked (Approve waits
          // for Run checks) rather than counting it as not drafted and stopping the run.
          try {
            const checked = await checkAnswer(db, gateway, result.response_item.response_item_id, correlation_id);
            cost_usd += checked.citations.cost_usd + checked.governance.cost_usd;
          } catch (err) {
            console.warn(`[draft-batch] checks failed on ${requirement.requirement_id}: ${plainError(err)}`);
          }
        } else skipped.push({ requirement_id: requirement.requirement_id, reason: result.reason ?? "No draft." });
      } catch (err) {
        stopped_reason = `${plainError(err)} ${batch.length - i} of ${batch.length} were not drafted.`;
        break;
      }
      db.update(jobs)
        .set({ progress: (i + 1) / batch.length, progress_message: progressLine(drafted, skipped.length, batch.length), payload: { ...opts.payload, queued: batch.length, heartbeat_at: new Date().toISOString() } })
        .where(eq(jobs.job_id, job_id))
        .run();
    }
  } catch (err) {
    stopped_reason = plainError(err);
  } finally {
    const remaining = requirementsNeedingDraft(db, rfp_id).length;
    db.update(jobs)
      .set({
        status: cancelled ? "cancelled" : stopped_reason ? "failed" : "succeeded",
        progress: stopped_reason || cancelled ? (drafted + skipped.length) / Math.max(batchSize, 1) : 1,
        progress_message: stopped_reason ?? `${cancelled ? "Stopped. " : ""}${progressLine(drafted, skipped.length)}${remaining ? `, ${remaining} still without a draft` : ""}`,
        error: stopped_reason,
        result: { drafted, skipped: skipped.length, remaining, cost_usd },
        finished_at: new Date().toISOString(),
      })
      .where(eq(jobs.job_id, job_id))
      .run();
  }

  return { job_id, drafted, skipped, remaining: requirementsNeedingDraft(db, rfp_id).length, stopped_reason, cost_usd };
}

/** "12 of 40 drafted, 3 the library couldn't answer". */
function progressLine(drafted: number, declined: number, of?: number): string {
  const d = of ? `${drafted} of ${of} drafted` : `${drafted} drafted`;
  return declined ? `${d}, ${declined} the library couldn't answer` : d;
}

/** Stop a drafting run between drafts. Its drafts so far stay. */
export function stopDrafting(db: Db, rfp_id: string): boolean {
  const job = latestDraftingJob(db, rfp_id);
  if (!job || (job.status !== "running" && job.status !== "queued")) return false;
  db.update(jobs).set({ status: "cancelled", progress_message: "Stopping after the draft in progress" }).where(eq(jobs.job_id, job.job_id)).run();
  return true;
}

/** A stale `running` row reads as failed. */
export function latestDraftingJob(db: Db, rfp_id: string) {
  return withExpiry(
    db
      .select()
      .from(jobs)
      .where(and(eq(jobs.rfp_id, rfp_id), eq(jobs.kind, "drafting")))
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
const ASSUMED_INPUT_TOKENS = 6_000;
const ASSUMED_OUTPUT_TOKENS = 1_200;

export async function estimatedDraftCostUsd(db: Db = getDb(), rfp_id?: string): Promise<number | null> {
  // Audit W-14: the average in SQL, not every run loaded to take it. avg() skips null costs.
  const observed = db
    .select({ avg: sql<number | null>`avg(${ai_runs.cost_usd})` })
    .from(ai_runs)
    .where(and(eq(ai_runs.task_id, "AI-TASK-009"), eq(ai_runs.status, "ok"), ...(rfp_id ? [eq(ai_runs.rfp_id, rfp_id)] : [])))
    .get()?.avg;
  if (observed !== null && observed !== undefined) return observed;

  const tiers = await getTiers(db);
  const price = (await getPrices(db))[tiers.reasoning.model_id];
  if (!price) return null;
  return (ASSUMED_INPUT_TOKENS * price.input_per_million_usd + ASSUMED_OUTPUT_TOKENS * price.output_per_million_usd) / 1_000_000;
}
