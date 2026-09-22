"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { gateway } from "@/lib/ai-gateway/index";
import * as E from "@/lib/domain/enums";
import { generateDecisionPackage } from "@/lib/decide/package";
import { recordBidDecision, type DecisionSource, type PursuitDecision } from "@/lib/decide/decision";
import { authorizePreDecisionWork } from "@/lib/decide/predecision";
import { assignTier, recommendTier, type SupportTier } from "@/lib/decide/tier";

export interface DecideActionResult {
  ok: boolean;
  message: string;
}

const correlation = (rfp_id: string) => `decide-${rfp_id}-${Date.now()}`;

function refresh(rfp_id: string): void {
  revalidatePath(`/rfps/${rfp_id}/decision`);
  revalidatePath(`/rfps/${rfp_id}/plan`);
  revalidatePath(`/rfps/${rfp_id}`);
}

/** Wraps a write so a guard's message reaches the form instead of a stack trace. */
async function attempt(rfp_id: string, run: () => Promise<string> | string): Promise<DecideActionResult> {
  try {
    const message = await run();
    refresh(rfp_id);
    return { ok: true, message };
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }
}

export async function runDecisionPackage(rfp_id: string): Promise<DecideActionResult> {
  return attempt(rfp_id, async () => {
    const result = await generateDecisionPackage(getDb(), gateway, rfp_id, correlation(rfp_id));
    if (result.status !== "ok" || !result.decision_package) throw new Error(result.reason ?? "The decision package did not generate.");
    const judged = Object.keys(result.dimension_scores).length;
    return `Version ${result.decision_package.version}. ${judged ? `${judged} dimensions scored by the ${result.judge_adapter} judge.` : `No dimension scores: ${result.judge_blocked_reason ?? "the judge was unavailable"}.`} $${result.cost_usd.toFixed(4)}.`;
  });
}

/** The pursue decision. A person, a rationale, and an override reason when it differs. */
export async function submitBidDecision(rfp_id: string, formData: FormData): Promise<DecideActionResult> {
  const decision = String(formData.get("decision") ?? "") as PursuitDecision;
  const decision_source = String(formData.get("decision_source") ?? "") as DecisionSource;
  if (!E.PURSUIT_DECISION.includes(decision)) return { ok: false, message: "Pick a decision." };
  if (!E.DECISION_SOURCE.includes(decision_source)) return { ok: false, message: "Say where the decision came from." };

  return attempt(rfp_id, () => {
    const result = recordBidDecision(getDb(), {
      rfp_id,
      decision,
      decision_source,
      decision_owner_id: String(formData.get("decision_owner_id") ?? ""),
      rationale: String(formData.get("rationale") ?? ""),
      conditions: splitLines(formData.get("conditions")),
      decision_package_id: String(formData.get("decision_package_id") ?? "") || null,
      override_reason: String(formData.get("override_reason") ?? ""),
      correlation_id: correlation(rfp_id),
    });
    const moved = result.new_state === result.previous_state ? "The RFP stays where it is." : `${result.previous_state.replace(/_/g, " ")} → ${result.new_state.replace(/_/g, " ")}.`;
    return `Recorded${result.override_flag ? " as an override" : ""}. ${moved}`;
  });
}

export async function submitPreDecisionAuthorization(rfp_id: string, formData: FormData): Promise<DecideActionResult> {
  const hours = Number(formData.get("effort_cap_hours"));
  if (!Number.isFinite(hours) || hours <= 0) return { ok: false, message: "Enter a cap in hours, above zero." };

  return attempt(rfp_id, () => {
    const result = authorizePreDecisionWork(getDb(), {
      rfp_id,
      authorized_by: String(formData.get("authorized_by") ?? ""),
      effort_cap_hours: hours,
      escalation_owner_id: String(formData.get("escalation_owner_id") ?? "") || undefined,
      correlation_id: correlation(rfp_id),
    });
    return `${result.authorization.effort_cap_hours} hours authorized, expiring ${result.authorization.expiration_at}. The RFP now reads work started, decision pending.`;
  });
}

export async function runTierRecommendation(rfp_id: string): Promise<DecideActionResult> {
  return attempt(rfp_id, async () => {
    const result = await recommendTier(getDb(), gateway, rfp_id, correlation(rfp_id));
    if (result.status !== "ok" || !result.recommendation) throw new Error(result.reason ?? "The tier recommendation did not run.");
    return `Recommends ${result.recommendation.recommended_tier.replace(/_/g, " ")}. $${result.cost_usd.toFixed(4)}. A person still assigns it.`;
  });
}

export async function submitTierAssignment(rfp_id: string, formData: FormData): Promise<DecideActionResult> {
  const assigned_tier = String(formData.get("assigned_tier") ?? "") as SupportTier;
  if (!E.SUPPORT_TIER.includes(assigned_tier)) return { ok: false, message: "Pick a tier." };

  return attempt(rfp_id, () => {
    const result = assignTier(getDb(), {
      rfp_id,
      assigned_tier,
      assigned_by: String(formData.get("assigned_by") ?? ""),
      override_reason: String(formData.get("override_reason") ?? ""),
      correlation_id: correlation(rfp_id),
    });
    return `${result.assignment.assigned_tier.replace(/_/g, " ")} assigned${result.override_flag ? ` over the recommended ${result.assignment.recommended_tier.replace(/_/g, " ")}` : ""}. ${result.assignment.deliverables.length} deliverables.`;
  });
}

function splitLines(value: FormDataEntryValue | null): string[] {
  return String(value ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}
