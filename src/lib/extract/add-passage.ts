import { randomUUID } from "node:crypto";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { document_passages, requirement_reads, requirements } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/export/paths";
import { writeSourceReferences } from "./context";
import { REMOVED_STATUS, type EditResult } from "./edit";
import { inDocumentOrder } from "./outline";
import { bodyOf, CAPTURED_BY, sameKey } from "./requirements";

/**
 * D-349. A passage the read left off the list as a page number or header, put on it by a person as a
 * boilerplate row (Joana, State of Minnesota: the cover page lines). The row holds the passage, so the
 * page link works and the passage leaves "not listed"; it goes where the passage reads in its file,
 * after the row holding the passage before it, or before the file's first row.
 */
type Passage = typeof document_passages.$inferSelect;

export interface PassagePlan {
  passage: Passage;
  text: string;
  ordinal: number;
  /** The row it goes after, null when it goes before the file's first row or at the end. */
  after: string | null;
  /** Before the file's first row: that row's ordinal, from which the rows move down a place to make room. */
  shifts: number | null;
}

/** Where the passage's row goes, or why it can't be added, in a sentence. */
export function planPassageRow(db: Db, input: { rfp_id: string; passage_id: string }): string | PassagePlan {
  const p = db.select().from(document_passages).where(and(eq(document_passages.passage_id, input.passage_id), eq(document_passages.rfp_id, input.rfp_id))).get();
  if (!p) return "That passage is gone. Read the file again, or reload the page.";
  const read = db
    .select({ furniture_ids: requirement_reads.furniture_ids })
    .from(requirement_reads)
    .where(and(eq(requirement_reads.rfp_id, input.rfp_id), eq(requirement_reads.package_item_id, p.package_item_id)))
    // The latest read as the page lists it (listStates): two reads in one instant go by the order written.
    .orderBy(desc(requirement_reads.read_at), sql`rowid desc`)
    .get();
  if (!read?.furniture_ids.includes(p.passage_id)) return "That passage is no longer in the note about page numbers or headers. Reload the page.";
  const rows = inDocumentOrder(db, input.rfp_id).filter((r) => r.status !== REMOVED_STATUS);
  if (rows.some((r) => (r.passage_ids ?? []).includes(p.passage_id))) return "A row already has that passage.";
  const text = bodyOf([p]) || p.text.trim();
  if (!text) return "That passage has no words to add.";
  if (rows.some((r) => sameKey(r.requirement_text) === sameKey(text))) return "A row with the same words is already on the list.";

  // Its place: after the row holding the nearest passage before it in the same file, else before the file's first row.
  const others = db.select({ id: document_passages.passage_id, ordinal: document_passages.ordinal }).from(document_passages).where(eq(document_passages.package_item_id, p.package_item_id)).all();
  const ordinalOf = new Map(others.map((o) => [o.id, o.ordinal] as const));
  const held = rows.flatMap((r) => (r.passage_ids ?? []).flatMap((id) => (ordinalOf.has(id) ? [{ r, at: ordinalOf.get(id)! }] : [])));
  const before = held.filter((h) => h.at < p.ordinal).sort((a, b) => b.at - a.at)[0];
  const firstOfFile = [...held].sort((a, b) => a.at - b.at)[0];
  // Before the file's first row, it takes that row's ordinal and the rows from there move down a place, so no ordinal goes below 0.
  const shifts = !before && firstOfFile ? firstOfFile.r.ordinal : null;
  const ordinal = before ? before.r.ordinal : (shifts ?? rows.reduce((max, r) => Math.max(max, r.ordinal + 1), 0));
  return { passage: p, text, ordinal, after: before?.r.requirement_id ?? null, shifts };
}

export function addPassageRow(db: Db, input: { rfp_id: string; passage_id: string; actor_id: string }): EditResult {
  if (!input.actor_id) return { ok: false, message: "Adding a row needs a named person." };
  const plan = planPassageRow(db, input);
  if (typeof plan === "string") return { ok: false, message: plan };
  const { passage: p, text, ordinal } = plan;

  const correlation_id = randomUUID();
  const row = db.transaction((tx) => {
    if (plan.shifts !== null)
      tx.update(requirements)
        .set({ ordinal: sql`${requirements.ordinal} + 1` })
        .where(and(eq(requirements.rfp_id, input.rfp_id), gte(requirements.ordinal, plan.shifts)))
        .run();
    const ref = writeSourceReferences(tx as unknown as Db, [{ source_object_type: "package_item", source_object_id: p.package_item_id, locator_type: p.page ? "page" : "paragraph", locator_value: p.page ? `page ${p.page}` : p.locator, evidence_text: p.text.slice(0, 600) }], CAPTURED_BY);
    const added = tx
      .insert(requirements)
      .values({
        rfp_id: input.rfp_id,
        ordinal,
        requirement_text: text,
        normalized_requirement: text,
        category: "general",
        kind: "boilerplate",
        mandatory_level: "informational",
        source_label: p.label,
        source_reference_ids: ref,
        passage_ids: [p.passage_id],
        // A person put it on the list, so it starts confirmed rather than waiting on review.
        status: "confirmed",
      })
      .returning()
      .get();
    recordEvent(tx, {
      rfp_id: input.rfp_id,
      event_type: "requirement.added",
      actor_type: "user",
      actor_id: input.actor_id,
      correlation_id,
      new_state: added.kind,
      related_object_type: "requirement",
      related_object_id: added.requirement_id,
      metadata: { text, label: added.source_label, mandatory_level: added.mandatory_level, kind: added.kind, heading_level: null, after: plan.after, shifted_from: plan.shifts, from_flagged_passage: true, passage_id: p.passage_id, row: added },
    });
    return added;
  });
  return { ok: true, message: `Added as a row: ${text.length > 60 ? `${text.slice(0, 59)}…` : text}`, requirement_id: row.requirement_id, batch: correlation_id };
}
