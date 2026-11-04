"use server";

import { revalidatePath } from "next/cache";
import { gateway } from "@/lib/ai-gateway/index";
import { getDb } from "@/lib/domain/db";
import { AddFilesError, addedLine, addFilesToRfp, type AddFilesInput } from "@/lib/ingest/add-files";
import { isKind, KIND_FIELD, kindLine, ROUND_FIELD } from "@/lib/ingest/file-roles";
import { REQUIREMENTS_FIELD } from "@/lib/ingest/requirements-choice";
import { ANSWER_FIELD, answerFields, isFileAnswer, NOT_CHOSEN } from "@/lib/ingest/file-answer";
import type { AddendumDate } from "@/lib/ingest/addendum-impact";
import { parseChecklistForm } from "@/lib/ingest/portal-checklist-form";
import { acting } from "@/lib/shell/me";
import { continueChain } from "@/lib/chain/steps";
import { serverAction } from "@/lib/actions/server";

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

const text = (fd: FormData, key: string) => String(fd.get(key) ?? "");

/**
 * D-151. The Triage attestation: the record of what the portal held. A person's word, defined in
 * `lib/ingest/package-actions.ts`. It does not unlock extraction, so the next place is the bid
 * decision when its package is there or on its way, else wherever the chain is.
 */
export const attest = serverAction("package_attest", (rfp_id: string, formData: FormData) => {
  // The attester is the person at the button; the form's own name field is left to the parser's check.
  formData.set("attested_by", "button");
  const { input } = parseChecklistForm(formData);
  return {
    rfp_id,
    portal_name: input.portal_name ?? null,
    portal_url: input.portal_url ?? null,
    downloadable_files_checked: input.downloadable_files_checked ?? false,
    known_gaps: input.known_gaps ?? [],
    access_blockers: input.access_blockers ?? [],
    note: input.notes?.downloadable_files_checked ?? "",
    submission_method: input.submission_method?.[0] ?? null,
  };
});

/** D-151. A person confirms one Draft, Review or Submit check where that stage's work happens. */
export const confirmChecks = serverAction("stage_checks_confirm", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  stage: text(formData, "stage"),
  key: text(formData, "key"),
  note: text(formData, "note"),
}));

/** Says how the RFP is submitted, from the stage checks card; email or hard copy turns the portal checks off. */
export const setMethodAction = serverAction("package_set_method", (rfp_id: string, formData: FormData) => ({ rfp_id, method: text(formData, "method") }));

/** D-151. A suspected-missing item is handled: off the list, kept on the record. */
export const handleMissingAction = serverAction("package_missing_handle", (rfp_id: string, formData: FormData) => ({ rfp_id, item: text(formData, "item"), note: text(formData, "note") }));

/** Undo: the item is back on the Suspected missing list. */
export const reopenMissingAction = serverAction("package_missing_reopen", (rfp_id: string, formData: FormData) => ({ rfp_id, item: text(formData, "item") }));

/** A person corrects the inventory's type, version, Required or Read on one file. */
export const correctFile = serverAction("package_file_correct", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  package_item_id: text(formData, "package_item_id"),
  document_type: text(formData, "document_type"),
  version_status: text(formData, "version_status"),
  required_for_response: formData.get("required_for_response") === "yes",
  // Read for requirements or not. Absent (a Reference version hides it) leaves it as it is.
  requirements_source: formData.has("requirements_source") ? formData.get("requirements_source") === "read" : null,
  // An earlier round's year; absent leaves it as it is.
  round: formData.has("round") ? Number(formData.get("round")) : null,
}));

/** Read this file: the read one file's type calls for, from its row on Files, as a background job charged to whoever starts it. */
export const readFileAction = serverAction("rfp_read_file", (rfp_id: string, package_item_id: string) => ({ rfp_id, package_item_id }));

/** AI-TASK-002 over the files already stored, as a background job (D-067), charged to whoever starts it. */
export const inventory = serverAction("package_inventory", (rfp_id: string) => ({ rfp_id }));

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
    text: "read" | "no_text" | "not_readable" | "kept" | "failed";
    /** Read for requirements (true), not (false), or the app decides by type (null). */
    read_for_requirements: boolean | null;
    /** "Earlier round · 2023": it was added as background, not part of the RFP. */
    background?: string;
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
  // One choice per picked file, in the order the files come: read for requirements or not.
  const choices = formData.getAll(REQUIREMENTS_FIELD).map(String);
  const kinds = formData.getAll(KIND_FIELD).map(String);
  const round = Number(formData.get(ROUND_FIELD));
  // D-384: one answer per picked file to "What is this file?". Sent by Add files; the older tick and kind fields stay for a caller that sends those.
  const answers = formData.getAll(ANSWER_FIELD).map(String);
  const files: AddFilesInput["files"] = [];
  for (const [i, entry] of formData.getAll("files").entries()) {
    if (typeof entry === "string" || entry.size === 0) continue;
    const buffer = Buffer.from(await entry.arrayBuffer());
    if (answers.length > 0) {
      const answer = answers[i] ?? "";
      if (!isFileAnswer(answer)) return { ok: false, message: NOT_CHOSEN };
      const f = answerFields(answer);
      files.push({ original_filename: entry.name, buffer, requirements_source: f.requirements, ...(f.kind ? { background: { kind: f.kind, round: f.kind === "earlier_round" ? round : null } } : {}), ...(f.type ? { document_type: f.type } : {}) });
      continue;
    }
    const choice = choices[i];
    // Background, not part of the RFP: it is never read for requirements, whatever its box said.
    const kind = kinds[i] ?? "";
    const background = isKind(kind) ? { kind, round: kind === "earlier_round" ? round : null } : undefined;
    files.push({ original_filename: entry.name, buffer, ...(choice === "1" || choice === "0" ? { requirements_source: choice === "1" } : {}), ...(background ? { background } : {}) });
  }
  try {
    const result = await addFilesToRfp(getDb(), rfp_id, {
      files,
      note: String(formData.get("note") ?? ""),
      added_by: (await acting()),
    });
    const typing = continueChain(getDb(), gateway, rfp_id, "files_added");
    refresh(rfp_id);
    return {
      ok: true,
      inventory_started: !!typing,
      message: addedLine(result.added, !!typing),
      added: result.added.map((a) => ({
        name: a.original_filename,
        replaces: a.supersedes?.captured_at ?? null,
        identical: a.supersedes?.identical_bytes ?? false,
        text: a.text.status,
        ...(a.text.status === "failed" ? { reason: a.text.message } : {}),
        read_for_requirements: a.background ? false : a.requirements_source,
        ...(a.background ? { background: kindLine(a.background, Number.isFinite(round) ? round : null) } : {}),
      })),
      waits_for_read_again: result.had_requirements && result.added.some((a) => !a.background && a.requirements_source === true),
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
export const checkAddendumAction = serverAction("addendum_check", (rfp_id: string, package_item_id: string, formData: FormData) => ({
  rfp_id,
  package_item_id,
  apply_dates: formData.getAll("date").map(String) as AddendumDate["field"][],
  send_back: formData.getAll("send_back").map(String),
  add: formData.getAll("add").map(String),
  reopen: formData.getAll("reopen").map(String),
}));
