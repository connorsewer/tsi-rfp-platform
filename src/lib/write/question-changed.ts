import { and, asc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { keptAtRevision } from "@/lib/domain/revisions";
import { requirements, response_items, workflow_events } from "@/lib/domain/schema";

/**
 * D-521 (Signet Lite stops A2 with A12): an answer written on words its question no longer has. Drafting no longer waits
 * for a person to confirm a file's list or check scanned words, so a person may correct a question after its draft is
 * written: by an edit, a Split or Join, or a re-read. That answer is marked, and the clean answers leave it out
 * (`cleanAnswerIds`), so it is never approved in a batch without a look. A new version of the answer clears the mark.
 *
 * A pure read. The words at the time the answer's version was written are rebuilt from `requirement.edited`: the
 * words after the last change before that time, else the words before the first change after it, else the words now.
 * An edit and its Undo after the draft cancel out, because the words then match again.
 */
export interface DraftedVersion {
  response_item_id: string;
  requirement_id: string;
  /** When this version of the answer was written. */
  created_at: string;
}

type Words = { requirement_text?: unknown };
type Meta = { changed?: unknown; before?: Words; after?: Words };

const same = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();

/** The words a person reads when an answer is left out of a list approve for this reason. */
export const QUESTION_CHANGED = "Its question changed after it was drafted. Open it, and approve it there or redraft it.";

/** Every version of the RFP's answers written on words its question no longer has, kept until the RFP's record changes (D-655). */
export const changedQuestionAnswers = (db: Db, rfp_id: string): ReadonlySet<string> =>
  keptAtRevision(db, "question_changed", rfp_id, "", () =>
    questionChangedSince(db, db.select({ response_item_id: response_items.response_item_id, requirement_id: response_items.requirement_id, created_at: response_items.created_at }).from(response_items).where(eq(response_items.rfp_id, rfp_id)).all()),
  );

/** The answers among `drafted` whose question's words changed after the answer was written. */
export function questionChangedSince(db: Db, drafted: readonly DraftedVersion[]): Set<string> {
  if (!drafted.length) return new Set();
  const ids = [...new Set(drafted.map((d) => d.requirement_id))];
  const now = new Map(db.select({ id: requirements.requirement_id, text: requirements.requirement_text }).from(requirements).where(inArray(requirements.requirement_id, ids)).all().map((r) => [r.id, r.text] as const));
  const edits = new Map<string, Array<{ at: string; before: string | null; after: string | null }>>();
  const events = db
    .select({ id: workflow_events.related_object_id, at: workflow_events.event_at, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "requirement.edited"), inArray(workflow_events.related_object_id, ids)))
    .orderBy(asc(workflow_events.sequence))
    .all();
  for (const e of events) {
    const m = (e.metadata ?? {}) as Meta;
    if (!e.id || !Array.isArray(m.changed) || !m.changed.includes("requirement_text")) continue;
    const text = (w: Words | undefined) => (typeof w?.requirement_text === "string" ? w.requirement_text : null);
    edits.set(e.id, [...(edits.get(e.id) ?? []), { at: e.at, before: text(m.before), after: text(m.after) }]);
  }
  const out = new Set<string>();
  for (const d of drafted) {
    const current = now.get(d.requirement_id);
    const list = edits.get(d.requirement_id);
    if (current === undefined || !list?.length) continue;
    const before = list.filter((e) => e.at <= d.created_at).at(-1);
    const after = list.find((e) => e.at > d.created_at);
    // No change since the answer was written: its words are the words now.
    if (!after) continue;
    // An event that kept no words (an old Split or Join) cannot be rebuilt from: read it as changed.
    const then = before ? before.after : after.before;
    if (then === null || !same(then, current)) out.add(d.response_item_id);
  }
  return out;
}
