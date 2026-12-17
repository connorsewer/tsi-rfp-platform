"use server";

import { revalidatePath } from "next/cache";
import { serverAction } from "@/lib/actions/server";
import { getDb } from "@/lib/domain/db";
import type { DecisionInput } from "@/lib/changes/proposed";
import { importEditedDocument } from "@/lib/export/upload";
import { libraryCopyOutcome } from "@/lib/export/upload-lines";
import { suggestedEntries, type SuggestedEntry } from "@/lib/library/owner-suggest";
import { acting, reader, superAdmin, writer } from "@/lib/shell/me";
import { addLibraryDocument } from "@/lib/library/document-upload";
import { addSubmittedProposal } from "@/lib/library/proposal-upload";
import { addedBeforeNote, addProposalFile, type AddedBeforeNote } from "@/lib/library/proposal-read-again";

/**
 * The Library's buttons. Each act Ask can take too is defined once in `lib/library/library-actions.ts`;
 * these keep the arguments the page hands over and turn them into the
 * definition's input. Adding a document and a Word copy keep the page's own picker; Ask takes a file
 * the person attached through its own acts (D-218, `lib/attached/actions.ts`).
 */

/** A hand-written entry. Topics come from its words, the same keyword table the import uses. */
export const createEntry = serverAction("library_entry_create", (input: { title: string; body: string }) => ({ title: input.title, body: input.body }));

/**
 * D-097. A document added in the app (a certificate, a policy, a resume). What it is comes from its
 * name unless the person corrected it; with `replaces`, the older copy is marked replaced.
 */
export async function addDocument(fd: FormData): Promise<{ ok: boolean; message: string; id?: string; duplicate?: boolean }> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const file = fd.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, message: "Choose a file." };
  const field = (k: string) => {
    const v = fd.get(k);
    return typeof v === "string" ? v : null;
  };
  const r = await addLibraryDocument(getDb(), {
    file_name: file.name,
    buffer: Buffer.from(await file.arrayBuffer()),
    actor_id: gate.me.actorId,
    title: field("title"),
    doc_type: field("doc_type"),
    entity: field("entity"),
    valid_through: field("valid_through"),
    person: field("person"),
    replaces: field("replaces") || null,
    upload_batch: field("upload_batch") || null,
  });
  if (!r.ok) return r;
  revalidatePath("/content");
  if (field("replaces")) revalidatePath(`/content/${field("replaces")}`);
  revalidatePath("/people");
  return { ok: true, message: r.message, id: r.id, ...(r.duplicate && { duplicate: true }) };
}

/**
 * D-254. A proposal TSI sent outside Signet: its answers matched to the library, the repeats
 * counted toward their entries, the new and reworded ones left in From RFPs for a person.
 * D-380: with "TSI approved this proposal before it was sent", the press is the person's approval.
 */
export async function addProposal(fd: FormData): Promise<{ ok: boolean; message: string; found?: string; lines?: string[]; batch_ids?: string[]; held?: Array<{ id: string; title: string; why: string }>; bid_key?: string; read_again?: { batch_id: string | null }; final?: { batch_id: string | null } }> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const file = fd.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, message: "Choose the response file first." };
  const field = (k: string) => {
    const v = fd.get(k);
    return typeof v === "string" ? v : "";
  };
  const approved_before_sent = field("approved_before_sent") === "1";
  // D-380: approving a whole proposal on upload is a super admin's, as D-379's Apply is.
  if (approved_before_sent) {
    const admin = await superAdmin();
    if (!admin.ok) return admin;
  }
  // Zoom-out step 5: a final added from its RFP names the RFP; the buyer and day come from it.
  const rfp_id = field("rfp_id") || null;
  const input = { file_name: file.name, buffer: Buffer.from(await file.arrayBuffer()), buyer: field("buyer"), sent_on: field("sent_on") || null, rfp_id, actor_id: gate.me.actorId, approved_before_sent: approved_before_sent && !rfp_id };
  // D-626: without the approval box, a file added before is read again; the approval names a first add only.
  const r = approved_before_sent ? await addSubmittedProposal(getDb(), input) : await addProposalFile(getDb(), input);
  if (!r.ok) return r;
  revalidatePath("/content");
  revalidatePath("/content/inbox");
  revalidatePath("/content/review");
  if ("read_again" in r) return { ok: true, message: r.message, bid_key: r.bid_key, read_again: { batch_id: r.batch_id } };
  if (rfp_id) revalidatePath(`/rfps/${rfp_id}/submission`);
  return { ok: true, message: r.message, ...("bid_key" in r ? { bid_key: r.bid_key } : {}), ...("batch_id" in r && rfp_id ? { final: { batch_id: r.batch_id ?? null } } : {}), ...(r.approved ? { found: r.found, lines: r.lines, batch_ids: r.approved.batch_ids, held: r.approved.held } : {}) };
}

/** D-626: whether the chosen file was added before, so the dialog offers Read again. Reads nothing but the record. */
export async function proposalAddedBefore(checksum: string): Promise<AddedBeforeNote | null> {
  const gate = await writer();
  if (!gate.ok || !/^[0-9a-f]{64}$/.test(checksum)) return null;
  return addedBeforeNote(getDb(), checksum, gate.me.actorId);
}

/** An edited copy of library entries back from Word. Each change waits for a person. */
export async function uploadLibraryCopy(formData: FormData): Promise<{ ok: boolean; message: string; href?: string }> {
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, message: "Choose the edited .docx." };
  const r = await importEditedDocument(getDb(), { rfp_id: null, file_name: file.name, buffer: Buffer.from(await file.arrayBuffer()), actor_id: (await acting()) });
  if (!r.ok) return { ok: false, message: r.message };
  revalidatePath("/content");
  return { ok: true, ...libraryCopyOutcome(r) };
}

export const decideLibraryChange = serverAction("library_change_decide", (sent: DecisionInput) => ({ change_id: sent.change_id, decision: sent.decision, edited_text: sent.edited_text, seen_version: sent.seen_version }));

/** An approved answer or expert answer offered to the library (D-028): add, update the close entry, or dismiss (with why). */
export const decideInboxCandidate = serverAction("library_inbox_decide", (input: { candidate_id: string; as: "new" | "update" | "dismiss"; text?: string; title?: string; note?: string }) => ({ candidate_id: input.candidate_id, as: input.as, text: input.text ?? null, title: input.title ?? null, note: input.note ?? null }));
/** D-566 PR B: skip a sent bid in Sent bids to add, or put it back (its Undo). */
export const skipSentBid = serverAction("library_sent_bid_skip", (input: { rfp_id: string; skip: boolean; note?: string }) => ({ rfp_id: input.rfp_id, skip: input.skip, note: input.note ?? null }));

/** D-566: many answers in From RFPs added or rejected at once, as one batch with one Undo. */
export const decideInboxCandidates = serverAction("library_inbox_decide_many", (input: { ids: string[]; as: "add" | "reject"; note?: string; anyway?: boolean }) => ({ ids: input.ids, as: input.as, note: input.note ?? null, anyway: input.anyway ?? null }));

/** D-566: a From RFPs decision taken back, alone or a whole batch. */
/** D-639: one press of Add a document taken back. */
export const undoDocumentBatchAction = serverAction("library_document_batch_undo", (input: { batch_id: string }) => ({ batch_id: input.batch_id }));

export const undoInboxDecision = serverAction("library_inbox_undo", (input: { batch_id: string }) => ({ batch_id: input.batch_id }));

/** A repeated edit offered to its library entry. Accepting writes the entry's next version. */
export const decideRepeatedEdit = serverAction("library_repeated_edit_decide", (input: { proposal_id: string; as: "accept" | "dismiss"; note?: string }) => ({ proposal_id: input.proposal_id, as: input.as, note: input.note ?? null }));

/** D-226: a version the library took from an RFP approval, taken back as a new version. */
export const undoCarried = serverAction("library_carry_undo", (input: { content_item_id: string; version: number }) => ({ content_item_id: input.content_item_id, version: input.version }));

/** D-226 step 5: one person's approvals on one RFP, confirmed for the library at once. */
export const confirmCarried = serverAction("library_carry_confirm", (input: { person_id: string; rfp_id: string; response_item_ids: string[] }) => ({ person_id: input.person_id, rfp_id: input.rfp_id, response_item_ids: input.response_item_ids }));

/** D-123: answers that state a registry fact differently, updated to the registry's value or dismissed. */
export const decideFactEditsAction = serverAction("library_fact_edits_decide", (input: { ids: string[]; as: "accept" | "dismiss"; note?: string }) => ({ ids: input.ids, as: input.as, note: input.note ?? null }));

/** Compare drafted answers with the words people left, now (free, no model). */
export const compareEdits = serverAction("library_compare_edits", () => ({}));

/** The entries behind one person's suggestion, read when a person opens the group. */
export async function suggestedEntriesFor(person_id: string): Promise<SuggestedEntry[]> {
  if (!(await reader()).ok) return [];
  return suggestedEntries(getDb(), person_id);
}

/**
 * D-042: one person's current SME-map suggestions become owner assignments under the actor;
 * with ids, only the entries left ticked.
 */
export const acceptSuggestedOwners = serverAction("library_owners_accept_suggestions", (person_id: string, content_item_ids?: string[]) => ({ person_id, content_item_ids: content_item_ids ?? null }));

/** B6: every expert's current suggestions at once, one batch under the actor. */
export const acceptEverySuggestedOwner = serverAction("library_owners_accept_every_suggestion", () => ({}));

/** D-070: the library's AI passes, capped, in the background. A person starts it after seeing the estimate. */
export const runLibraryCleanup = serverAction("library_cleanup_run", () => ({}));

/** Jev reads the close matches word overlap can't settle (capped, stored reads reused). */
export const readInboxWithJev = serverAction("library_inbox_read", () => ({}));

// D-264: saved Library views, with the person who works each.
export const saveLibraryView = serverAction("library_view_save", (input: { name: string; filters: Record<string, string>; assignee_id: string | null }) => ({ name: input.name, filters: input.filters, assignee_id: input.assignee_id }));
export const assignLibraryView = serverAction("library_view_assign", (input: { view_id: string; assignee_id: string | null }) => ({ view_id: input.view_id, assignee_id: input.assignee_id }));
export const archiveLibraryView = serverAction("library_view_archive", (input: { view_id: string }) => ({ view_id: input.view_id }));
