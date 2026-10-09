"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { gateway } from "@/lib/ai-gateway/index";
import { draftResponse, draftVersions, draftingRefusal } from "@/lib/draft/draft";
import { personNote, revisedFrom, revisionNotes } from "@/lib/draft/revise";
import { restoreVersion } from "@/lib/review/states";
import { checkInBackground } from "@/lib/draft/check-answer";
import { eq } from "drizzle-orm";
import { response_items } from "@/lib/domain/schema";
import { enqueueDrafting, latestDraftingJob, requirementsNeedingDraft, stopDrafting } from "@/lib/draft/batch";
import { isJobLive } from "@/lib/extract/jobs";
import { startFromLastTime } from "@/lib/write/last-time";
import { unlinkSameQuestion, copySameAnswer } from "@/lib/write/reworded";
import { plainError } from "@/lib/ai-gateway/plain-error";
import { approveCleanAnswers, cleanAnswerIds } from "@/lib/write/clean-approve";
import { acting, me, writer } from "@/lib/shell/me";
import { actorName } from "@/lib/shell/people";
import { applyDraftingNotes, setDraftingNotes } from "@/lib/draft/notes";
import { startConsistency } from "@/lib/draft/consistency";
import { decideProposed, pageDecision, type DecisionInput } from "@/lib/changes/proposed";
import { currentResponse } from "@/lib/domain/latest-version";
import { chargedToStarter } from "@/lib/domain/charge";
import { serverAction } from "@/lib/actions/server";
import { touchedEntries, type TouchedEntry } from "@/lib/library/change-home";
import { touchedFacts, type TouchedFact } from "@/lib/facts/fact-home";

export interface DraftActionResult {
  ok: boolean;
  message: string;
}

/**
 * Draft one answer. The checks then read every claim back in the background (audit D-03), as
 * after an edit: the page shows them running and refreshes when they land.
 */
export async function draftOneAnswer(rfp_id: string, requirement_id?: string): Promise<DraftActionResult> {
  const gate = await writer();
  if (!gate.ok) return gate;
  if (!requirement_id) return { ok: false, message: "Pick a requirement first." };
  const db = getDb();
  const correlation_id = `draft-${requirement_id}-${Date.now()}`;
  try {
    const drafted = await draftResponse(db, gateway, { rfp_id, requirement_id, correlation_id });
    revalidatePath(`/rfps/${rfp_id}/drafting`);
    revalidatePath(`/rfps/${rfp_id}/requirements`);
    if (drafted.status !== "ok" || !drafted.response_item) return { ok: false, message: drafted.reason ?? "No draft." };
    checkInBackground(db, gateway, drafted.response_item.response_item_id);
    return { ok: true, message: `Drafted version ${drafted.response_item.version}. The checks are reading each sentence against its sources now.` };
  } catch (err) {
    revalidatePath(`/rfps/${rfp_id}/drafting`);
    return { ok: false, message: plainError(err) };
  }
}

/**
 * Starts drafting every question still without a draft and returns at once (audit W-04). The run
 * takes minutes, so it goes on without the request; the page reads the `jobs` row and offers Stop.
 */
export async function draftRemainingAnswers(rfp_id: string): Promise<DraftActionResult> {
  const gate = await writer();
  if (!gate.ok) return gate;
  try {
    const db = getDb();
    const refusal = draftingRefusal(db, rfp_id);
    if (refusal) return { ok: false, message: refusal };
    if (isJobLive(latestDraftingJob(db, rfp_id))) return { ok: false, message: "A drafting run is already going. Its progress is on this page." };
    const count = requirementsNeedingDraft(db, rfp_id).length;
    if (count === 0) return { ok: false, message: "Every question the library can answer has a draft." };

    const correlation_id = `draft-all-${rfp_id}-${Date.now()}`;
    // D-182: Draft all is charged to the person who pressed it.
    enqueueDrafting(db, gateway, rfp_id, correlation_id, `${count} to draft`, chargedToStarter(gate.me.actorId));
    return { ok: true, message: `Drafting ${count} in the background. This page updates as each one lands, and Stop ends the run after the current draft.` };
  } catch (err) {
    return { ok: false, message: plainError(err) };
  }
}

/** W-04: ends the drafting run after the draft in progress. What it drafted stays. */
export async function stopDraftingRun(rfp_id: string): Promise<DraftActionResult> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const stopped = stopDrafting(getDb(), rfp_id);
  revalidatePath(`/rfps/${rfp_id}/drafting`);
  return stopped ? { ok: true, message: "Stopping after the draft in progress. The drafts so far stay." } : { ok: false, message: "No drafting run is going." };
}

/** D-025: matched questions start from what was sent to this client last time. No model call. */
export async function startFromLastTimeAction(rfp_id: string): Promise<DraftActionResult> {
  const actor_id = await acting();
  const db = getDb();
  const before = new Set(db.select({ id: response_items.response_item_id }).from(response_items).where(eq(response_items.rfp_id, rfp_id)).all().map((r) => r.id));
  const result = startFromLastTime(db, { rfp_id, actor_id });
  // Answers carried over from last time are new versions here, so they are checked like any other.
  for (const { id } of db.select({ id: response_items.response_item_id }).from(response_items).where(eq(response_items.rfp_id, rfp_id)).all()) {
    if (!before.has(id)) checkInBackground(db, gateway, id);
  }
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  return result;
}

/** Audit W-10. Approves every clean answer, each on its own record; re-read at the moment of approval. */
export async function approveCleanAnswersAction(rfp_id: string): Promise<DraftActionResult> {
  const db = getDb();
  const ids = cleanAnswerIds(db, rfp_id);
  if (!ids.length) return { ok: false, message: "No answer is clean right now. Each needs a read." };
  const actor = await acting();
  const { approved } = approveCleanAnswers(db, rfp_id, actor, ids);
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  return approved
    ? { ok: true, message: `Approved ${approved} clean ${approved === 1 ? "answer" : "answers"} as ${actorName(actor)}, each on its own record.` }
    : { ok: false, message: "None could be approved. Open them one at a time." };
}

/**
 * D-115. Revise with a note: the next version of the answer as it stands, changing what the
 * notes on it ask (send-back, expert reply, buyer answer, the limit) and what the writer typed.
 * The checks read it after, as after a draft.
 */
export async function reviseAnswer(rfp_id: string, fd: FormData): Promise<DraftActionResult & { response_item_id?: string }> {
  const requirement_id = String(fd.get("requirement_id") ?? "");
  if (!requirement_id) return { ok: false, message: "Pick a question first." };
  const db = getDb();
  try {
    const actor_id = await acting();
    const typed = personNote(String(fd.get("note") ?? ""), actor_id);
    const notes = [...revisionNotes(db, requirement_id), ...(typed ? [typed] : [])];
    if (!notes.length) return { ok: false, message: "Say what to change. Nothing on this answer asks for a change yet." };
    const drafted = await draftResponse(db, gateway, { rfp_id, requirement_id, correlation_id: `revise-${requirement_id}-${Date.now()}`, revise: { notes } });
    revalidatePath(`/rfps/${rfp_id}/drafting`);
    if (drafted.status !== "ok" || !drafted.response_item) return { ok: false, message: drafted.reason ?? "No revision." };
    checkInBackground(db, gateway, drafted.response_item.response_item_id);
    return { ok: true, message: `Revised into version ${drafted.response_item.version}. The checks are reading it now; Undo puts the previous words back.`, response_item_id: drafted.response_item.response_item_id };
  } catch (err) {
    return { ok: false, message: plainError(err) };
  }
}

/** D-115. Undo a revision: the version it revised comes back as the next version. */
export async function undoRevision(rfp_id: string, response_item_id: string): Promise<DraftActionResult> {
  const db = getDb();
  try {
    const actor_id = await acting();
    const item = db.select().from(response_items).where(eq(response_items.response_item_id, response_item_id)).get();
    const from = item && revisedFrom(db, item.response_item_id);
    if (!item || !from) return { ok: false, message: "This version isn't a revision." };
    const older = draftVersions(db, rfp_id, item.requirement_id).find((v) => v.version === from.from_version);
    if (!older) return { ok: false, message: `Version ${from.from_version} is gone.` };
    const r = restoreVersion(db, { response_item_id: older.response_item_id, actor_id });
    revalidatePath(`/rfps/${rfp_id}/drafting`);
    if (!r.ok) return { ok: false, message: r.error };
    checkInBackground(db, gateway, r.response_item.response_item_id);
    return { ok: true, message: `Version ${from.from_version}'s words are back, as version ${r.response_item.version}.` };
  } catch (err) {
    return { ok: false, message: plainError(err) };
  }
}

/** D-124. This question's next version from the answer to the question it repeats. No model call. */
export async function copySameAnswerAction(input: { rfp_id: string; requirement_id: string; open?: number }): Promise<DraftActionResult> {
  const actor_id = await acting();
  const db = getDb();
  const r = copySameAnswer(db, { ...input, actor_id });
  if (r.response_item) checkInBackground(db, gateway, r.response_item.response_item_id);
  revalidatePath(`/rfps/${input.rfp_id}`, "layout");
  return { ok: r.ok, message: r.message };
}

/** D-124. "Not the same": the question leaves its group for good. */
export async function unlinkSameQuestionAction(input: { rfp_id: string; requirement_id: string }): Promise<DraftActionResult> {
  const r = unlinkSameQuestion(getDb(), { ...input, actor_id: await acting() });
  revalidatePath(`/rfps/${input.rfp_id}/drafting`);
  return r;
}

/** D-178. The RFP's drafting notes: new drafts and revisions follow them. */
export async function saveDraftingNotes(rfp_id: string, fd: FormData): Promise<DraftActionResult> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const r = setDraftingNotes(getDb(), { rfp_id, notes: String(fd.get("notes") ?? ""), actor_id: await acting() });
  revalidatePath(`/rfps/${rfp_id}/drafting`);
  return r;
}

/** D-178. The consistency pass: every drafted answer read together, edits proposed. Approved answers are read, never edited. */
export async function checkConsistencyAction(rfp_id: string): Promise<DraftActionResult> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const r = startConsistency(getDb(), gateway, { rfp_id, actor_id: await acting() });
  revalidatePath(`/rfps/${rfp_id}/drafting`);
  return r;
}

/** D-178. Brings the drafted answers in line with the notes, each as a change to review. Approved answers are left alone. */
export async function applyDraftingNotesAction(rfp_id: string): Promise<DraftActionResult> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const r = applyDraftingNotes(getDb(), gateway, { rfp_id, actor_id: await acting() });
  revalidatePath(`/rfps/${rfp_id}/drafting`);
  return r;
}

/**
 * Accept or reject one proposed change on this RFP, from Word, the drafting notes or the consistency pass. Accepting writes the next version.
 * Writer view W2: an accepted answer change also names the library entries whose words it changed, for "Where should the change live?".
 */
export async function decideRfpChange(rfp_id: string, sent: DecisionInput): Promise<DraftActionResult & { touched?: TouchedEntry[]; facts?: TouchedFact[] }> {
  const input = pageDecision(sent);
  if (!input) return { ok: false, message: "A change is accepted or rejected." };
  const db = getDb();
  const person = await me();
  const who = { ids: [person.personId, person.actorId], role: person.role };
  const result = decideProposed(db, { ...input, rfp_id, actor_id: await acting(), who });
  let touched: TouchedEntry[] | undefined;
  let facts: TouchedFact[] | undefined;
  // An accepted answer is a new version: the checks read it, as after any edit.
  if (result.ok && result.version && result.target.target_type === "response_item") {
    const latest = currentResponse(db, result.target.target_id);
    if (latest) checkInBackground(db, gateway, latest.response_item_id);
    touched = touchedEntries(db, input.change_id, who);
    facts = touchedFacts(db, input.change_id, who);
  }
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  return { ok: result.ok, message: result.message, ...(touched?.length ? { touched } : {}), ...(facts?.length ? { facts } : {}) };
}

/** Writer view W2: a new variant of the entry, or the entry's next version (sent to its owner when the person doesn't own it). */
export const placeChangeAction = serverAction("library_place_change", (rfp_id: string, change_id: string, content_item_id: string, home: "variant" | "update") => ({ rfp_id, change_id, content_item_id, home }));

/** Writer view W2: Keep for this RFP, Add a scoped fact, or Update the fact (sent to its steward when the person doesn't keep it). */
export const placeFactAction = serverAction("fact_place_change", (rfp_id: string, change_id: string, fact_id: string, home: "keep" | "scoped" | "update") => ({ rfp_id, change_id, fact_id, home }));
