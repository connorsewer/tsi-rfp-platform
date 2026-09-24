import { eq } from "drizzle-orm";
import { policy } from "@/config/policy";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import type { Db } from "@/lib/domain/db";
import { response_items } from "@/lib/domain/schema";
import { isJobLive, runDetached, startJob } from "@/lib/extract/jobs";
import { latestCoverage } from "@/lib/library/coverage";
import { draftAll, estimatedDraftCostUsd, latestDraftingJob, requirementsNeedingDraft } from "./batch";
import { draftingRefusal } from "./draft";

/**
 * AI plan phase 3: autopilot to a reviewed first draft. Once the plan is approved, the questions
 * the library covers are drafted and checked in the background, so the team opens Write to
 * drafts waiting for review, not a queue waiting for a click. It decides from the library read
 * (D-069) which questions are worth a draft:
 * - covered, by an approved entry or only by unreviewed ones, or partly: drafted;
 * - nothing in the library: left for an expert, and counted as a gap.
 * It never redrafts: it runs only while the RFP has no answer at all, and only up to the policy's
 * spend cap. A person still reads and approves every answer.
 */

export interface AutopilotPlan {
  /** Questions to draft, in package order. */
  draft: string[];
  /** Questions the library has nothing for: an expert's, not the drafter's. */
  gaps: string[];
  /** Estimated cost of the drafts that fit under the cap. */
  estimated_usd: number;
  /** How many of `draft` fit under the cap. */
  fits: number;
}

export const autopilotOn = () => process.env.AUTOPILOT !== "off";

/** The policy's cap, or AUTOPILOT_CAP_USD when set (a smaller trial run, or a bigger RFP). */
export const autopilotCapUsd = () => {
  const env = Number(process.env.AUTOPILOT_CAP_USD);
  return Number.isFinite(env) && env > 0 ? env : policy.drafting.autopilot_cap_usd.value;
};

export function autopilotPlan(db: Db, rfp_id: string, per_draft_usd: number): AutopilotPlan {
  const open = requirementsNeedingDraft(db, rfp_id);
  const levels = new Map((latestCoverage(db, rfp_id)?.rows ?? []).map((r) => [r.requirement_id, r.level] as const));
  // A question the read didn't reach is drafted: the drafter says so itself when nothing fits.
  const gaps = open.filter((r) => levels.get(r.requirement_id) === "none").map((r) => r.requirement_id);
  const draft = open.filter((r) => levels.get(r.requirement_id) !== "none").map((r) => r.requirement_id);
  const fits = Math.min(draft.length, Math.floor(autopilotCapUsd() / Math.max(per_draft_usd, 0.001)));
  return { draft, gaps, fits, estimated_usd: Number((fits * per_draft_usd).toFixed(2)) };
}

export type AutopilotStart = { started: true; job_id: string; plan: AutopilotPlan } | { started: false; reason: string };

/** Starts first drafts in the background when the RFP is ready and has none. Returns at once. */
export async function startAutopilot(db: Db, gateway: AiGateway, rfp_id: string): Promise<AutopilotStart> {
  if (!autopilotOn()) return { started: false, reason: "Autopilot is off." };
  const refusal = draftingRefusal(db, rfp_id);
  if (refusal) return { started: false, reason: refusal };
  if (isJobLive(latestDraftingJob(db, rfp_id))) return { started: false, reason: "Drafting is already running." };
  if (db.select({ id: response_items.response_item_id }).from(response_items).where(eq(response_items.rfp_id, rfp_id)).get()) {
    return { started: false, reason: "This RFP already has answers; first drafts run only once." };
  }
  const per = (await estimatedDraftCostUsd(db, rfp_id)) ?? 0.03;
  const plan = autopilotPlan(db, rfp_id, per);
  if (plan.fits === 0) return { started: false, reason: plan.draft.length ? "The first-draft budget doesn't cover one draft." : "The library covers none of the questions." };

  const correlation_id = `autopilot-${rfp_id}-${Date.now()}`;
  const job = startJob(db, { kind: "drafting", rfp_id, correlation_id, progress_message: `First drafts: ${plan.fits} ${plan.fits === 1 ? "question" : "questions"} the library covers` });
  const only = new Set(plan.draft.slice(0, plan.fits));
  runDetached(db, job.job_id, () => draftAll(db, gateway, rfp_id, correlation_id, { job_id: job.job_id, limit: plan.fits, only, payload: { autopilot: true, gaps: plan.gaps.length, only: [...only] } }));
  return { started: true, job_id: job.job_id, plan };
}
