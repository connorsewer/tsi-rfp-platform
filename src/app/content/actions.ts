"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { decideChange, importEditedDocument } from "@/lib/export/upload";
import { createContentItem } from "@/lib/library/edit";
import { decideCandidate } from "@/lib/library/inbox";
import { acceptOwnerSuggestions } from "@/lib/library/owner-suggest";
import { domainTagsFor } from "@/lib/retrieve/domains";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { startCleanup } from "@/lib/library/cleanup-run";

/** A hand-written entry. Topics come from its words, the same keyword table the import uses. */
export async function createEntry(input: { title: string; body: string }): Promise<{ ok: boolean; message: string; id?: string }> {
  const result = createContentItem(getDb(), {
    title: input.title,
    body: input.body,
    domain_tags: domainTagsFor("", `${input.title} ${input.body}`),
    actor_id: DEMO_ACTOR_ID,
  });
  if (!result.ok) return { ok: false, message: result.message };
  revalidatePath("/content");
  return { ok: true, message: "Entry saved as version 1. It's unreviewed until its owner records trust.", id: result.item.content_item_id };
}

/** An edited copy of library entries back from Word. Each change waits for a person. */
export async function uploadLibraryCopy(formData: FormData): Promise<{ ok: boolean; message: string; href?: string }> {
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, message: "Choose the edited .docx." };
  const r = await importEditedDocument(getDb(), { rfp_id: null, file_name: file.name, buffer: Buffer.from(await file.arrayBuffer()), actor_id: DEMO_ACTOR_ID });
  if (!r.ok) return { ok: false, message: r.message };
  revalidatePath("/content");
  const line = [r.changed ? `${r.changed} ${r.changed === 1 ? "entry changed" : "entries changed"}` : "No entry changed", r.unchanged ? `${r.unchanged} unchanged` : null, r.unknown ? `${r.unknown} not recognised, skipped` : null].filter(Boolean).join(", ");
  return { ok: true, message: `${line}.`, href: r.changed ? `/content/changes/${r.document_import_id}` : undefined };
}

export async function decideLibraryChange(input: { change_id: string; decision: "accepted" | "rejected" }): Promise<{ ok: boolean; message: string }> {
  const r = decideChange(getDb(), { change_id: input.change_id, decision: input.decision, actor_id: DEMO_ACTOR_ID });
  revalidatePath("/content", "layout");
  return { ok: r.ok, message: r.message };
}

/** An approved answer or SME answer offered to the library (D-028): add, update the close entry, or dismiss. */
export async function decideInboxCandidate(input: {
  candidate_id: string;
  as: "new" | "update" | "dismiss";
  text?: string;
  title?: string;
}): Promise<{ ok: boolean; message: string; id?: string }> {
  const decision = input.as === "dismiss" ? ({ as: "dismiss" } as const) : input.as === "update" ? ({ as: "update" } as const) : ({ as: "new" } as const);
  const r = decideCandidate(getDb(), { candidate_id: input.candidate_id, decision, actor_id: DEMO_ACTOR_ID, text: input.text, title: input.title });
  revalidatePath("/content", "layout");
  return r.ok ? { ok: true, message: r.message, id: r.content_item_id } : { ok: false, message: r.message };
}

/** D-042: every current SME-map suggestion for one person becomes an owner assignment under the actor. */
export async function acceptSuggestedOwners(person_id: string): Promise<{ ok: boolean; message: string }> {
  const r = acceptOwnerSuggestions(getDb(), { person_id, actor_id: DEMO_ACTOR_ID });
  if (!r.ok) return { ok: false, message: r.message };
  revalidatePath("/content");
  revalidatePath("/content/owners");
  return { ok: true, message: `${r.assigned} ${r.assigned === 1 ? "entry" : "entries"} assigned.` };
}

/** D-070 (audit A-08): the library's AI passes, capped, in the background. A person starts it after seeing the estimate. */
export async function runLibraryCleanup(): Promise<{ ok: boolean; message: string }> {
  const r = startCleanup(getDb());
  revalidatePath("/content");
  return r;
}
