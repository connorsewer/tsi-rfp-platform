"use server";

import { revalidatePath } from "next/cache";
import { label } from "@/components/rfp/labels";
import { gateway } from "@/lib/ai-gateway/index";
import { getDb } from "@/lib/domain/db";
import { AddFilesError, addFilesToRfp } from "@/lib/ingest/add-files";
import { REQUIREMENTS_FIELD } from "@/lib/ingest/requirements-choice";
import { checkAddendum, type AddendumDate } from "@/lib/ingest/addendum-impact";
import { correctPackageItem } from "@/lib/ingest/corrections";
import { attestPackage } from "@/lib/ingest/portal-checklist";
import { parseChecklistForm } from "@/lib/ingest/portal-checklist-form";
import { acting, writer } from "@/lib/shell/me";
import { continueChain, latestStepJob, startStep, STEP_PATH, STEP_WORKING } from "@/lib/chain/steps";
import type { Db } from "@/lib/domain/db";
import { latestPackage } from "@/lib/decide/context";
import { decisionHistory } from "@/lib/decide/decision";
import { isJobLive } from "@/lib/extract/jobs";
import { handleMissing, reopenMissing } from "@/lib/ingest/missing";
import { confirmStageChecks, setSubmissionMethod, STAGE_CHECKS, STAGE_NAME, type CheckStage } from "@/lib/ingest/stage-checks";

export interface PackageActionResult {
  ok: boolean;
  message: string;
  /** Where the person goes next, when the act opens another page (D-151: the bid decision). */
  nextHref?: string;
}

function refresh(rfp_id: string): void {
  revalidatePath(`/rfps/${rfp_id}/package`);
  revalidatePath(`/rfps/${rfp_id}/extraction`);
  revalidatePath(`/rfps/${rfp_id}/timeline`);
}

/**
 * D-151. The Triage attestation: the record of what the portal held. `attestPackage` owns the
 * completeness state. It no longer unlocks extraction, so the next place is the bid decision
 * when its package is there or on its way, else wherever the chain is.
 */
export async function attest(rfp_id: string, formData: FormData): Promise<PackageActionResult> {
  formData.set("attested_by", await acting());
  const { input, attested_by, error } = parseChecklistForm(formData);
  if (error) return { ok: false, message: error };

  try {
    const db = getDb();
    const result = await attestPackage(db, rfp_id, input, attested_by, { correlation_id: `attest-${rfp_id}-${Date.now()}` });
    // A package that came in before D-151 and was never read starts reading now.
    continueChain(db, gateway, rfp_id, "attested");
    refresh(rfp_id);
    revalidatePath("/today");
    const where = afterTriage(db, rfp_id);
    const state = result.state === "complete_attested" ? "" : ` The package is ${label(result.state).toLowerCase()}.`;
    return { ok: true, message: `Triage checks recorded.${state} ${where.next}`.trim(), nextHref: where.href };
  } catch (err) {
    return { ok: false, message: `The attestation was not recorded: ${(err as Error).message}` };
  }
}

/** Where a person goes once the Triage checks are on the record, and what's next in words. */
function afterTriage(db: Db, rfp_id: string): { href?: string; next: string } {
  const root = `/rfps/${rfp_id}`;
  if (decisionHistory(db, rfp_id).length > 0) return { next: "" };
  if (latestPackage(db, rfp_id)) return { href: `${root}/decision`, next: "Next: the bid decision." };
  if (isJobLive(latestStepJob(db, rfp_id, "decision_package"))) return { href: `${root}/decision`, next: "The decision package is being written; the bid decision comes next." };
  for (const kind of ["coverage", "extraction", "inventory"] as const) {
    if (isJobLive(latestStepJob(db, rfp_id, kind))) return { href: `${root}/${STEP_PATH[kind]}`, next: `${STEP_WORKING[kind]}; the decision package follows.` };
  }
  return { next: "" };
}

/** D-151. A person confirms one Draft, Review or Submit check where that stage's work happens. */
export async function confirmChecks(rfp_id: string, formData: FormData): Promise<PackageActionResult> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const stage = String(formData.get("stage") ?? "") as CheckStage;
  const key = String(formData.get("key") ?? "");
  const note = String(formData.get("note") ?? "");
  const r = confirmStageChecks(getDb(), { rfp_id, stage, keys: [key], notes: { [key]: note }, actor_id: gate.me.actorId });
  if (!r.ok) return { ok: false, message: r.error };
  refresh(rfp_id);
  revalidatePath(`/rfps/${rfp_id}/submission`);
  revalidatePath("/today");
  const what = STAGE_CHECKS[stage]?.find((c) => c.key === key)?.label.split(":")[0] ?? "Check";
  return { ok: true, message: r.status.met ? `${what} recorded. The ${STAGE_NAME[stage]} checks are done.` : `${what} recorded.` };
}

/** Says how the RFP is submitted, from the stage checks card; email or hard copy turns the portal checks off. */
export async function setMethodAction(rfp_id: string, formData: FormData): Promise<PackageActionResult> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const r = setSubmissionMethod(getDb(), { rfp_id, method: String(formData.get("method") ?? ""), actor_id: gate.me.actorId });
  if (r.ok) {
    refresh(rfp_id);
    revalidatePath(`/rfps/${rfp_id}/submission`);
    revalidatePath(`/rfps/${rfp_id}/review/final-qa`);
    revalidatePath("/today");
  }
  return r;
}

/** D-151. A suspected-missing item is handled: off the list, kept on the record. */
export async function handleMissingAction(rfp_id: string, formData: FormData): Promise<PackageActionResult> {
  const r = handleMissing(getDb(), { rfp_id, item: String(formData.get("item") ?? ""), note: String(formData.get("note") ?? ""), actor_id: await acting() });
  if (r.ok) refresh(rfp_id);
  return r;
}

/** Undo: the item is back on the Suspected missing list. */
export async function reopenMissingAction(rfp_id: string, formData: FormData): Promise<PackageActionResult> {
  const r = reopenMissing(getDb(), { rfp_id, item: String(formData.get("item") ?? ""), actor_id: await acting() });
  if (r.ok) refresh(rfp_id);
  return r;
}

/**
 * AE-2: a person corrects the inventory's type, version or Required on one file. The
 * inventory leaves a corrected field alone when it runs again.
 */
export async function correctFile(rfp_id: string, formData: FormData): Promise<PackageActionResult> {
  const result = correctPackageItem(getDb(), {
    rfp_id,
    package_item_id: String(formData.get("package_item_id") ?? ""),
    actor_id: await acting(),
    document_type: String(formData.get("document_type") ?? ""),
    version_status: String(formData.get("version_status") ?? ""),
    required_for_response: formData.get("required_for_response") === "yes",
    // Nikki, 9 Oct: Read for requirements or not. Absent (a Reference version hides it) leaves it as it is.
    ...(formData.has("requirements_source") ? { requirements_source: formData.get("requirements_source") === "read" } : {}),
  });
  if (result.ok) {
    refresh(rfp_id);
    revalidatePath(`/rfps/${rfp_id}/requirements`);
  }
  return result;
}

/** AI-TASK-002 over the files already stored, as a background job (D-067). */
export async function inventory(rfp_id: string): Promise<PackageActionResult> {
  // A5-26: the inventory starts paid AI work and the chain after it, so only a writer may start it.
  const gate = await writer();
  if (!gate.ok) return gate;
  const r = startStep(getDb(), gateway, rfp_id, "inventory");
  refresh(rfp_id);
  return { ok: r.ok, message: r.message };
}

export interface AddFilesActionResult {
  ok: boolean;
  message: string;
  /** The inventory restarted on its own so the new files get typed. */
  inventory_started?: boolean;
  added?: Array<{
    name: string;
    /** When the earlier file of the same name arrived; null for a new name. */
    replaces: string | null;
    identical: boolean;
    text: "read" | "no_text" | "not_readable" | "failed";
    /** Read for requirements (true), not (false), or the app decides by type (null). */
    read_for_requirements: boolean | null;
    /** Why the text couldn't be read, in the reader's words ("This PDF unpacks to more than…"). */
    reason?: string;
  }>;
  /** Who attested the package before these files arrived, and when. */
  attested?: { by: string; at: string } | null;
  /** Requirements were read before these came, so a file marked Read waits for Read the RFP again. */
  waits_for_read_again?: boolean;
}

/**
 * An addendum or reissued form that arrives after the RFP exists. Stores the files, reads
 * their text locally, and leaves the inventory for the person to run: no model call here.
 */
export async function addFiles(rfp_id: string, formData: FormData): Promise<AddFilesActionResult> {
  // One choice per picked file, in the order the files come (Nikki, 9 Oct: read for requirements or not).
  const choices = formData.getAll(REQUIREMENTS_FIELD).map(String);
  const files: Array<{ original_filename: string; buffer: Buffer; requirements_source?: boolean }> = [];
  for (const [i, entry] of formData.getAll("files").entries()) {
    if (typeof entry === "string" || entry.size === 0) continue;
    const choice = choices[i];
    files.push({ original_filename: entry.name, buffer: Buffer.from(await entry.arrayBuffer()), ...(choice === "1" || choice === "0" ? { requirements_source: choice === "1" } : {}) });
  }
  try {
    const result = await addFilesToRfp(getDb(), rfp_id, {
      files,
      note: String(formData.get("note") ?? ""),
      added_by: (await acting()),
    });
    const typing = continueChain(getDb(), gateway, rfp_id, "files_added");
    refresh(rfp_id);
    const replaced = result.added.filter((a) => a.supersedes).length;
    const n = result.added.length;
    return {
      ok: true,
      inventory_started: !!typing,
      message: `Added ${n} ${n === 1 ? "file" : "files"}${replaced ? `, ${replaced} replacing an earlier copy` : ""}.${typing ? ` The inventory is running again so ${n === 1 ? "it's" : "they're"} typed.` : ` Read the files so ${n === 1 ? "it's" : "they're"} typed.`}`,
      added: result.added.map((a) => ({
        name: a.original_filename,
        replaces: a.supersedes?.captured_at ?? null,
        identical: a.supersedes?.identical_bytes ?? false,
        text: a.text.status,
        ...(a.text.status === "failed" ? { reason: a.text.message } : {}),
        read_for_requirements: a.requirements_source,
      })),
      waits_for_read_again: result.had_requirements && result.added.some((a) => a.requirements_source === true),
      attested: result.attested_before ? { by: result.attested_before.attested_by, at: result.attested_before.attested_at } : null,
    };
  } catch (err) {
    if (err instanceof AddFilesError) return { ok: false, message: err.message };
    return { ok: false, message: `The files were not added: ${(err as Error).message}` };
  }
}

/**
 * D-032. A person has read an addendum against the questions. The dates they tick move, the
 * answers they tick go back for another look, and the file stops asking to be checked.
 */
export async function checkAddendumAction(rfp_id: string, package_item_id: string, formData: FormData): Promise<PackageActionResult> {
  const result = checkAddendum(getDb(), {
    rfp_id,
    package_item_id,
    actor_id: (await acting()),
    apply_dates: formData.getAll("date").map(String) as AddendumDate["field"][],
    send_back: formData.getAll("send_back").map(String),
    add: formData.getAll("add").map(String),
    reopen: formData.getAll("reopen").map(String),
  });
  if (result.ok) {
    refresh(rfp_id);
    revalidatePath(`/rfps/${rfp_id}/drafting`);
    revalidatePath(`/rfps/${rfp_id}/submission/matrix`);
    revalidatePath(`/rfps/${rfp_id}`, "layout");
    revalidatePath("/today");
  }
  return result;
}
