import { eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { document_passages, draft_gate_exempt, requirements } from "@/lib/domain/schema";
import { refusal } from "@/lib/actions/refusals";
import { listStates } from "./list-confirm";

/**
 * D-196, the hold on Draft (Connor, 13 Oct: "Gate drafting"). A question read from a file's passages
 * isn't drafted until a person has confirmed that file's requirements list, so no answer is written
 * to a question nobody checked against the RFP. Rows a person added by hand, and rows read before
 * passages, carry no passages and never wait. RFPs that were drafting or further on when the hold
 * arrived are exempt (`draft_gate_exempt`, filled by migration 0049), so no work under way stops.
 *
 * The seam: every path that writes a new answer asks `listHold` (draftResponse, copySameAnswer, the
 * Draft previews, Ask's draft_answer), and the batch and Start from last time leave held questions out
 * (`heldByList`). Revising an answer that exists is never held. Taking the hold out is this file and those calls.
 */

/** Draft holds this RFP's questions for confirmed lists: every RFP but those drafting when the hold arrived. */
export const draftHolds = (db: Db, rfp_id: string): boolean => !db.select().from(draft_gate_exempt).where(eq(draft_gate_exempt.rfp_id, rfp_id)).get();

/** Each question the hold keeps from Draft, with the file whose list waits on a confirm. */
export function heldByList(db: Db, rfp_id: string): Map<string, string> {
  if (!draftHolds(db, rfp_id)) return new Map();
  const waiting = new Map(listStates(db, rfp_id).filter((s) => !s.confirmed).map((s) => [s.package_item_id, s.name] as const));
  if (!waiting.size) return new Map();
  const questions = db
    .select({ id: requirements.requirement_id, passages: requirements.passage_ids })
    .from(requirements)
    .where(eq(requirements.rfp_id, rfp_id))
    .all()
    .filter((r) => r.passages?.length);
  const first = [...new Set(questions.map((r) => r.passages![0]))];
  const fileOf = new Map(first.length ? db.select({ id: document_passages.passage_id, file: document_passages.package_item_id }).from(document_passages).where(inArray(document_passages.passage_id, first)).all().map((p) => [p.id, p.file] as const) : []);
  const held = new Map<string, string>();
  for (const r of questions) {
    const name = waiting.get(fileOf.get(r.passages![0]) ?? "");
    if (name) held.set(r.id, name);
  }
  return held;
}

/** Why this question isn't drafted yet, or null when its list is confirmed (or it never waits). */
export function listHold(db: Db, rfp_id: string, requirement_id: string): string | null {
  const file = heldByList(db, rfp_id).get(requirement_id);
  return file ? refusal("list_not_confirmed", { file }).message : null;
}
