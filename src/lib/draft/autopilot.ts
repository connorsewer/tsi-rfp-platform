import { and, eq, inArray, like, sql } from "drizzle-orm";
import { policy } from "@/config/policy";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { onlyReserveLeft } from "@/lib/ai-gateway/spend";
import { getTiers } from "@/lib/ai-gateway/settings";
import type { Db } from "@/lib/domain/db";
import { ai_runs, requirements, response_items, sme_questions } from "@/lib/domain/schema";
import { drafterLive } from "@/lib/extract/jobs";
import { latestCoverage } from "@/lib/library/coverage";
import { draftSmeQuestion } from "@/lib/review/sme";
import { questionCover, questionDomains } from "@/lib/write/owners";
import { EXPERTS_ONLY } from "./best-guess";
import { enqueueDrafting, estimatedDraftCostUsd, estimatedTaskCostUsd, latestDraftingJob, requirementsNeedingDraft } from "./batch";
import { draftingRefusal, firstDraftsMayStart, openQuestionsFor, type DraftResult } from "./draft";
import { byWeight, scoringWeights } from "./bid-context";

/**
 * Autopilot to a reviewed first draft. Once the plan is approved, the questions
 * the library covers are drafted and checked in the background, so the team opens Write to
 * drafts waiting for review, not a queue waiting for a click. It decides from the library read
 * (D-069) which questions are worth a draft:
 * - covered, by an approved entry or only by unreviewed ones: drafted;
 * - covered only in part: drafted, and where the draft is missing a fact, an expert
 *   question naming it is drafted too, waiting for a person to approve it (nothing sends, rule 8);
 * - nothing in the library: left for an expert, and counted as a gap.
 * It never redrafts: it runs only while the RFP has no answer at all, and only up to the policy's
 * spend cap, expert questions included. A person still reads and approves every answer.
 */

export interface AutopilotPlan {
  /** Questions to draft, heaviest-scored first, then in package order. */
  draft: string[];
  /** Of `draft`, the ones the library covers only in part and nobody has asked an expert about yet. */
  ask: string[];
  /** Questions the library has nothing for: an expert's, not the drafter's. */
  gaps: string[];
  /** Estimated cost of the drafts (and expert questions) that fit under the cap. */
  estimated_usd: number;
  /** How many of `draft` fit under the cap. */
  fits: number;
}

/**
 * D-506 step 2: when first drafts start. "reading": as soon as drafting is allowed (the library read finishes, the
 * pursue decision, plan confirm), for every empty question, with a best guess where the library has nothing.
 * "plan": only at plan confirm, for the questions the library covers, asking an expert about thin ones (before step 2).
 * "off": never. Env AUTOPILOT sets it; unset is "reading".
 */
export type FirstDraftsMode = "off" | "plan" | "reading";
export function firstDraftsMode(): FirstDraftsMode {
  const v = process.env.AUTOPILOT?.trim();
  return v === "off" ? "off" : v === "plan" ? "plan" : "reading";
}

/** What started a first-drafts run: the library read finished, the pursue decision, or plan confirm. */
export type FirstDraftsWhy = "reading" | "pursue" | "plan";

/** The policy's cap, or AUTOPILOT_CAP_USD when set (a smaller trial run, or a bigger RFP). */
const autopilotCapUsd = () => {
  const env = Number(process.env.AUTOPILOT_CAP_USD);
  return Number.isFinite(env) && env > 0 ? env : policy.drafting.autopilot_cap_usd.value;
};

/** Every first-draft run on an RFP carries this correlation id prefix, so their spend adds up across runs. */
const runPrefix = (rfp_id: string) => `autopilot-${rfp_id}-`;

/** D-506. What first drafts have already spent on this RFP, every run together: drafts, checks, links and summaries. */
export function firstDraftsSpent(db: Db, rfp_id: string): number {
  return (
    db
      .select({ total: sql<number>`coalesce(sum(${ai_runs.cost_usd}), 0)` })
      .from(ai_runs)
      .where(and(eq(ai_runs.rfp_id, rfp_id), like(ai_runs.correlation_id, `${runPrefix(rfp_id)}%`)))
      .get()?.total ?? 0
  );
}

export const TAKEN_BACK_WAITS = "A person took back the last first drafts on this RFP, so Signet does not start them again. Draft all drafts the rest.";
export const BUDGET_USED = "The first-draft budget for this RFP is used.";
export const RESERVE_KEPT = "First drafts stopped so this week's AI budget keeps its share for reading files.";

/**
 * D-506. Read before each first draft: a sentence ends the run. The cap is what has really been spent, not
 * the estimate the plan made, and first drafts never take the system reserve that reading files needs.
 */
export async function firstDraftsStop(db: Db, rfp_id: string): Promise<string | null> {
  if (firstDraftsSpent(db, rfp_id) >= autopilotCapUsd()) return BUDGET_USED;
  // The drafts, their checks and the reworded links can each run on a different tier's provider: every one keeps its reserve.
  const providers = new Set(Object.values(await getTiers(db)).map((t) => t.provider));
  for (const provider of providers) if (await onlyReserveLeft(provider, db)) return RESERVE_KEPT;
  return null;
}

/** Requirements with an expert question not yet answered or withdrawn: drafted, waiting, or overdue. */
function alreadyAsked(db: Db, rfp_id: string): Set<string> {
  return new Set(
    db
      .select({ requirement_id: sme_questions.requirement_id, status: sme_questions.status })
      .from(sme_questions)
      .where(eq(sme_questions.rfp_id, rfp_id))
      .all()
      .filter((q) => q.requirement_id && q.status !== "answered" && q.status !== "withdrawn")
      .map((q) => q.requirement_id!),
  );
}

/** `per_question_usd` is what one expert question is estimated to cost; each thin question reserves it. */
export function autopilotPlan(db: Db, rfp_id: string, per_draft_usd: number, per_question_usd = 0): AutopilotPlan {
  const open = requirementsNeedingDraft(db, rfp_id);
  const levels = new Map((latestCoverage(db, rfp_id)?.rows ?? []).map((r) => [r.requirement_id, r.level] as const));
  const asked = alreadyAsked(db, rfp_id);
  // A question the read didn't reach is drafted: the drafter says so itself when nothing fits.
  const gaps = open.filter((r) => levels.get(r.requirement_id) === "none").map((r) => r.requirement_id);
  // D-114: the heaviest-scored questions first, so the cap is spent where the points are.
  const draft = open
    .filter((r) => levels.get(r.requirement_id) !== "none")
    .map((r) => r.requirement_id)
    .sort(byWeight(scoringWeights(db, rfp_id)));
  const thin = new Set(draft.filter((id) => levels.get(id) === "partial" && !asked.has(id)));

  // Heaviest first, then package order, until the next question would pass what is left of the cap (D-506: every run counts).
  const cap = Math.max(autopilotCapUsd() - firstDraftsSpent(db, rfp_id), 0);
  let spent = 0;
  let fits = 0;
  for (const id of draft) {
    const cost = Math.max(per_draft_usd, 0.001) + (thin.has(id) ? per_question_usd : 0);
    if (spent + cost > cap + 1e-9) break;
    spent += cost;
    fits += 1;
  }
  return { draft, ask: draft.slice(0, fits).filter((id) => thin.has(id)), gaps, fits, estimated_usd: Number(spent.toFixed(2)) };
}

/**
 * After a thin question's draft: the facts the drafter said it couldn't find
 * (`open_questions`, which feed AI-TASK-011) go to the subject area's expert as one expert question,
 * waiting for approval. A draft that found everything asks nothing. A declined draft asks for the
 * answer itself. The question is routed as "Ask an expert" routes it.
 */
export async function askAboutThinDraft(
  db: Db,
  gateway: AiGateway,
  input: { requirement_id: string; draft: DraftResult; correlation_id: string },
): Promise<{ sme_question_id: string | null; cost_usd: number }> {
  const none = { sme_question_id: null, cost_usd: 0 };
  const q = db.select().from(requirements).where(eq(requirements.requirement_id, input.requirement_id)).get();
  if (!q || alreadyAsked(db, q.rfp_id).has(q.requirement_id)) return none;

  const item = input.draft.status === "ok" ? input.draft.response_item : null;
  const missing = item ? openQuestionsFor(db, item.ai_run_id).map((s) => s.trim()).filter(Boolean) : input.draft.status === "cannot_complete_safely" ? [q.requirement_text] : [];
  if (!missing.length) return none;
  const domain = questionCover(db, q)?.domain ?? questionDomains(q)[0];
  if (!domain) return none;

  const asked = await draftSmeQuestion(db, gateway, {
    response_item_id: item?.response_item_id,
    requirement_id: q.requirement_id,
    domain,
    open_question: missing.slice(0, 3).join("\n"),
    correlation_id: input.correlation_id,
  });
  if (!asked.ok) return none;
  const cost = asked.question.ai_run_id ? db.select({ cost: ai_runs.cost_usd }).from(ai_runs).where(eq(ai_runs.ai_run_id, asked.question.ai_run_id)).get()?.cost : null;
  return { sme_question_id: asked.question.sme_question_id, cost_usd: cost ?? 0 };
}

export interface FirstDraftsPreview {
  /** Questions first drafts would draft or guess now, under the cap. */
  fits: number;
  /** Questions the library covers, drafted or not. */
  covered: number;
  /** Questions the library has nothing for. In "reading", each gets a best guess, except an expert's subject. */
  gaps: number;
  /** D-506 step 2: of the gaps, the ones that get a best guess. */
  guesses: number;
  estimated_usd: number;
  cap_usd: number;
  mode: Exclude<FirstDraftsMode, "off">;
}

/** D-506 step 2. Every empty question, heaviest first: a draft where the library covers it, a best guess where it has nothing. */
export interface ReadingPlan {
  draft: string[];
  /** Gaps that get a best guess instead of a draft. */
  guess: string[];
  /** Gaps in an expert's subject (pricing, legal and the rest): no guess, they wait for an expert. */
  experts: string[];
  /** The questions that fit under what is left of the cap, heaviest first. */
  only: string[];
  fits: number;
  estimated_usd: number;
}

export function readingPlan(db: Db, rfp_id: string, cost: { draft: number; guess: number }): ReadingPlan {
  const open = requirementsNeedingDraft(db, rfp_id);
  const levels = new Map((latestCoverage(db, rfp_id)?.rows ?? []).map((r) => [r.requirement_id, r.level] as const));
  const gap = (r: (typeof open)[number]) => levels.get(r.requirement_id) === "none";
  const draft = open.filter((r) => !gap(r)).map((r) => r.requirement_id);
  const guess = open.filter((r) => gap(r) && !EXPERTS_ONLY.has(r.category)).map((r) => r.requirement_id);
  const experts = open.filter((r) => gap(r) && EXPERTS_ONLY.has(r.category)).map((r) => r.requirement_id);
  const partial = new Set(open.filter((r) => levels.get(r.requirement_id) === "partial" && !EXPERTS_ONLY.has(r.category)).map((r) => r.requirement_id));
  const guessing = new Set(guess);
  const queue = [...draft, ...guess].sort(byWeight(scoringWeights(db, rfp_id)));
  const cap = Math.max(autopilotCapUsd() - firstDraftsSpent(db, rfp_id), 0);
  let spent = 0;
  let fits = 0;
  for (const id of queue) {
    // A draft the library covers only in part is likely followed by a guess for the rest.
    const c = guessing.has(id) ? Math.max(cost.guess, 0.001) : Math.max(cost.draft, 0.001) + (partial.has(id) ? cost.guess : 0);
    if (spent + c > cap + 1e-9) break;
    spent += c;
    fits += 1;
  }
  return { draft, guess, experts, only: queue.slice(0, fits), fits, estimated_usd: Number(spent.toFixed(2)) };
}

const draftCost = async (db: Db, rfp_id: string) => (await estimatedDraftCostUsd(db, rfp_id)) ?? 0.03;
const askCost = async (db: Db) => (await estimatedTaskCostUsd(db, "AI-TASK-011", { input: 1_500, output: 500 })) ?? 0.01;
const guessCost = async (db: Db, rfp_id: string) => (await estimatedTaskCostUsd(db, "AI-TASK-047", { input: 8_000, output: 1_500 }, rfp_id)) ?? 0.05;
const hasAnswers = (db: Db, rfp_id: string) => !!db.select({ id: response_items.response_item_id }).from(response_items).where(eq(response_items.rfp_id, rfp_id)).get();

/**
 * What first drafts will spend, said before they run. Null when nothing would start: first drafts are off, or,
 * before step 2 ("plan"), the RFP already has answers.
 */
export async function firstDraftsPreview(db: Db, rfp_id: string): Promise<FirstDraftsPreview | null> {
  const mode = firstDraftsMode();
  if (mode === "off") return null;
  if (mode === "plan") {
    if (hasAnswers(db, rfp_id)) return null;
    const plan = autopilotPlan(db, rfp_id, await draftCost(db, rfp_id), await askCost(db));
    return { mode, fits: plan.fits, covered: plan.draft.length, gaps: plan.gaps.length, guesses: 0, estimated_usd: plan.estimated_usd, cap_usd: autopilotCapUsd() };
  }
  const plan = readingPlan(db, rfp_id, { draft: await draftCost(db, rfp_id), guess: await guessCost(db, rfp_id) });
  return { mode, fits: plan.fits, covered: plan.draft.length, gaps: plan.guess.length + plan.experts.length, guesses: plan.guess.length, estimated_usd: plan.estimated_usd, cap_usd: autopilotCapUsd() };
}

export type AutopilotStart = { started: true; job_id: string; fits: number; guesses: number } | { started: false; reason: string };

/** "First drafts are underway for 40 questions, 12 of them as best guesses for a person to check." */
export function firstDraftsLine(s: { fits: number; guesses: number }): string {
  const n = `${s.fits} ${s.fits === 1 ? "question" : "questions"}`;
  return `First drafts are underway for ${n}${s.guesses ? `, ${s.guesses} of them as best ${s.guesses === 1 ? "guess" : "guesses"} for a person to check` : ""}.`;
}

/**
 * D-506: starts first drafts in the background when drafting is allowed and nothing is drafting. Returns at once.
 * Every trigger calls this one start; the switch decides which triggers start a run. Before step 2 ("plan") only plan
 * confirm does, once, while the RFP has no answer. In "reading" every trigger does, for the questions still empty,
 * so after a re-read only the new questions are drafted, and the cap counts every run together.
 */
export async function startFirstDrafts(db: Db, gateway: AiGateway, rfp_id: string, why: FirstDraftsWhy): Promise<AutopilotStart> {
  const mode = firstDraftsMode();
  if (mode === "off") return { started: false, reason: "First drafts are off." };
  if (mode === "plan" && why !== "plan") return { started: false, reason: "First drafts start when the plan is confirmed." };
  const refusal = draftingRefusal(db, rfp_id);
  if (refusal) return { started: false, reason: refusal };
  // D-506b, D-519: the one start rule. With the switch off, a pre-decision authorization lets a person draft; it never starts a run.
  if (mode === "reading" && !firstDraftsMayStart(db, rfp_id)) return { started: false, reason: "First drafts start after the pursue decision." };
  if (drafterLive(latestDraftingJob(db, rfp_id))) return { started: false, reason: "Drafting is already running." };
  // Each question is read against the library before it is drafted or guessed; the read starts the run when it ends.
  if (mode === "reading" && !latestCoverage(db, rfp_id)) return { started: false, reason: "The library read has not finished yet." };
  // A person took the last run back: first drafts do not start again on their own; Draft all does what is left.
  if (mode === "reading" && (await import("./take-back")).firstDraftsTakenBack(db, rfp_id)) return { started: false, reason: TAKEN_BACK_WAITS };
  const correlation_id = `${runPrefix(rfp_id)}${Date.now()}`;

  if (mode === "plan") {
    if (hasAnswers(db, rfp_id)) return { started: false, reason: "This RFP already has answers; first drafts run only once." };
    const plan = autopilotPlan(db, rfp_id, await draftCost(db, rfp_id), await askCost(db));
    if (plan.fits === 0) return { started: false, reason: plan.draft.length ? "The first-draft budget does not cover one draft." : "The library covers none of the questions." };
    const only = plan.draft.slice(0, plan.fits);
    // The thin questions ride on the row, so a run picked up after a restart still asks.
    const job = enqueueDrafting(db, gateway, rfp_id, correlation_id, `First drafts: ${plan.fits} ${plan.fits === 1 ? "question" : "questions"} the library covers`, { autopilot: true, gaps: plan.gaps.length, only, limit: plan.fits, ask: plan.ask });
    if (!job) return { started: false, reason: "Drafting is already running." };
    return { started: true, job_id: job.job_id, fits: plan.fits, guesses: 0 };
  }

  const plan = readingPlan(db, rfp_id, { draft: await draftCost(db, rfp_id), guess: await guessCost(db, rfp_id) });
  if (plan.fits === 0) {
    return { started: false, reason: plan.draft.length + plan.guess.length ? "The first-draft budget for this RFP is used." : "Every question has an answer, a best guess or an expert's subject." };
  }
  const guesses = plan.only.filter((id) => plan.guess.includes(id));
  // B3: nothing asks an expert on its own; the blanks in the best guesses say what is missing.
  const job = enqueueDrafting(db, gateway, rfp_id, correlation_id, `First drafts: ${plan.fits} ${plan.fits === 1 ? "question" : "questions"}`, {
    autopilot: true,
    why,
    gaps: plan.guess.length + plan.experts.length,
    only: plan.only,
    limit: plan.fits,
    guess: guesses,
    guess_after: true,
  });
  if (!job) return { started: false, reason: "Drafting is already running." };
  return { started: true, job_id: job.job_id, fits: plan.fits, guesses: guesses.length };
}

/** Of the expert questions a finished autopilot run drafted, how many still wait for a person's approval. */
export function asksWaiting(db: Db, job: { payload: unknown; result: unknown } | null | undefined): number {
  const ids = (job?.result as { asked?: string[] } | null)?.asked ?? [];
  if (!(job?.payload as { autopilot?: boolean } | null)?.autopilot || !ids.length) return 0;
  return db
    .select({ id: sme_questions.sme_question_id })
    .from(sme_questions)
    .where(and(inArray(sme_questions.sme_question_id, ids), eq(sme_questions.status, "pending_dispatch_approval")))
    .all().length;
}
