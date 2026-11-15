import { eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { document_passages, draft_gate_exempt, requirements } from "@/lib/domain/schema";
import { policy } from "@/config/policy";
import { refusal } from "@/lib/actions/refusals";
import { listStates } from "./list-confirm";
import { textOpenRows } from "./text-check";

/**
 * D-196, the hold on Draft. A question read from a file's passages
 * isn't drafted until a person has confirmed that file's requirements list, so no answer is written
 * to a question nobody checked against the RFP. Rows a person added by hand, and rows read before
 * passages, carry no passages and never wait. RFPs that were drafting or further on when the hold
 * arrived are exempt (`draft_gate_exempt`, filled by migration 0049), so no work under way stops.
 *
 * The seam: every path that writes a new answer asks `listHold` (draftResponse, copySameAnswer, the
 * Draft previews, Ask's draft_answer), and the batch and Start from last time leave held questions out
 * (`heldByList`). Revising an answer that exists is never held. Taking the hold out is this file and those calls.
 *
 * Parsing step 4: a question read from a scanned page also waits on a person checking its words against the
 * scan, and that holds on every RFP, the exempt ones too (one misread number is the whole risk). On a held
 * RFP the list confirm already waits on the check (`list_text_open`), so this is the row-level hold where there is no list confirm.
 */

/**
 * D-521 (Signet Lite stops A2 with A12): whether the list confirm and the scanned-words check hold drafting at all.
 * Off by default (`policy.drafting.list_holds_draft`); env `LIST_HOLD=on` turns both holds back. This is the only place
 * that reads the switch: every hold below and every caller go through it. The confirm and the check stay on Requirements.
 */
export function listHoldsDraft(): boolean {
  return process.env.LIST_HOLD?.trim() === "on" || policy.drafting.list_holds_draft.value;
}

/** Draft holds this RFP's questions for confirmed lists: every RFP but those drafting when the hold arrived, while the switch is on. */
export const draftHolds = (db: Db, rfp_id: string): boolean => listHoldsDraft() && !db.select().from(draft_gate_exempt).where(eq(draft_gate_exempt.rfp_id, rfp_id)).get();

/** Why one question waits: its file, and whether the scanned words behind it wait on a person's check (the row-level hold). */
export interface RowHold {
  file: string;
  words: boolean;
  /** The file's list also waits on a confirm, so checking the words alone doesn't free the question (D-200). */
  list: boolean;
}

/** Each question the hold keeps from Draft, with its file, whether its words wait on a check, and whether its file's list does too. */
export function holdsByRow(db: Db, rfp_id: string): Map<string, RowHold> {
  const list = heldForList(db, rfp_id);
  const out = new Map<string, RowHold>();
  for (const [id, file] of list) out.set(id, { file, words: false, list: true });
  for (const [id, file] of heldByWords(db, rfp_id)) out.set(id, { file: list.get(id) ?? file, words: true, list: list.has(id) });
  return out;
}

/** Each question the hold keeps from Draft, with the file whose list waits on a confirm (or whose scanned words wait on a check). */
export function heldByList(db: Db, rfp_id: string): Map<string, string> {
  return new Map([...holdsByRow(db, rfp_id)].map(([id, h]) => [id, h.file] as const));
}

/** The questions whose file's list isn't confirmed yet (D-196). */
function heldForList(db: Db, rfp_id: string): Map<string, string> {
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

/** Each question from a scanned page whose words nobody has checked, with its file's name: the hold that needs no list confirm. */
function heldByWords(db: Db, rfp_id: string): Map<string, string> {
  if (!listHoldsDraft()) return new Map();
  const open = textOpenRows(db, rfp_id);
  if (!open.size) return new Map();
  const names = new Map(listStates(db, rfp_id).map((s) => [s.package_item_id, s.name] as const));
  return new Map([...open].map(([id, file]) => [id, (file && names.get(file)) || "a scanned file"] as const));
}

/** Why this question isn't drafted yet, or null when its list is confirmed (or it never waits). */
export function listHold(db: Db, rfp_id: string, requirement_id: string): string | null {
  const byList = heldForList(db, rfp_id).get(requirement_id);
  if (byList) return refusal("list_not_confirmed", { file: byList }).message;
  const byWords = heldByWords(db, rfp_id).get(requirement_id);
  return byWords ? refusal("text_not_checked", { file: byWords }).message : null;
}
