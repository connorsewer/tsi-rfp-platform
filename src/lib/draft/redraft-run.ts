import type { Db } from "@/lib/domain/db";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { autopilotCapUsd, draftCost, firstDraftsSpent, runPrefix } from "./autopilot";
import { enqueueDrafting } from "./batch";
import { redraftable } from "./redraft";
import type { Actor } from "./untouched";

/**
 * D-595 PR B. Starting Redraft untouched answers: one drafting run under the first-draft budget, which every
 * first-drafts run counts too (`runPrefix`). Its count and cost are the ones the confirm shows (`redraftPreview`).
 */

export interface RedraftPreview {
  /** Questions `redraftable` finds. */
  count: number;
  /** Of them, the ones the budget left covers. */
  fits: number;
  estimated_usd: number;
}

export async function redraftPreview(db: Db, rfp_id: string): Promise<RedraftPreview> {
  const count = redraftable(db, rfp_id).size;
  // Pricing a draft can store the estimate, so nothing is priced when nothing would be redrafted.
  if (!count) return { count, fits: 0, estimated_usd: 0 };
  const each = Math.max(await draftCost(db, rfp_id), 0.001);
  const left = Math.max(autopilotCapUsd() - firstDraftsSpent(db, rfp_id), 0);
  const fits = Math.min(count, Math.floor((left + 1e-9) / each));
  return { count, fits, estimated_usd: Number((fits * each).toFixed(2)) };
}

const answers = (n: number) => `${n} ${n === 1 ? "answer" : "answers"}`;

/** "Writes new drafts for 23 answers nobody has changed, for about $0.70. Answers a person edited, approved or commented on stay as they are. Undo puts back what was there." */
export function redraftLine(p: RedraftPreview): string {
  const rest = p.count - p.fits;
  return `Writes new drafts for ${answers(p.fits)} nobody has changed, for about $${p.estimated_usd.toFixed(2)}.${rest > 0 ? ` The first-draft budget does not cover ${rest} more.` : ""} Answers a person edited, approved or commented on stay as they are. Undo puts back what was there.`;
}

export type RedraftStart = { ok: true; job_id: string; fits: number; message: string } | { ok: false; message: string };

export const NOTHING_TO_REDRAFT = "No answer is left that only the older drafter wrote and nobody has changed.";

export async function startRedraft(db: Db, gateway: AiGateway, by: Actor, rfp_id: string): Promise<RedraftStart> {
  const p = await redraftPreview(db, rfp_id);
  if (!p.count) return { ok: false, message: NOTHING_TO_REDRAFT };
  if (!p.fits) return { ok: false, message: "The first-draft budget for this RFP is used." };
  const job = enqueueDrafting(db, gateway, rfp_id, `${runPrefix(rfp_id)}redraft-${Date.now()}`, `Redrafting ${answers(p.fits)}`, {
    redraft: true,
    by: { actor_id: by.actor_id, via: by.via },
    only: [...redraftable(db, rfp_id)],
    limit: p.fits,
  });
  if (!job) return { ok: false, message: "Drafting is already running." };
  return { ok: true, job_id: job.job_id, fits: p.fits, message: `Redrafting ${answers(p.fits)}. Each one shows on Draft › Answers as it lands.` };
}
