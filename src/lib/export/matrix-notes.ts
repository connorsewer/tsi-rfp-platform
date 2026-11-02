import { and, desc, eq } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import type { Db } from "@/lib/domain/db";
import { isDuplicateVersion } from "@/lib/domain/latest-version";
import { matrix_notes, requirements } from "@/lib/domain/schema";
import { labelFixer } from "@/lib/rfp/source-label";
import { recordEvent } from "./paths";

/**
 * D-298. A compliance matrix row's notes: what the printed matrix says where no question answers the
 * row. Drafted from the library like an answer (`draftResponse` with `note`), edited and approved by a
 * person. Kept in `matrix_notes`, so nothing that reads answers takes a note for one. Only an approved
 * latest version prints; approving is a person's act, with no Ask way by design.
 */

export type MatrixNote = typeof matrix_notes.$inferSelect;
type Said = { ok: boolean; message: string };

/** The latest note version per requirement on one RFP. */
export function latestNotes(db: Db, rfp_id: string): Map<string, MatrixNote> {
  const out = new Map<string, MatrixNote>();
  for (const n of db.select().from(matrix_notes).where(eq(matrix_notes.rfp_id, rfp_id)).all()) {
    if ((out.get(n.requirement_id)?.version ?? 0) < n.version) out.set(n.requirement_id, n);
  }
  return out;
}

export function currentNote(db: Db, requirement_id: string): MatrixNote | undefined {
  return db.select().from(matrix_notes).where(eq(matrix_notes.requirement_id, requirement_id)).orderBy(desc(matrix_notes.version)).get();
}

/**
 * Writes the next version, drafted (AI, `by` null or the Ask turn's person) or edited (a person). A new
 * version always waits for approval. A save that loses the race for its number refuses instead of throwing.
 */
export function writeNoteVersion(
  db: Db,
  input: {
    rfp_id: string;
    requirement_id: string;
    note_text: string;
    source_content_item_ids?: string[];
    claims?: MatrixNote["claims"];
    ai_run_id?: string | null;
    /** The person who asked for the draft in Ask; null for a background draft. */
    by: string | null;
    /** A person's own edit, through its act: the event is theirs, with how it arrived. */
    edited?: Principal;
    open?: number;
    correlation_id: string;
  },
): { ok: true; note: MatrixNote } | { ok: false; error: string } {
  const text = input.note_text.trim();
  if (!text) return { ok: false, error: "Notes need words. Say how TSI's response meets this row." };
  const previous = currentNote(db, input.requirement_id);
  if (input.open !== undefined && previous && previous.version !== input.open) return { ok: false, error: `Version ${previous.version} of these notes was saved after the one you have open. Reload to see it, then try again.` };
  try {
    const note = db.transaction((tx) => {
      const at = new Date().toISOString();
      // An edit keeps what the draft cited; the person's words stand on the same sources.
      const row = tx
        .insert(matrix_notes)
        .values({
          rfp_id: input.rfp_id,
          requirement_id: input.requirement_id,
          version: (previous?.version ?? 0) + 1,
          note_text: text,
          status: "drafted",
          source_content_item_ids: input.source_content_item_ids ?? previous?.source_content_item_ids ?? [],
          claims: input.claims ?? previous?.claims ?? [],
          ai_run_id: input.edited ? (previous?.ai_run_id ?? null) : (input.ai_run_id ?? null),
          ...(input.edited ? { edited_by: input.edited.actor_id, edited_at: at } : {}),
        })
        .returning()
        .get();
      const event = {
        rfp_id: input.rfp_id,
        new_state: "drafted",
        related_object_type: "requirement",
        related_object_id: input.requirement_id,
        metadata: { note_id: row.note_id, version: row.version, cited_source_count: row.source_content_item_ids.length, ...(input.ai_run_id ? { ai_run_id: input.ai_run_id } : {}) },
      } as const;
      if (input.edited) appendEvent(tx, input.edited, { ...event, event_type: "matrix_note.edited" });
      else recordEvent(tx, { ...event, event_type: "matrix_note.drafted", actor_type: input.by ? "user" : "system", actor_id: input.by ?? "draft.draftResponse", correlation_id: input.correlation_id });
      return row;
    });
    return { ok: true, note };
  } catch (error) {
    if (!isDuplicateVersion(error)) throw error;
    return { ok: false, error: "Someone else saved these notes at the same moment. Reload to see them, then try again." };
  }
}

/** A person edits a row's notes; the new words wait for approval. */
export function editNote(db: Db, principal: Principal, input: { rfp_id: string; requirement_id: string; note_text: string; open?: number }): Said {
  const r = db.select().from(requirements).where(eq(requirements.requirement_id, input.requirement_id)).get();
  if (!r || r.rfp_id !== input.rfp_id || (r.kind !== "question" && r.kind !== "instruction")) return { ok: false, message: "That row is gone. Reload and try again." };
  const w = writeNoteVersion(db, { rfp_id: input.rfp_id, requirement_id: r.requirement_id, note_text: input.note_text, by: principal.actor_id, edited: principal, ...(input.open !== undefined ? { open: input.open } : {}), correlation_id: principal.correlation_id });
  if (!w.ok) return { ok: false, message: w.error };
  return { ok: true, message: `Notes saved for ${labelFixer(db, input.rfp_id)(r.source_label) ?? `#${r.ordinal + 1}`}. They go in the matrix once someone approves them.` };
}

/** A person approves the latest notes on a row, so they print. The version they read is the one approved. */
export function approveNote(db: Db, principal: Principal, input: { rfp_id: string; requirement_id: string; version: number }): Said {
  // A person's word, at the page's button. No Ask way and no agent key, by design.
  if (principal.via !== "button") return { ok: false, message: "Approving notes is a person's word on what the buyer reads, so it is done on the matrix page." };
  const n = currentNote(db, input.requirement_id);
  if (!n || n.rfp_id !== input.rfp_id) return { ok: false, message: "There are no notes on this row to approve." };
  if (n.version !== input.version) return { ok: false, message: `Version ${n.version} of these notes was saved after the one you read. Read it, then approve.` };
  if (n.status === "approved") return { ok: true, message: "These notes are already approved." };
  const r = db.select().from(requirements).where(eq(requirements.requirement_id, input.requirement_id)).get();
  const at = new Date().toISOString();
  const changed = db.transaction((tx) => {
    const { changes } = tx.update(matrix_notes).set({ status: "approved", approved_by: principal.actor_id, approved_at: at }).where(and(eq(matrix_notes.note_id, n.note_id), eq(matrix_notes.status, "drafted"))).run();
    // A second press that lost the race changed nothing, so it records nothing.
    if (!changes) return false;
    appendEvent(tx, principal, {
      rfp_id: input.rfp_id,
      event_type: "matrix_note.approved",
      previous_state: "drafted",
      new_state: "approved",
      related_object_type: "requirement",
      related_object_id: input.requirement_id,
      metadata: { note_id: n.note_id, version: n.version, label: r?.source_label ?? null },
    });
    return true;
  });
  if (!changed) return { ok: true, message: "These notes are already approved." };
  return { ok: true, message: "Notes approved. They go in the matrix the buyer receives." };
}
