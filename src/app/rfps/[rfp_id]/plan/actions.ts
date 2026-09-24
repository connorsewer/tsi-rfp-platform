"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { gateway } from "@/lib/ai-gateway/index";
import { approvePlan, generatePlan } from "@/lib/decide/plan";
import type { DecideActionResult } from "../decision/actions";
import { plainError } from "@/lib/ai-gateway/plain-error";

const correlation = (rfp_id: string) => `decide-${rfp_id}-${Date.now()}`;

function refresh(rfp_id: string): void {
  revalidatePath(`/rfps/${rfp_id}`, "layout");
}

export async function runPlanGeneration(rfp_id: string): Promise<DecideActionResult> {
  try {
    const result = await generatePlan(getDb(), gateway, rfp_id, correlation(rfp_id));
    refresh(rfp_id);
    if (result.status !== "ok") return { ok: false, message: result.reason ?? "no detail recorded" };
    const pulled = result.clamped > 0 ? ` ${result.clamped} date${result.clamped === 1 ? "" : "s"} past the deadline pulled back to it.` : "";
    const added = result.submission_milestone_added ? " A submission milestone was added at the deadline." : "";
    return { ok: true, message: `${result.milestones.length} milestones, ${result.tasks.length} tasks.${pulled}${added}` };
  } catch (err) {
    return { ok: false, message: plainError(err) };
  }
}

export async function submitPlanApproval(rfp_id: string, formData: FormData): Promise<DecideActionResult> {
  // Approval always waives the live kick-off in this build (approvePlan), so the reason is required.
  const reason = String(formData.get("kickoff_waiver_reason") ?? "").trim();
  if (!reason) return { ok: false, message: "Say why the live kick-off is waived." };
  try {
    approvePlan(getDb(), {
      rfp_id,
      approved_by: String(formData.get("approved_by") ?? ""),
      kickoff_waiver_reason: reason,
      correlation_id: correlation(rfp_id),
    });
    refresh(rfp_id);
    return { ok: true, message: `Plan approved. The RFP moves to drafting and the kick-off waiver is on the record.` };
  } catch (err) {
    return { ok: false, message: plainError(err) };
  }
}
