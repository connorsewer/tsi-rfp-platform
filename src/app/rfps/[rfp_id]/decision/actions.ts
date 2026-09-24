"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { gateway } from "@/lib/ai-gateway/index";
import * as E from "@/lib/domain/enums";
import { generateDecisionPackage } from "@/lib/decide/package";
import { recordBidDecision, type DecisionSource, type PursuitDecision } from "@/lib/decide/decision";
import { authorizePreDecisionWork } from "@/lib/decide/predecision";
import { assignTier, recommendTier, type SupportTier } from "@/lib/decide/tier";
import { plainError } from "@/lib/ai-gateway/plain-error";
import { readSimilarLosses } from "@/lib/outcomes/loss-judge";

export interface DecideActionResult {
  ok: boolean;
  message: string;
}

const correlation = (rfp_id: string) => `decide-${rfp_id}-${Date.now()}`;

function refresh(rfp_id: string): void {
  // The header, stage bar and every Decide page read these rows.
  revalidatePath(`/rfps/${rfp_id}`, "layout");
}

/** Wraps a write so a guard's message reaches the form instead of a stack trace. */
async function attempt(rfp_id: string, run: () => Promise<string> | string): Promise<DecideActionResult> {
  try {
    const message = await run();
    refresh(rfp_id);
    return { ok: true, message };
  } catch (err) {
    return { ok: false, message: plainError(err) };
  }
}

export async function runDecisionPackage(rfp_id: string): Promise<DecideActionResult> {
  return attempt(rfp_id, async () => {
    const db = getDb();
    const result = await generateDecisionPackage(db, gateway, rfp_id, correlation(rfp_id));
    if (result.status !== "ok" || !result.decision_package) throw new Error(result.reason ?? "no detail recorded");
    void readSimilarLosses(db, gateway, rfp_id);
    const judged = Object.keys(result.dimension_scores).length;
    return `Version ${result.decision_package.version} is ready. ${judged ? `The judge scored ${judged} dimensions.` : `No dimension scores: ${result.judge_blocked_reason ?? "the judge was unavailable"}.`}`;
  });
}

/** The pursue decision. A person, a rationale, and an override reason when it differs. */
export async function submitBidDecision(rfp_id: string, formData: FormData): Promise<DecideActionResult> {
  const decision = String(formData.get("decision") ?? "") as PursuitDecision;
  const decision_source = String(formData.get("decision_source") ?? "") as DecisionSource;
  if (!E.PURSUIT_DECISION.includes(decision)) return { ok: false, message: "Pick a decision." };
  if (!E.DECISION_SOURCE.includes(decision_source)) return { ok: false, message: "Choose the lane: standard, owner pre-decided or executive override." };
  if (!String(formData.get("rationale") ?? "").trim()) return { ok: false, message: "Say why. The rationale stays on the record with the decision." };
  const next_action = String(formData.get("next_action") ?? "").trim();
  if (!next_action) return { ok: false, message: "Say what happens next." };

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
      evidence_reference_ids: formData.getAll("evidence_reference_ids").map(String).filter(Boolean),
      next_action,
      correlation_id: correlation(rfp_id),
    });
    const moved = result.new_state === result.previous_state ? "The RFP stays where it is." : `The RFP moves to ${result.new_state.replace(/_/g, " ")}.`;
    return `Decision recorded${result.override_flag ? " as an override" : ""}. ${moved}`;
  });
}

export async function submitPreDecisionAuthorization(rfp_id: string, formData: FormData): Promise<DecideActionResult> {
  const hours = Number(formData.get("effort_cap_hours"));
  if (!Number.isFinite(hours) || hours <= 0) return { ok: false, message: "Enter a cap in hours, above zero." };
  const rationale = String(formData.get("rationale") ?? "").trim();
  if (!rationale) return { ok: false, message: "Say why the work starts before the decision." };

  return attempt(rfp_id, () => {
    const result = authorizePreDecisionWork(getDb(), {
      rfp_id,
      authorized_by: String(formData.get("authorized_by") ?? ""),
      effort_cap_hours: hours,
      escalation_owner_id: String(formData.get("escalation_owner_id") ?? "") || undefined,
      rationale,
      correlation_id: correlation(rfp_id),
    });
    return `${result.authorization.effort_cap_hours} hours authorized. The RFP now reads work started, decision pending.`;
  });
}

export async function runTierRecommendation(rfp_id: string): Promise<DecideActionResult> {
  return attempt(rfp_id, async () => {
    const result = await recommendTier(getDb(), gateway, rfp_id, correlation(rfp_id));
    if (result.status !== "ok" || !result.recommendation) throw new Error(result.reason ?? "The tier recommendation did not run.");
    return `Suggests ${result.recommendation.recommended_tier.replace(/_/g, " ")}. A person still assigns it.`;
  });
}

export async function submitTierAssignment(rfp_id: string, formData: FormData): Promise<DecideActionResult> {
  const assigned_tier = String(formData.get("assigned_tier") ?? "") as SupportTier;
  if (!E.SUPPORT_TIER.includes(assigned_tier)) return { ok: false, message: "Choose a tier." };

  return attempt(rfp_id, () => {
    const result = assignTier(getDb(), {
      rfp_id,
      assigned_tier,
      assigned_by: String(formData.get("assigned_by") ?? ""),
      override_reason: String(formData.get("override_reason") ?? ""),
      correlation_id: correlation(rfp_id),
    });
    const tier = result.assignment.assigned_tier.replace(/_/g, " ");
    return `${tier[0].toUpperCase()}${tier.slice(1)} assigned${result.override_flag ? ` over the suggested ${result.assignment.recommended_tier.replace(/_/g, " ")}` : ""}. ${result.assignment.deliverables.length} deliverables.`;
  });
}

function splitLines(value: FormDataEntryValue | null): string[] {
  return String(value ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}
