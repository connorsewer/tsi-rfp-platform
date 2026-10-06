import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { answer_outcome_marks, buyer_questions, package_items, requirement_gates, requirements, response_items, rfp_opportunities, sme_questions, workflow_events } from "@/lib/domain/schema";
import { extractText } from "@/lib/ingest/extract-text";
import { recordEvent } from "@/lib/export/paths";
import { isClosed } from "@/lib/rfp/lifecycle";
import { count } from "@/lib/format/count";
import { decomposeRequirements } from "./requirements";
import { assessGates } from "./gates";

/**
 * Read an RFP's requirements again with the current reader (WR Berkley, 6 Oct: its Word lists
 * were read as one run-on line, so the questions came out reworded and marked Instruction).
 *
 * Extraction only ever adds rows, so this is the one way to replace them. It replaces only what
 * nobody has touched: a row a person added or changed, one with an owner, a draft, an expert
 * question, a decided gate or an outcome mark stays as it is, and the reader doesn't add its
 * wording again. The new rows are written before the old ones go, so a failed read leaves the
 * list as it was.
 */

export interface RereadResult {
  replaced: number;
  kept: number;
  written: number;
  questions: number;
}

/** Why the requirements can't be read again now, or null. */
export function rereadRefusal(db: Db, rfp_id: string): string | null {
  const rfp = db.select({ s: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return "No such RFP.";
  if (isClosed(rfp.s)) return "This RFP is closed, so its package isn't read again.";
  if (!db.select({ id: requirements.requirement_id }).from(requirements).where(eq(requirements.rfp_id, rfp_id)).limit(1).get()) return "Nothing has been read yet. Run extraction on Fields first.";
  return null;
}

/** The rows a re-read leaves alone: anything a person or later work depends on. */
export function touchedRequirementIds(db: Db, rfp_id: string): Set<string> {
  const ids = new Set<string>();
  const add = (rows: Array<{ id: string | null }>) => rows.forEach((r) => r.id && ids.add(r.id));
  add(
    db
      .select({ id: workflow_events.related_object_id })
      .from(workflow_events)
      .where(and(eq(workflow_events.rfp_id, rfp_id), inArray(workflow_events.event_type, ["requirement.added", "requirement.edited", "requirement.removed"])))
      .all(),
  );
  add(db.select({ id: response_items.requirement_id }).from(response_items).where(eq(response_items.rfp_id, rfp_id)).all());
  add(db.select({ id: sme_questions.requirement_id }).from(sme_questions).where(eq(sme_questions.rfp_id, rfp_id)).all());
  add(db.select({ id: answer_outcome_marks.requirement_id }).from(answer_outcome_marks).where(eq(answer_outcome_marks.rfp_id, rfp_id)).all());
  add(
    db
      .select({ id: requirement_gates.requirement_id, d: requirement_gates.final_disposition, by: requirement_gates.decided_by })
      .from(requirement_gates)
      .where(eq(requirement_gates.rfp_id, rfp_id))
      .all()
      .filter((g) => g.d !== "unresolved" || g.by),
  );
  add(
    db
      .select({ id: requirements.requirement_id, owner: requirements.proposed_domain_owner_id, status: requirements.status })
      .from(requirements)
      .where(eq(requirements.rfp_id, rfp_id))
      .all()
      .filter((r) => r.owner || r.status !== "unreviewed"),
  );
  return ids;
}

export async function rereadRequirements(db: Db, gateway: AiGateway, rfp_id: string, correlation_id: string, actor_id: string): Promise<RereadResult> {
  const refusal = rereadRefusal(db, rfp_id);
  if (refusal) throw new Error(refusal);

  // The files' text first, so the reader sees what the current text readers make of them.
  const files = db
    .select({ id: package_items.package_item_id })
    .from(package_items)
    .where(and(eq(package_items.rfp_id, rfp_id), isNotNull(package_items.text_extracted_at)))
    .all();
  for (const f of files) await extractText(db, f.id, { correlation_id, actor_type: "system" });

  const touched = touchedRequirementIds(db, rfp_id);
  const before = db.select({ id: requirements.requirement_id }).from(requirements).where(eq(requirements.rfp_id, rfp_id)).all().map((r) => r.id);
  const replacing = new Set(before.filter((id) => !touched.has(id)));

  let written: number;
  try {
    written = (await decomposeRequirements(db, gateway, rfp_id, correlation_id, { replacing })).requirements_written;
  } catch (err) {
    // Take back what this read wrote, so the old list stands whole.
    const had = new Set(before);
    const fresh = db.select({ id: requirements.requirement_id }).from(requirements).where(eq(requirements.rfp_id, rfp_id)).all().map((r) => r.id).filter((id) => !had.has(id));
    if (fresh.length) db.delete(requirements).where(inArray(requirements.requirement_id, fresh)).run();
    throw err;
  }

  const gone = [...replacing];
  if (gone.length) {
    // A suggested question for the buyer keeps its words; it just stops pointing at the old row.
    db.update(buyer_questions).set({ requirement_id: null }).where(inArray(buyer_questions.requirement_id, gone)).run();
    db.delete(requirement_gates).where(inArray(requirement_gates.requirement_id, gone)).run();
    db.delete(requirements).where(inArray(requirements.requirement_id, gone)).run();
  }

  // Kept rows first, then the new ones in reading order; a kept row whose parent went loses the link.
  const rows = db.select().from(requirements).where(eq(requirements.rfp_id, rfp_id)).orderBy(asc(requirements.ordinal)).all();
  const left = new Set(rows.map((r) => r.requirement_id));
  rows.forEach((r, i) => {
    const parent = r.parent_requirement_id && left.has(r.parent_requirement_id) ? r.parent_requirement_id : null;
    if (r.ordinal !== i || parent !== r.parent_requirement_id) db.update(requirements).set({ ordinal: i, parent_requirement_id: parent }).where(eq(requirements.requirement_id, r.requirement_id)).run();
  });

  await assessGates(db, gateway, rfp_id, correlation_id);

  const questions = rows.filter((r) => r.kind === "question").length;
  const result = { replaced: gone.length, kept: before.length - gone.length, written, questions };
  recordEvent(db, {
    rfp_id,
    event_type: "requirements.reread",
    actor_type: "user",
    actor_id,
    correlation_id,
    related_object_type: "rfp",
    related_object_id: rfp_id,
    metadata: { ...result },
  });
  return result;
}

/** What the job line says when the read is done. */
export function rereadSentence(r: RereadResult): string {
  const kept = r.kept ? ` ${count(r.kept, "requirement")} people had worked on stayed as they were.` : "";
  return `Read again: ${count(r.written, "requirement")}, ${count(r.questions, "question")} to answer.${kept}`;
}
