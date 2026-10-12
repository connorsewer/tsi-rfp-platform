"use server";

import { serverAction } from "@/lib/actions/server";

/**
 * The Decision page's acts, defined once in `lib/decide/decision-actions.ts`. The pursue decision,
 * its revision and pre-decision work are rule 12's and a person's alone; the package and the tier
 * suggestion run in the background, charged to whoever presses.
 */
export interface DecideActionResult {
  ok: boolean;
  message: string;
}

const text = (fd: FormData, key: string) => String(fd.get(key) ?? "");
const lines = (value: FormDataEntryValue | null): string[] =>
  String(value ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

/** The decision form, as both the pursue decision and its revision send it. */
const decision = (rfp_id: string, formData: FormData) => ({
  rfp_id,
  decision: text(formData, "decision"),
  decision_source: text(formData, "decision_source"),
  rationale: text(formData, "rationale"),
  next_action: text(formData, "next_action"),
  conditions: lines(formData.get("conditions")),
  decision_package_id: text(formData, "decision_package_id") || null,
  override_reason: text(formData, "override_reason"),
  evidence_reference_ids: formData.getAll("evidence_reference_ids").map(String).filter(Boolean),
  decision_owner_id: text(formData, "decision_owner_id"),
});

/** D-067: the package runs as a background job; the stage bar carries its progress. */
export const runDecisionPackage = serverAction("decision_package_run", (rfp_id: string) => ({ rfp_id }));

/** D-091. A super admin revises the decision in force: a new row, the old one kept. */
export const reviseBidDecision = serverAction("bid_decision_revise", decision);

/** The pursue decision. A person, a rationale, and an override reason when it differs. */
export const submitBidDecision = serverAction("bid_decision_record", decision);

export const submitPreDecisionAuthorization = serverAction("pre_decision_authorize", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  effort_cap_hours: Number(formData.get("effort_cap_hours")),
  escalation_owner_id: text(formData, "escalation_owner_id"),
  rationale: text(formData, "rationale"),
}));

export const runTierRecommendation = serverAction("tier_recommend", (rfp_id: string) => ({ rfp_id }));

/** D-194: a note for the package, in the person's words. */
export const addPackageNote = serverAction("decision_note_add", (rfp_id: string, formData: FormData) => ({ rfp_id, note: text(formData, "note") }));
