import { and, eq, isNotNull } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { proposed_changes, response_items } from "@/lib/domain/schema";
import { sameWordsKey } from "@/lib/export/word-tags";

/**
 * G-28. Whose words is an answer? Its current version is "the drafter's, untouched" when its
 * words, as `sameWordsKey` reads them, are the words an AI run wrote for that question. It is
 * derived on read: nothing is stored, so nothing can drift, and old answers get it too.
 *
 * The AI's words come from rows only, never from workflow_events or ai_runs:
 *   - a version the drafter wrote (`ai_run_id` set, `edited_by` null; a person's edit, restore,
 *     write or Last-time copy sets `edited_by`);
 *   - an AI proposal a person accepted without changing it (`proposed_text`).
 * So a person who types and then puts the AI's words back gets the marker back, and an edit
 * that changed nothing that counts keeps it.
 *
 * - G-11 retention or erasure of events and ai_runs leaves the marker intact: only the
 *   `ai_run_id` on the rows is read, never the run it names.
 * - A dangling `ai_run_id` (its ai_runs row gone) is fine for the same reason.
 * - If versions are ever erased, the answer shows nothing: with the drafter's version gone the
 *   comparison finds no AI words, and the marker is simply absent. Nothing ever says "edited".
 */

export { AI_UNTOUCHED_LINE, DRAFTER_WORDS_LINE } from "./authorship-words";

/** Statuses that mean there is no answer to speak of: nothing written, or sent back for a source. */
const NO_ANSWER = new Set<string>(["not_started", "needs_source"]);

type Row = Pick<typeof response_items.$inferSelect, "response_item_id" | "requirement_id" | "version" | "response_text" | "status" | "ai_run_id" | "edited_by">;
type Proposal = Pick<typeof proposed_changes.$inferSelect, "target_id" | "proposed_text" | "edited_text">;

const ROW = {
  response_item_id: response_items.response_item_id,
  requirement_id: response_items.requirement_id,
  version: response_items.version,
  response_text: response_items.response_text,
  status: response_items.status,
  ai_run_id: response_items.ai_run_id,
  edited_by: response_items.edited_by,
};
const PROPOSAL = { target_id: proposed_changes.target_id, proposed_text: proposed_changes.proposed_text, edited_text: proposed_changes.edited_text };

/** The current versions, of the rows given, whose words are the drafter's. Pure. */
function untouched(rows: readonly Row[], proposals: readonly Proposal[]): Set<string> {
  const ai = new Map<string, Set<string>>();
  const add = (requirement_id: string, text: string) => {
    const key = sameWordsKey(text);
    if (!key) return;
    const keys = ai.get(requirement_id) ?? new Set<string>();
    keys.add(key);
    ai.set(requirement_id, keys);
  };
  const current = new Map<string, Row>();
  for (const row of rows) {
    if (row.ai_run_id !== null && row.edited_by === null) add(row.requirement_id, row.response_text);
    if ((current.get(row.requirement_id)?.version ?? 0) < row.version) current.set(row.requirement_id, row);
  }
  for (const p of proposals) {
    if (p.edited_text === null || sameWordsKey(p.edited_text) === sameWordsKey(p.proposed_text)) add(p.target_id, p.proposed_text);
  }
  const out = new Set<string>();
  for (const row of current.values()) {
    if (NO_ANSWER.has(row.status)) continue;
    const key = sameWordsKey(row.response_text);
    if (key && ai.get(row.requirement_id)?.has(key)) out.add(row.response_item_id);
  }
  return out;
}

const acceptedAi = and(eq(proposed_changes.target_type, "response_item"), isNotNull(proposed_changes.ai_run_id), eq(proposed_changes.decision, "accepted"));

/** The response_item_ids of the RFP's current versions whose words are the drafter's, untouched. One query per table. */
export function untouchedAi(db: Db, rfp_id: string): Set<string> {
  const rows = db.select(ROW).from(response_items).where(eq(response_items.rfp_id, rfp_id)).all();
  const proposals = db.select(PROPOSAL).from(proposed_changes).where(and(eq(proposed_changes.rfp_id, rfp_id), acceptedAi)).all();
  return untouched(rows, proposals);
}

/** One answer version: true when it is its question's current version and its words are the drafter's. */
export function isUntouchedAi(db: Db, response_item_id: string): boolean {
  const item = db.select({ requirement_id: response_items.requirement_id }).from(response_items).where(eq(response_items.response_item_id, response_item_id)).get();
  if (!item) return false;
  const rows = db.select(ROW).from(response_items).where(eq(response_items.requirement_id, item.requirement_id)).all();
  const proposals = db.select(PROPOSAL).from(proposed_changes).where(and(eq(proposed_changes.target_id, item.requirement_id), acceptedAi)).all();
  return untouched(rows, proposals).has(response_item_id);
}
