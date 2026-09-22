"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { gateway } from "@/lib/ai-gateway/index";
import { approvePlan, generatePlan } from "@/lib/decide/plan";
import type { DecideActionResult } from "../decision/actions";

const correlation = (rfp_id: string) => `decide-${rfp_id}-${Date.now()}`;

function refresh(rfp_id: string): void {
  revalidatePath(`/rfps/${rfp_id}/plan`);
  revalidatePath(`/rfps/${rfp_id}`);
}

export async function runPlanGeneration(rfp_id: string): Promise<DecideActionResult> {
  try {
    const result = await generatePlan(getDb(), gateway, rfp_id, correlation(rfp_id));
    refresh(rfp_id);
    if (result.status !== "ok") return { ok: false, message: result.reason ?? "The plan did not generate." };
    const pulled = result.clamped > 0 ? ` ${result.clamped} date${result.clamped === 1 ? "" : "s"} past the deadline pulled back to it.` : "";
    const added = result.submission_milestone_added ? " A submission milestone was added at the deadline." : "";
    return { ok: true, message: `${result.milestones.length} milestones, ${result.tasks.length} tasks.${pulled}${added} $${result.cost_usd.toFixed(4)}.` };
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }
}

export async function submitPlanApproval(rfp_id: string, formData: FormData): Promise<DecideActionResult> {
  try {
    const result = approvePlan(getDb(), {
      rfp_id,
      approved_by: String(formData.get("approved_by") ?? ""),
      kickoff_waiver_reason: String(formData.get("kickoff_waiver_reason") ?? "") || undefined,
      correlation_id: correlation(rfp_id),
    });
    refresh(rfp_id);
    return { ok: true, message: `Approved. tier assigned → ${result.states.join(" → ")}. Kickoff waived and recorded.` };
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }
}
