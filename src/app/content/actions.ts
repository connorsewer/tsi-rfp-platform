"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { decideProposed } from "@/lib/changes/proposed";
import { importEditedDocument } from "@/lib/export/upload";
import { createContentItem } from "@/lib/library/edit";
import { decideCandidate, readInboxMatches } from "@/lib/library/inbox";
import { decideEditProposal, runEditProposalSweep } from "@/lib/library/edit-proposals";
import { decideFactEdits } from "@/lib/facts/edits";
import { judge } from "@/lib/ai-gateway/judge";
import { randomUUID } from "node:crypto";
import { acceptOwnerSuggestions, suggestedEntries, type SuggestedEntry } from "@/lib/library/owner-suggest";
import { domainTagsFor } from "@/lib/retrieve/domains";
import { acting, me, writer } from "@/lib/shell/me";
import { mayDecide } from "@/lib/library/change-home";
import { startCleanup } from "@/lib/library/cleanup-run";
import { addLibraryDocument } from "@/lib/library/document-upload";

/** A hand-written entry. Topics come from its words, the same keyword table the import uses. */
export async function createEntry(input: { title: string; body: string }): Promise<{ ok: boolean; message: string; id?: string }> {
  const result = createContentItem(getDb(), {
    title: input.title,
    body: input.body,
    domain_tags: domainTagsFor("", `${input.title} ${input.body}`),
    actor_id: (await acting()),
  });
  if (!result.ok) return { ok: false, message: result.message };
  revalidatePath("/content");
  return { ok: true, message: "Entry saved as version 1. It's unreviewed until its owner records trust.", id: result.item.content_item_id };
}

/**
 * D-097. A document added in the app (a certificate, a policy, a resume). What it is comes from its
 * name unless the person corrected it; with `replaces`, the older copy is marked replaced.
 */
export async function addDocument(fd: FormData): Promise<{ ok: boolean; message: string; id?: string }> {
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
  });
  if (!r.ok) return r;
  revalidatePath("/content");
  if (field("replaces")) revalidatePath(`/content/${field("replaces")}`);
  revalidatePath("/people");
  return { ok: true, message: r.message, id: r.id };
}

/** An edited copy of library entries back from Word. Each change waits for a person. */
export async function uploadLibraryCopy(formData: FormData): Promise<{ ok: boolean; message: string; href?: string }> {
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, message: "Choose the edited .docx." };
  const r = await importEditedDocument(getDb(), { rfp_id: null, file_name: file.name, buffer: Buffer.from(await file.arrayBuffer()), actor_id: (await acting()) });
  if (!r.ok) return { ok: false, message: r.message };
  revalidatePath("/content");
  const line = [r.changed ? `${r.changed} ${r.changed === 1 ? "entry changed" : "entries changed"}` : "No entry changed", r.unchanged ? `${r.unchanged} unchanged` : null, r.unknown ? `${r.unknown} not recognised, skipped` : null].filter(Boolean).join(", ");
  return { ok: true, message: `${line}.`, href: r.changed ? `/content/changes/${r.document_import_id}` : undefined };
}

export async function decideLibraryChange(input: { change_id: string; decision: "accepted" | "rejected"; edited_text?: string; seen_version?: number }): Promise<{ ok: boolean; message: string }> {
  const db = getDb();
  const person = await me();
  if (!mayDecide(db, input.change_id, { ids: [person.personId, person.actorId], role: person.role })) return { ok: false, message: "This change was sent to the entry's owner. They, or a super admin, accept it." };
  const r = decideProposed(db, { ...input, rfp_id: null, actor_id: await acting() });
  revalidatePath("/content", "layout");
  return { ok: r.ok, message: r.message };
}

/** An approved answer or expert answer offered to the library (D-028): add, update the close entry, or dismiss. */
export async function decideInboxCandidate(input: {
  candidate_id: string;
  as: "new" | "update" | "dismiss";
  text?: string;
  title?: string;
  /** Why it was dismissed (audit L-19). */
  note?: string;
}): Promise<{ ok: boolean; message: string; id?: string; demoted?: boolean }> {
  const decision = input.as === "dismiss" ? ({ as: "dismiss", note: input.note } as const) : input.as === "update" ? ({ as: "update" } as const) : ({ as: "new" } as const);
  const r = decideCandidate(getDb(), { candidate_id: input.candidate_id, decision, actor_id: (await acting()), text: input.text, title: input.title });
  revalidatePath("/content", "layout");
  return r.ok ? { ok: true, message: r.message, id: r.content_item_id, demoted: r.demoted } : { ok: false, message: r.message };
}

/** AI plan 4.3: a repeated edit offered to its library entry. Accepting writes the entry's next version. */
export async function decideRepeatedEdit(input: { proposal_id: string; as: "accept" | "dismiss"; note?: string }): Promise<{ ok: boolean; message: string; id?: string; demoted?: boolean }> {
  const decision = input.as === "dismiss" ? ({ as: "dismiss", note: input.note } as const) : ({ as: "accept" } as const);
  const r = decideEditProposal(getDb(), { proposal_id: input.proposal_id, decision, actor_id: await acting() });
  revalidatePath("/content", "layout");
  return r.ok ? { ok: true, message: r.message, id: r.content_item_id, demoted: r.demoted } : { ok: false, message: r.message };
}

/** D-123: answers that state a registry fact differently, updated to the registry's value or dismissed. */
export async function decideFactEditsAction(input: { ids: string[]; as: "accept" | "dismiss"; note?: string }): Promise<{ ok: boolean; message: string; id?: string; demoted?: boolean }> {
  const decision = input.as === "dismiss" ? ({ as: "dismiss", note: input.note } as const) : ({ as: "accept" } as const);
  const r = decideFactEdits(getDb(), { ids: input.ids, decision, actor_id: await acting() });
  revalidatePath("/content", "layout");
  return { ok: r.ok, message: r.message, id: r.content_item_id, demoted: r.demoted };
}

/** AI plan 4.3: compare drafted answers with the words people left, now (free, no model). */
export async function compareEdits(): Promise<{ ok: boolean; message: string }> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const r = await runEditProposalSweep(getDb());
  revalidatePath("/content", "layout");
  return { ok: true, message: r.message };
}

/** L-18: the entries behind one person's suggestion, read when a person opens the group. */
export async function suggestedEntriesFor(person_id: string): Promise<SuggestedEntry[]> {
  return suggestedEntries(getDb(), person_id);
}

/**
 * D-042: one person's current SME-map suggestions become owner assignments under the actor;
 * with ids (L-18), only the entries left ticked.
 */
export async function acceptSuggestedOwners(person_id: string, content_item_ids?: string[]): Promise<{ ok: boolean; message: string }> {
  const r = acceptOwnerSuggestions(getDb(), { person_id, actor_id: (await acting()), content_item_ids });
  if (!r.ok) return { ok: false, message: r.message };
  revalidatePath("/content");
  revalidatePath("/content/owners");
  return { ok: true, message: `${r.assigned} ${r.assigned === 1 ? "entry" : "entries"} assigned.` };
}

/** D-070 (audit A-08): the library's AI passes, capped, in the background. A person starts it after seeing the estimate. */
export async function runLibraryCleanup(): Promise<{ ok: boolean; message: string }> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const r = startCleanup(getDb());
  revalidatePath("/content");
  return r;
}

/** Audit L-19: Jev reads the close matches word overlap can't settle (capped, stored reads reused). */
export async function readInboxWithJev(): Promise<{ ok: boolean; message: string }> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const db = getDb();
  try {
    const r = await readInboxMatches(db, (state, questions, opts) => judge(state, questions, opts, db), `inbox-read-${randomUUID()}`);
    revalidatePath("/content/inbox");
    if (!r.read && r.failed) return { ok: false, message: "The fact checker couldn't read them just now. Try again in a minute." };
    return { ok: true, message: `Read ${r.read} close ${r.read === 1 ? "match" : "matches"}.${r.left ? ` ${r.left} left; read again to continue.` : ""}` };
  } catch {
    return { ok: false, message: "The fact checker couldn't read them just now. Try again in a minute." };
  }
}
