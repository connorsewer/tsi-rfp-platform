import { eq } from "drizzle-orm";
import { z } from "zod";
import { defineAction } from "@/lib/actions/define";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import { digest } from "@/lib/actions/preview";
import { refuse } from "@/lib/actions/refusal";
import { reverses, UNDID, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { writer_words } from "@/lib/domain/schema";
import { writerWord, writerWordRowId, WRITER_WORD_PREFIX } from "@/lib/retrieve/writer-words";

/**
 * D-591. A writer takes back words given as a source: the answer that cites them keeps its words, its review says
 * they were taken back, and no later draft of the question draws on them. Put back undoes it. Anyone who edits may
 * do either, as anyone may edit an answer; the record names who did. Each is the other's Undo.
 */

export const WORD_TAKEN_BACK = "writer_word.taken_back" as const;
export const WORD_PUT_BACK = "writer_word.put_back" as const;

type Said = { ok: boolean; message: string };
type Row = typeof writer_words.$inferSelect;
type Taken = { taken_back_at: string | null; taken_back_by: string | null };

const snapshotId = (id: string) => (id.startsWith(WRITER_WORD_PREFIX) ? id : `${WRITER_WORD_PREFIX}${id}`);
const rowOf = (db: Db, id: string): Row | undefined => db.select().from(writer_words).where(eq(writer_words.writer_word_id, writerWordRowId(snapshotId(id)))).get();

/** Why the words can't be set so, or null. */
function cannot(row: Row | undefined, input: { rfp_id: string; taken_back: boolean }): string | null {
  if (!row || row.rfp_id !== input.rfp_id) return "Those words are not on this RFP.";
  if (input.taken_back && row.taken_back_at) return "Those words were already taken back.";
  if (!input.taken_back && !row.taken_back_at) return "Those words were not taken back.";
  return null;
}

/** Takes the words back or puts them back, and records which. */
function set(
  db: Db,
  principal: Pick<Principal, "actor_id" | "correlation_id" | "via">,
  row: Row,
  taken_back: boolean,
  extra: { reason?: string; metadata?: Record<string, unknown>; was?: Taken } = {},
): WorkflowEventRow {
  db.update(writer_words)
    .set(taken_back ? (extra.was ?? { taken_back_at: new Date().toISOString(), taken_back_by: principal.actor_id }) : { taken_back_at: null, taken_back_by: null })
    .where(eq(writer_words.writer_word_id, row.writer_word_id))
    .run();
  return appendEvent(db, principal, {
    rfp_id: row.rfp_id,
    event_type: taken_back ? WORD_TAKEN_BACK : WORD_PUT_BACK,
    related_object_type: "writer_word",
    related_object_id: row.writer_word_id,
    ...(extra.reason ? { reason: extra.reason } : {}),
    // Put back keeps who took them back and when, so its Undo puts that back exactly.
    metadata: { requirement_id: row.requirement_id, ...(taken_back ? {} : { was: { taken_back_at: row.taken_back_at, taken_back_by: row.taken_back_by } }), ...extra.metadata },
  });
}

export function setWordStanding(db: Db, principal: Principal, input: { rfp_id: string; word_id: string; taken_back: boolean }): Said {
  const row = rowOf(db, input.word_id);
  const why = cannot(row, input);
  if (why) return { ok: false, message: why };
  set(db, principal, row!, input.taken_back);
  const by = writerWord(db, snapshotId(input.word_id))?.by ?? "the writer";
  return input.taken_back
    ? { ok: true, message: `Took back the words from ${by}. The answer keeps its words; its review says so, and later drafts do not use them.` }
    : { ok: true, message: `Put back the words from ${by}. Later drafts may use them again while the answer cites them.` };
}

/** Undo sets the words as they were, while they still are as the act left them. */
const undoTo =
  (taken_back: boolean): Reverser =>
  (db, e, by) => {
    const row = e.related_object_id ? db.select().from(writer_words).where(eq(writer_words.writer_word_id, e.related_object_id)).get() : undefined;
    if (!row || !!row.taken_back_at === taken_back) return { ok: false, why: "Those words changed since, so they stay as they are." };
    const was = (e.metadata as { was?: Taken } | null)?.was;
    set(db, by.principal, row, taken_back, { reason: UNDID, metadata: reverses(e, by), ...(taken_back && was?.taken_back_at ? { was } : {}) });
    return { ok: true };
  };

export const WRITER_WORD_REVERSERS = { [WORD_TAKEN_BACK]: undoTo(false), [WORD_PUT_BACK]: undoTo(true) } satisfies Record<string, Reverser>;

const input = z.object({
  rfp_id: z.string().min(1).describe("The RFP's id."),
  word_id: z.string().min(1).describe("The words' id, as the answer's sources name it (writer_word_...)."),
  taken_back: z.boolean().describe("true takes the words back; false puts words taken back in place again."),
});

export const WRITER_WORD_ACTIONS = {
  writer_word_set_standing: defineAction({
    name: "writer_word_set_standing",
    title: "Take back or put back a writer's words",
    describe: "Takes back words a writer gave as a source for an answer, so later drafts do not use them and its review says so, or puts them back.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input,
    refresh: (i) => [`/rfps/${i.rfp_id}/drafting`],
    preview: (i, { db }) => {
      const row = rowOf(db, i.word_id);
      const why = cannot(row, i);
      if (why) return refuse("invalid_input", why);
      const by = writerWord(db, snapshotId(i.word_id))?.by ?? "the writer";
      return {
        says: i.taken_back ? `Take back the words from ${by}, so later drafts do not use them` : `Put back the words from ${by}`,
        shows: { words: row!.words },
        versions: { [`writer_words:${row!.writer_word_id}`]: digest(row!.taken_back_at) },
      };
    },
    run: (i, { db, principal }): Said => setWordStanding(db, principal, i),
  }),
};
