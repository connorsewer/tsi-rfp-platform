import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { PROPOSED_CHANGE_SOURCE } from "@/lib/domain/enums";
import { content_items, proposed_changes, requirements, response_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { editContentItem } from "@/lib/library/edit";
import { editResponse, writeResponse } from "@/lib/review/states";
import { isClosed } from "@/lib/rfp/lifecycle";
import { changeOrder, unnumberedMarkers } from "@/lib/export/word-tags";

/**
 * D-178. Every change a machine or a file proposes to an answer or a library entry waits here
 * for a person: a Word copy back, the RFP's drafting notes, the consistency pass, and later chat.
 * Nothing changes until a person accepts it, and they can edit the proposal first. Accepting
 * writes the next version on top of whatever is latest then, so nothing written meanwhile is lost.
 */

export type ChangeSource = (typeof PROPOSED_CHANGE_SOURCE)[number];
export type ProposedChange = typeof proposed_changes.$inferSelect;

export interface Proposal {
  target_type: "response_item" | "content_item";
  target_id: string;
  base_version: number;
  base_text: string;
  current_version: number;
  proposed_text: string;
  reason?: string | null;
  authors?: string[];
}

/** Records one batch of proposals. Returns its id; callers name the batch (a Word upload's id) or get a fresh one. */
export function propose(
  db: Db,
  input: { rfp_id: string | null; source: ChangeSource; actor_id: string; proposals: Proposal[]; batch_id?: string; now?: Date },
): string {
  const batch_id = input.batch_id ?? `changes-${randomUUID()}`;
  const created_at = (input.now ?? new Date()).toISOString();
  db.transaction((tx) => {
    for (const p of input.proposals)
      tx.insert(proposed_changes)
        .values({ ...p, reason: p.reason ?? null, authors: p.authors ?? [], rfp_id: input.rfp_id, source: input.source, batch_id, created_by: input.actor_id, created_at })
        .run();
  });
  return batch_id;
}

/** True when these words were already proposed for this item, decided or not: the same proposal never lists twice. */
export function proposedBefore(db: Db, target_id: string, text: string): boolean {
  return !!db
    .select({ id: proposed_changes.proposed_change_id })
    .from(proposed_changes)
    .where(and(eq(proposed_changes.target_id, target_id), eq(proposed_changes.proposed_text, text)))
    .get();
}

/** Answers with a change still waiting, so a new pass leaves them alone until a person decides. */
export function pendingTargets(db: Db, target_ids: string[]): Set<string> {
  if (target_ids.length === 0) return new Set();
  return new Set(
    db
      .select({ id: proposed_changes.target_id })
      .from(proposed_changes)
      .where(and(inArray(proposed_changes.target_id, target_ids), eq(proposed_changes.decision, "pending")))
      .all()
      .map((r) => r.id),
  );
}

export function batch(db: Db, batch_id: string): ProposedChange[] {
  return db.select().from(proposed_changes).where(eq(proposed_changes.batch_id, batch_id)).orderBy(asc(proposed_changes.created_at), asc(proposed_changes.proposed_change_id)).all();
}

/** What still waits on an RFP, from every source, oldest batch first so a run reads in its own order. */
export function pendingFor(db: Db, rfp_id: string): ProposedChange[] {
  return db
    .select()
    .from(proposed_changes)
    .where(and(eq(proposed_changes.rfp_id, rfp_id), eq(proposed_changes.decision, "pending")))
    .orderBy(asc(proposed_changes.created_at), asc(proposed_changes.proposed_change_id))
    .all();
}

/** An RFP's batches from one source, newest first, with how many still wait. */
export function batchesFor(db: Db, rfp_id: string, source: ChangeSource) {
  const rows = db
    .select({ batch_id: proposed_changes.batch_id, decision: proposed_changes.decision, created_at: proposed_changes.created_at, created_by: proposed_changes.created_by })
    .from(proposed_changes)
    .where(and(eq(proposed_changes.rfp_id, rfp_id), eq(proposed_changes.source, source)))
    .orderBy(desc(proposed_changes.created_at))
    .all();
  const out = new Map<string, { batch_id: string; created_at: string; created_by: string; total: number; pending: number }>();
  for (const r of rows) {
    const b = out.get(r.batch_id) ?? { batch_id: r.batch_id, created_at: r.created_at, created_by: r.created_by, total: 0, pending: 0 };
    b.total++;
    if (r.decision === "pending") b.pending++;
    out.set(r.batch_id, b);
  }
  return [...out.values()];
}

export type DecideResult = { ok: true; message: string; version: number | null; target: Pick<ProposedChange, "target_type" | "target_id"> } | { ok: false; message: string };

/**
 * Accept or reject one change. `edited_text` is the person's own version of the proposal from
 * the preview; accepting saves it, and the record keeps both. A closed RFP takes no changes.
 */
export function decideProposed(
  db: Db,
  input: { change_id: string; decision: "accepted" | "rejected"; actor_id: string; edited_text?: string | null; note?: string; /** The RFP the page is on; null for the library. */ rfp_id?: string | null },
): DecideResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to decide." };
  const change = db.select().from(proposed_changes).where(eq(proposed_changes.proposed_change_id, input.change_id)).get();
  if (!change || (input.rfp_id !== undefined && change.rfp_id !== input.rfp_id)) return { ok: false, message: "No such change." };
  if (change.decision !== "pending") return { ok: false, message: `This change was already ${change.decision}.` };
  if (change.rfp_id) {
    const rfp = db.select({ s: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, change.rfp_id)).get();
    if (rfp && isClosed(rfp.s)) return { ok: false, message: "This RFP is closed." };
  }
  // The preview shows citations as [S1]; the edit goes back to the ids they stand for.
  const typed = input.edited_text?.trim() ? unnumberedMarkers(input.edited_text.trim(), changeOrder(change.base_text, change.proposed_text)) : null;
  const edited = typed && typed !== change.proposed_text.trim() ? typed : null;
  const words = edited ?? change.proposed_text;
  // A Word batch reads on the timeline with its upload.
  const correlation_id = change.source === "word" ? `import-${change.batch_id}` : change.batch_id;

  let version: number | null = null;
  if (input.decision === "accepted") {
    if (change.target_type === "response_item") {
      const latest = db.select().from(response_items).where(eq(response_items.requirement_id, change.target_id)).orderBy(desc(response_items.version)).get();
      const req = db.select({ rfp_id: requirements.rfp_id }).from(requirements).where(eq(requirements.requirement_id, change.target_id)).get();
      if (latest?.response_text === words) return { ok: false, message: "The answer already reads this way." };
      const r = latest
        ? editResponse(db, { response_item_id: latest.response_item_id, response_text: words, actor_id: input.actor_id, correlation_id })
        : writeResponse(db, { rfp_id: req?.rfp_id ?? "", requirement_id: change.target_id, response_text: words, actor_id: input.actor_id });
      if (!r.ok) return { ok: false, message: r.error };
      version = r.response_item.version;
    } else {
      const item = db.select({ id: content_items.content_item_id }).from(content_items).where(eq(content_items.content_item_id, change.target_id)).get();
      if (!item) return { ok: false, message: "That library entry is gone." };
      const r = editContentItem(db, {
        content_item_id: change.target_id,
        body: words,
        actor_id: input.actor_id,
        via: change.source === "word" ? "document_import" : "app",
        note: [change.source === "word" ? "From an uploaded copy" : change.reason, change.authors.length ? `tracked by ${change.authors.join(", ")}` : null].filter(Boolean).join(", ") || undefined,
        related_object_id: change.batch_id,
      });
      if (!r.ok) return { ok: false, message: r.message };
      version = r.version;
    }
  }

  db.update(proposed_changes)
    .set({ decision: input.decision, decided_by: input.actor_id, decided_at: new Date().toISOString(), result_version: version, edited_text: edited, note: input.note?.trim() || null })
    .where(eq(proposed_changes.proposed_change_id, change.proposed_change_id))
    .run();
  db.insert(workflow_events)
    .values({
      correlation_id,
      rfp_id: change.rfp_id,
      event_type: input.decision === "accepted" ? "proposed_change.accepted" : "proposed_change.rejected",
      actor_type: "user",
      actor_id: input.actor_id,
      previous_state: "pending",
      new_state: input.decision,
      reason: input.note?.trim() || change.reason,
      related_object_type: change.target_type,
      related_object_id: change.target_id,
      metadata: { source: change.source, batch_id: change.batch_id, base_version: change.base_version, result_version: version, edited: !!edited, authors: change.authors },
    })
    .run();
  const what = change.target_type === "content_item" ? "entry" : "answer";
  return {
    ok: true,
    message: input.decision === "accepted" ? `Saved as version ${version}${edited ? " with your edits" : ""}.` : `Rejected. The ${what} stays as it was.`,
    version,
    target: { target_type: change.target_type, target_id: change.target_id },
  };
}
