"use server";

import { acting, writer } from "@/lib/shell/me";
import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { inArray } from "drizzle-orm";
import { GATE_FINAL_DISPOSITION } from "@/lib/domain/enums";
import { requirement_gates } from "@/lib/domain/schema";
import { GATE_BATCH_PREFIX, decideGate, type GateFinalDisposition } from "@/lib/extract/gates";
import { attachLibraryDocument, clearArtifact, markArtifactProvided } from "@/lib/library/artifacts";
import { attachKeyPersonnel } from "@/lib/library/key-personnel";
import { gateway } from "@/lib/ai-gateway/index";
import { startStep } from "@/lib/chain/steps";
import { addRequiredArtifact, addRequirement, changeRequirementKinds, editRequirement, joinWithNext, removeRequiredArtifact, removeRequirement } from "@/lib/extract/edit";

export interface GateActionResult {
  ok: boolean;
  message: string;
}

/** The only UI path to a final disposition. A person and a rationale, every time. */
export async function recordGateDisposition(rfp_id: string, formData: FormData): Promise<GateActionResult> {
  const gate_id = String(formData.get("gate_id") ?? "");
  const disposition = String(formData.get("final_disposition") ?? "");
  const decided_by = await acting();
  const notes = String(formData.get("notes") ?? "");

  if (!GATE_FINAL_DISPOSITION.includes(disposition as GateFinalDisposition)) return { ok: false, message: "Pick a disposition." };
  // package.md: the rationale is required (rule 12 acts carry a reason). decideGate itself still accepts none.
  if (!notes.trim()) return { ok: false, message: "Say what settled it. The rationale stays on the record with your name." };

  const result = decideGate(getDb(), { gate_id, final_disposition: disposition as GateFinalDisposition, decided_by, notes });
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  if (!result.ok) return { ok: false, message: result.error ?? "Could not record that disposition." };
  return { ok: true, message: "Disposition recorded." };
}

/**
 * Accept the system's pass suggestion for several gates at once, with one rationale the
 * person wrote for all of them. Each gate is still decided through `decideGate`, so each
 * gets its own disposition and its own event under the person's name. Only gates the
 * system suggested as pass qualify: anything else needs its own reason.
 */
export async function recordSuggestedPasses(rfp_id: string, formData: FormData): Promise<GateActionResult> {
  const gate_ids = [...new Set(formData.getAll("gate_id").map(String).filter(Boolean))];
  const decided_by = await acting();
  const notes = String(formData.get("notes") ?? "");
  if (gate_ids.length === 0) return { ok: false, message: "Pick at least one gate." };
  if (!notes.trim()) return { ok: false, message: "Say what settled them. The rationale stays on every gate with your name." };

  const db = getDb();
  const rows = db.select().from(requirement_gates).where(inArray(requirement_gates.gate_id, gate_ids)).all();
  if (rows.length !== gate_ids.length || rows.some((g) => g.rfp_id !== rfp_id)) return { ok: false, message: "One of those gates is gone. Reload and try again." };
  if (rows.some((g) => g.system_classification !== "pass_candidate")) return { ok: false, message: "Only gates suggested as pass can be recorded together. Decide the others one at a time." };
  if (rows.some((g) => g.final_disposition !== "unresolved")) return { ok: false, message: "Someone already decided one of those gates. Reload and try again." };

  let recorded = 0;
  const correlation_id = `${GATE_BATCH_PREFIX}${rfp_id}-${Date.now()}`;
  for (const gate_id of gate_ids) {
    const result = decideGate(db, { gate_id, final_disposition: "pass", decided_by, notes, correlation_id });
    if (!result.ok) {
      revalidatePath(`/rfps/${rfp_id}`, "layout");
      return { ok: false, message: `${recorded} recorded, then: ${result.error ?? "a disposition failed."}` };
    }
    recorded += 1;
  }
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  return { ok: true, message: `${recorded} ${recorded === 1 ? "gate" : "gates"} recorded as pass.` };
}

/** D-021: attach the library's current file for a required artifact. Refuses expired or replaced files. */
export async function attachArtifactFile(rfp_id: string, formData: FormData): Promise<GateActionResult> {
  const result = attachLibraryDocument(getDb(), {
    rfp_id,
    required_artifact_id: String(formData.get("required_artifact_id") ?? ""),
    content_item_id: String(formData.get("content_item_id") ?? ""),
    actor_id: await acting(),
  });
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  return result;
}

/** D-021: provided some other way (a signed form, a notarized page). The person's word is the record. */
export async function markArtifactProvidedAction(rfp_id: string, formData: FormData): Promise<GateActionResult> {
  const result = markArtifactProvided(getDb(), {
    rfp_id,
    required_artifact_id: String(formData.get("required_artifact_id") ?? ""),
    actor_id: await acting(),
  });
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  return result;
}

export async function clearArtifactAction(rfp_id: string, formData: FormData): Promise<GateActionResult> {
  const result = clearArtifact(getDb(), {
    rfp_id,
    required_artifact_id: String(formData.get("required_artifact_id") ?? ""),
    actor_id: await acting(),
  });
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  return result;
}

/** D-024: the people whose resumes or bios go in, one current file each. */
export async function attachKeyPersonnelAction(rfp_id: string, formData: FormData): Promise<GateActionResult> {
  const result = attachKeyPersonnel(getDb(), {
    rfp_id,
    required_artifact_id: String(formData.get("required_artifact_id") ?? ""),
    content_item_ids: formData.getAll("content_item_id").map(String).filter(Boolean),
    actor_id: await acting(),
  });
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  return result;
}

const requirementFields = (formData: FormData) => ({
  text: String(formData.get("text") ?? ""),
  label: String(formData.get("label") ?? ""),
  mandatory_level: String(formData.get("mandatory_level") ?? ""),
  kind: String(formData.get("kind") ?? ""),
  heading_level: String(formData.get("heading_level") ?? ""),
});

function refreshQuestions(rfp_id: string): void {
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  revalidatePath("/today");
}

/** AE-2: a question extraction missed, added by a person. */
export async function addRequirementAction(rfp_id: string, formData: FormData): Promise<GateActionResult> {
  const result = addRequirement(getDb(), { rfp_id, actor_id: await acting(), after: String(formData.get("after") ?? "") || null, ...requirementFields(formData) });
  if (result.ok) refreshQuestions(rfp_id);
  return result;
}

/** AE-2: a question extraction got wrong, corrected in place. A re-run keeps the correction. */
export async function editRequirementAction(rfp_id: string, formData: FormData): Promise<GateActionResult> {
  const result = editRequirement(getDb(), { rfp_id, requirement_id: String(formData.get("requirement_id") ?? ""), actor_id: await acting(), ...requirementFields(formData) });
  if (result.ok) refreshQuestions(rfp_id);
  return result;
}

/** Several requirements' kind at once: the ids come comma-separated in `requirement_ids`. */
export async function changeKindsAction(rfp_id: string, formData: FormData): Promise<GateActionResult> {
  const requirement_ids = String(formData.get("requirement_ids") ?? "").split(",").filter(Boolean);
  const result = changeRequirementKinds(getDb(), { rfp_id, requirement_ids, kind: String(formData.get("kind") ?? ""), heading_level: String(formData.get("heading_level") ?? ""), actor_id: await acting() });
  refreshQuestions(rfp_id);
  return result;
}

/**
 * A5-05: "Read the RFP again", on Files and Requirements. The files, fields, requirements and forms are
 * read again with the current reader, keeping what a person confirmed (requirements as D-168).
 */
export async function rereadAction(rfp_id: string): Promise<GateActionResult> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const r = startStep(getDb(), gateway, rfp_id, "reread", { after: "person", actor_id: gate.me.actorId });
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  return { ok: r.ok, message: r.message };
}

/** AE-2: a soft remove, refused while a draft, an expert question or a gate depends on it. */
export async function removeRequirementAction(rfp_id: string, formData: FormData): Promise<GateActionResult> {
  const result = removeRequirement(getDb(), { rfp_id, requirement_id: String(formData.get("requirement_id") ?? ""), actor_id: await acting() });
  if (result.ok) refreshQuestions(rfp_id);
  return result;
}

/** D-174: one question the extraction split in two, joined back into the row above. */
export async function joinWithNextAction(rfp_id: string, formData: FormData): Promise<GateActionResult> {
  const result = joinWithNext(getDb(), { rfp_id, requirement_id: String(formData.get("requirement_id") ?? ""), next_id: String(formData.get("next_id") ?? ""), actor_id: await acting() });
  if (result.ok) refreshQuestions(rfp_id);
  return result;
}

/** AE-2: a form or attachment the instructions name that extraction missed. */
export async function addArtifactAction(rfp_id: string, formData: FormData): Promise<GateActionResult> {
  const result = addRequiredArtifact(getDb(), { rfp_id, name: String(formData.get("name") ?? ""), actor_id: await acting() });
  if (result.ok) refreshQuestions(rfp_id);
  return result;
}

/** AE-2: one the RFP doesn't ask for after all. Refused while it's marked provided. */
export async function removeArtifactAction(rfp_id: string, formData: FormData): Promise<GateActionResult> {
  const result = removeRequiredArtifact(getDb(), { rfp_id, required_artifact_id: String(formData.get("required_artifact_id") ?? ""), actor_id: await acting() });
  if (result.ok) refreshQuestions(rfp_id);
  return result;
}

/** D-069: reads the library against every question, in the background. Jev only; nothing is drafted. */
export async function readLibraryCoverage(rfp_id: string): Promise<GateActionResult> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const r = startStep(getDb(), gateway, rfp_id, "coverage");
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  return { ok: r.ok, message: r.message };
}
